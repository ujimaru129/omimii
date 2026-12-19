-- Download cards on the list price (ADR-0040 §15, 2026-12-19, the operator's decision): a card's royalty is the list
-- price (the batch's price per card, tax excluded) times a rate set per talent for cards (cast_contracts.card_royalty_bps,
-- else the contract's rate), which a sale record may override (card_sales.royalty_bps: shops on different wholesale
-- prices). What a shop actually pays (card_sales.unit_amount_jpy) stays for the operator's own sums and is never on
-- a statement.

alter table public.cast_contracts
  add column card_royalty_bps integer check (card_royalty_bps is null or card_royalty_bps between 0 and 10000);
alter table public.card_sales
  add column royalty_bps integer check (royalty_bps is null or royalty_bps between 0 and 10000);

drop function public.admin_upsert_contract(uuid, uuid, uuid, uuid, boolean, timestamptz, timestamptz, boolean, text, integer, integer, text, boolean);
create function public.admin_upsert_contract(
  p_actor uuid, p_id uuid, p_cast uuid, p_agency uuid, p_adult_verified boolean,
  p_starts timestamptz, p_ends timestamptz, p_continuing boolean, p_terms_ref text, p_royalty_bps int,
  p_royalty_months int, p_royalty_base text, p_withholding boolean, p_card_royalty_bps int)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  perform public.assert_staff(p_actor, array['admin']);
  insert into public.cast_contracts(id, cast_id, agency_id, adult_verified, starts_at, ends_at, continuing_access, terms_ref,
                                    royalty_bps, royalty_months, royalty_base, withholding, card_royalty_bps)
  values (coalesce(p_id, gen_random_uuid()), p_cast, p_agency, p_adult_verified, p_starts, p_ends, p_continuing, p_terms_ref,
          p_royalty_bps, p_royalty_months, coalesce(p_royalty_base, 'net'), coalesce(p_withholding, false), p_card_royalty_bps)
  on conflict (id) do update set agency_id = excluded.agency_id, adult_verified = excluded.adult_verified,
     starts_at = excluded.starts_at, ends_at = excluded.ends_at, continuing_access = excluded.continuing_access,
     terms_ref = excluded.terms_ref, royalty_bps = excluded.royalty_bps, royalty_months = excluded.royalty_months,
     royalty_base = excluded.royalty_base, withholding = excluded.withholding, card_royalty_bps = excluded.card_royalty_bps
  returning id into v_id;
  perform public.audit(p_actor, 'contract.upsert', v_id::text, jsonb_build_object(
    'cast_id', p_cast, 'agency_id', p_agency, 'royalty_bps', p_royalty_bps, 'royalty_months', p_royalty_months,
    'royalty_base', coalesce(p_royalty_base, 'net'), 'withholding', coalesce(p_withholding, false), 'card_royalty_bps', p_card_royalty_bps));
  return v_id;
end; $$;

/** The card rate of a talent's current contract (the latest started), from the royalty screen. null: use the contract's rate. */
create function public.admin_set_card_royalty(p_actor uuid, p_cast uuid, p_bps integer)
returns uuid language plpgsql set search_path = public as $$
declare v_k public.cast_contracts%rowtype;
begin
  perform public.assert_staff(p_actor, array['finance']);
  if p_bps is not null and (p_bps < 0 or p_bps > 10000) then raise exception 'invalid_input: rate' using errcode = 'P0001'; end if;
  select * into v_k from public.cast_contracts where cast_id = p_cast and starts_at <= now() order by starts_at desc limit 1 for update;
  if not found then raise exception 'conflict: no_contract' using errcode = 'P0001'; end if;
  update public.cast_contracts set card_royalty_bps = p_bps where id = v_k.id;
  perform public.audit(p_actor, 'contract.card_rate', v_k.id::text, jsonb_build_object(
    'cast_id', p_cast, 'before', v_k.card_royalty_bps, 'after', p_bps));
  return v_k.id;
end; $$;

drop function public.admin_record_card_sale(uuid, text, uuid, text, text, date, integer, integer, text, text);
create function public.admin_record_card_sale(
  p_actor uuid, p_env text, p_batch uuid, p_kind text, p_channel text, p_sold_on date, p_quantity integer,
  p_unit_amount integer, p_counterparty text, p_note text, p_royalty_bps integer)
returns uuid language plpgsql set search_path = public as $$
declare v_b public.card_batches%rowtype; v_sold bigint; v_voided bigint; v_id uuid;
begin
  perform public.assert_staff(p_actor, array['finance']);
  if p_kind not in ('sale','return') or p_channel not in ('direct','shop') then
    raise exception 'invalid_input: kind or channel' using errcode = 'P0001';
  end if;
  select * into v_b from public.card_batches where id = p_batch and environment = p_env for update;
  if not found then raise exception 'not_found: batch' using errcode = 'P0001'; end if;
  if p_sold_on > (now() at time zone 'Asia/Tokyo')::date then raise exception 'invalid_input: future date' using errcode = 'P0001'; end if;
  if p_sold_on < (v_b.created_at at time zone 'Asia/Tokyo')::date then
    raise exception 'invalid_input: before the batch was issued' using errcode = 'P0001';
  end if;
  if p_kind = 'sale' and v_b.voided_at is not null then raise exception 'conflict: batch_void' using errcode = 'P0001'; end if;
  select coalesce(sum(case when kind = 'sale' then quantity else -quantity end), 0) into v_sold
    from public.card_sales where batch_id = p_batch;
  select count(*) into v_voided from public.card_codes where batch_id = p_batch and state = 'voided' and voided_at is not null
     and (v_b.voided_at is null or voided_at < v_b.voided_at);
  if p_kind = 'sale' and v_sold + p_quantity > v_b.quantity - v_voided then
    raise exception 'conflict: more_than_issued (% left)', greatest(v_b.quantity - v_voided - v_sold, 0) using errcode = 'P0001';
  end if;
  if p_kind = 'return' and p_quantity > v_sold then
    raise exception 'conflict: more_than_sold (% sold)', v_sold using errcode = 'P0001';
  end if;
  insert into public.card_sales(environment, batch_id, kind, channel, sold_on, quantity, unit_amount_jpy, counterparty, note, royalty_bps, created_by)
  values (p_env, p_batch, p_kind, p_channel, p_sold_on, p_quantity, p_unit_amount, nullif(btrim(p_counterparty), ''), nullif(btrim(p_note), ''), p_royalty_bps, p_actor)
  returning id into v_id;
  return v_id;
end; $$;

create or replace function public.royalty_live_events(p_env text)
returns table(order_id uuid, kind text, natural_month date, cast_id uuid, product_id uuid, provider text,
              contract_id uuid, agency_id uuid, gross bigint, tax bigint, fee bigint, net bigint, base bigint,
              rate_bps integer, royalty_base text, royalty_months integer, period_start timestamptz, period_end timestamptz,
              in_period boolean, royalty_e4 bigint, withholding boolean, review text, fee_source text, fee_report_id uuid)
language sql stable set search_path = public as $$
  with s as (select * from public.settlement_settings where id),
  pf as (select * from public.payout_order_fees(p_env)),
  o as (
    select o.id, o.provider, o.state, o.paid_at, o.refunded_at, o.product_id, p.cast_id, p.published_at,
           case when o.currency = 'JPY' then coalesce(o.amount_minor, 0) else 0 end as gross,
           o.currency, k.id as contract_id, k.agency_id,
           -- A redeemed card (batches counted at redemption) takes the contract's card rate when it has one.
           case when o.provider = 'card' then coalesce(k.card_royalty_bps, k.royalty_bps) else k.royalty_bps end as royalty_bps,
           k.royalty_months, k.royalty_base, k.withholding,
           pf.fee as actual_fee, pf.report_id as fee_report_id
      from public.orders o
      join public.products p on p.id = o.product_id
      left join pf on pf.order_id = o.id
      left join lateral (select * from public.cast_contracts c where c.cast_id = p.cast_id and c.starts_at <= o.paid_at
                          order by c.starts_at desc limit 1) k on true
     where o.environment = p_env and o.paid_at is not null and o.state in ('paid','partially_refunded','refunded','revoked')
       -- A card of a batch counted when sold: its redemption is not a sale again.
       and not exists (select 1 from public.card_codes cc join public.card_batches b on b.id = cc.batch_id
                        where cc.order_id = o.id and b.royalty_basis = 'sold')
  ),
  a as (
    select o.*, (o.gross * 10000 / (10000 + s.tax_rate_bps))::bigint as ex_tax,
           coalesce(o.actual_fee,
             (o.gross * case o.provider when 'apple' then s.fee_apple_bps when 'google' then s.fee_google_bps when 'card' then s.fee_card_bps else s.fee_stripe_bps end / 10000)::bigint) as fee,
           case when o.actual_fee is null then 'estimate' else 'actual' end as fee_source,
           coalesce(o.published_at, o.paid_at) as period_start,
           coalesce(o.published_at, o.paid_at) + make_interval(months => o.royalty_months) as period_end
      from o cross join s
  ),
  sale as (
    select a.id as order_id, 'sale'::text as kind, public.jst_month(a.paid_at) as natural_month, a.cast_id, a.product_id, a.provider,
           a.contract_id, a.agency_id, a.gross, a.gross - a.ex_tax as tax, a.fee, a.ex_tax - a.fee as net,
           case when a.royalty_base = 'gross' then a.ex_tax else a.ex_tax - a.fee end as base,
           coalesce(a.royalty_bps, 0) as rate_bps, coalesce(a.royalty_base, 'net') as royalty_base, a.royalty_months,
           a.period_start, a.period_end,
           (a.royalty_months is null or a.paid_at < a.period_end) as in_period,
           coalesce(a.withholding, false) as withholding,
           case when a.currency <> 'JPY' then 'currency' when a.contract_id is null then 'no_contract'
                when a.royalty_bps is null then 'no_rate' when a.state = 'partially_refunded' then 'partial_refund' end as review,
           a.state, a.refunded_at, a.fee_source, a.fee_report_id
      from a
  ),
  sale_e4 as (
    select sale.*, case when sale.in_period then sale.base * sale.rate_bps else 0 end::bigint as royalty_e4 from sale
  ),
  -- Card sales of 'sold' batches: a sale (+) or a shop's return (−), on the list price (the batch's price per card,
  -- not what a shop pays: the statement never shows a wholesale price), no fee, at the record's rate, else the
  -- contract's card rate, else its rate.
  cs as (
    select x.id, x.kind, public.card_sale_at(x.sold_on) as at, b.product_id, p.cast_id, p.published_at,
           (x.quantity::bigint * b.unit_price_jpy) as gross,
           k.id as contract_id, k.agency_id, coalesce(x.royalty_bps, k.card_royalty_bps, k.royalty_bps) as royalty_bps,
           k.royalty_months, k.withholding
      from public.card_sales x
      join public.card_batches b on b.id = x.batch_id
      join public.products p on p.id = b.product_id
      left join lateral (select * from public.cast_contracts c where c.cast_id = p.cast_id and c.starts_at <= public.card_sale_at(x.sold_on)
                          order by c.starts_at desc limit 1) k on true
     where x.environment = p_env and b.royalty_basis = 'sold'
  ),
  cs_e as (
    select cs.*, (cs.gross * 10000 / (10000 + s.tax_rate_bps))::bigint as ex_tax,
           coalesce(cs.published_at, cs.at) as period_start,
           coalesce(cs.published_at, cs.at) + make_interval(months => cs.royalty_months) as period_end,
           (cs.royalty_months is null or cs.at < coalesce(cs.published_at, cs.at) + make_interval(months => cs.royalty_months)) as in_period,
           case when cs.kind = 'return' then -1 else 1 end as sign
      from cs cross join s
  )
  select order_id, kind, natural_month, cast_id, product_id, provider, contract_id, agency_id, gross, tax, fee, net, base,
         rate_bps, royalty_base, royalty_months, period_start, period_end, in_period, royalty_e4, withholding, review,
         fee_source, fee_report_id
    from sale_e4
  union all
  select x.order_id, 'refund', public.jst_month(x.refunded_at), x.cast_id, x.product_id, x.provider,
         coalesce(e.contract_id, x.contract_id), coalesce(e.agency_id, x.agency_id),
         -coalesce(e.gross, x.gross), -coalesce(e.tax, x.tax), -coalesce(e.fee, x.fee), -coalesce(e.net, x.net), -coalesce(e.base, x.base),
         coalesce(e.rate_bps, x.rate_bps), coalesce(e.royalty_base, x.royalty_base), coalesce(e.royalty_months, x.royalty_months),
         coalesce(e.period_start, x.period_start), coalesce(e.period_end, x.period_end), coalesce(e.in_period, x.in_period),
         -coalesce(e.royalty_e4, x.royalty_e4), coalesce(e.withholding, x.withholding),
         case when coalesce(e.review, x.review) = 'currency' then 'currency' end,
         coalesce(e.fee_source, x.fee_source), case when e.order_id is null then x.fee_report_id else e.fee_report_id end
    from sale_e4 x
    left join public.royalty_entries e on e.order_id = x.order_id and e.kind = 'sale'
   where x.state in ('refunded','revoked') and x.refunded_at is not null
  union all
  select c.id, case when c.kind = 'return' then 'refund' else 'sale' end, public.jst_month(c.at), c.cast_id, c.product_id, 'card',
         c.contract_id, c.agency_id, c.sign * c.gross, c.sign * (c.gross - c.ex_tax), 0::bigint, c.sign * c.ex_tax,
         c.sign * c.ex_tax, coalesce(c.royalty_bps, 0), 'gross', c.royalty_months, c.period_start, c.period_end,
         c.in_period, case when c.in_period then c.sign * c.ex_tax * coalesce(c.royalty_bps, 0) else 0 end::bigint,
         coalesce(c.withholding, false),
         case when c.contract_id is null then 'no_contract' when c.royalty_bps is null then 'no_rate' end,
         'estimate', null::uuid
    from cs_e c
$$;

revoke execute on function public.admin_upsert_contract(uuid, uuid, uuid, uuid, boolean, timestamptz, timestamptz, boolean, text, integer, integer, text, boolean, integer) from public, anon, authenticated;
revoke execute on function public.admin_set_card_royalty(uuid, uuid, integer) from public, anon, authenticated;
revoke execute on function public.admin_record_card_sale(uuid, text, uuid, text, text, date, integer, integer, text, text, integer) from public, anon, authenticated;
revoke execute on function public.royalty_live_events(text) from public, anon, authenticated;
