-- Download card sales (ADR-0040 §15). Operator's choice: royalties are paid on every card SOLD
-- (by hand at events or through shops), not only on the cards that get redeemed.
--
--   * card_sales records how many cards of a batch were sold (or returned by a shop) on a day, and
--     the amount per card the operator receives (tax included). It feeds the royalty statement.
--   * A batch's royalty_basis is 'sold' (new batches) or 'redeemed' (batches issued before this
--     change keep counting at redemption). For a 'sold' batch the redemption order still grants the
--     work, but it is left out of the royalties so a card is never counted twice.
--   * royalty_entries can now hold an event from a card sale (card_sale_id) instead of an order.
--     royalty_*_events keep their columns; `order_id` there is the id of the order or the card sale.

alter table public.card_batches add column royalty_basis text not null default 'redeemed'
  check (royalty_basis in ('sold','redeemed'));
alter table public.card_batches alter column royalty_basis set default 'sold';

create table public.card_sales (
  id uuid primary key default gen_random_uuid(),
  environment text not null check (environment in ('sandbox','production')),
  batch_id uuid not null references public.card_batches(id),
  kind text not null check (kind in ('sale','return')),
  channel text not null check (channel in ('direct','shop')),
  sold_on date not null,
  quantity integer not null check (quantity between 1 and 5000),
  unit_amount_jpy integer not null check (unit_amount_jpy between 0 and 1000000),
  counterparty text check (counterparty is null or (char_length(btrim(counterparty)) between 1 and 80 and counterparty !~ '[\x01-\x1f\x7f-\x9f]')),
  note text check (note is null or (char_length(btrim(note)) between 1 and 200 and note !~ '[\x01-\x1f\x7f-\x9f]')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index card_sales_batch on public.card_sales(batch_id, sold_on);
create index card_sales_env_month on public.card_sales(environment, sold_on);
alter table public.card_sales enable row level security;
alter table public.card_sales force row level security;

-- ------------------------------------------------------------------ royalty entries from card sales
alter table public.royalty_entries drop constraint royalty_entries_pkey;
alter table public.royalty_entries alter column order_id drop not null;
alter table public.royalty_entries add column card_sale_id uuid references public.card_sales(id);
alter table public.royalty_entries add constraint royalty_entries_one_source check (num_nonnulls(order_id, card_sale_id) = 1);
create unique index royalty_entries_order_kind on public.royalty_entries(order_id, kind) where order_id is not null;
create unique index royalty_entries_card_sale_kind on public.royalty_entries(card_sale_id, kind) where card_sale_id is not null;

/** A card sale's day as a moment: midnight in Tokyo. */
create function public.card_sale_at(p_day date) returns timestamptz
language sql immutable set search_path = public as $$ select (p_day::timestamp at time zone 'Asia/Tokyo') $$;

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
           o.currency, k.id as contract_id, k.agency_id, k.royalty_bps, k.royalty_months, k.royalty_base, k.withholding,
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
  -- Card sales of 'sold' batches: a sale (+) or a shop's return (−), at the card fee rate.
  cs as (
    select x.id, x.kind, public.card_sale_at(x.sold_on) as at, b.product_id, p.cast_id, p.published_at,
           (x.quantity::bigint * x.unit_amount_jpy) as gross,
           k.id as contract_id, k.agency_id, k.royalty_bps, k.royalty_months, k.royalty_base, k.withholding
      from public.card_sales x
      join public.card_batches b on b.id = x.batch_id
      join public.products p on p.id = b.product_id
      left join lateral (select * from public.cast_contracts c where c.cast_id = p.cast_id and c.starts_at <= public.card_sale_at(x.sold_on)
                          order by c.starts_at desc limit 1) k on true
     where x.environment = p_env and b.royalty_basis = 'sold'
  ),
  cs_a as (
    select cs.*, (cs.gross * 10000 / (10000 + s.tax_rate_bps))::bigint as ex_tax, (cs.gross * s.fee_card_bps / 10000)::bigint as fee,
           coalesce(cs.published_at, cs.at) as period_start,
           coalesce(cs.published_at, cs.at) + make_interval(months => cs.royalty_months) as period_end
      from cs cross join s
  ),
  cs_e as (
    select cs_a.*, case when cs_a.royalty_base = 'gross' then cs_a.ex_tax else cs_a.ex_tax - cs_a.fee end as base,
           (cs_a.royalty_months is null or cs_a.at < cs_a.period_end) as in_period,
           case when cs_a.kind = 'return' then -1 else 1 end as sign
      from cs_a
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
         c.contract_id, c.agency_id, c.sign * c.gross, c.sign * (c.gross - c.ex_tax), c.sign * c.fee, c.sign * (c.ex_tax - c.fee),
         c.sign * c.base, coalesce(c.royalty_bps, 0), coalesce(c.royalty_base, 'net'), c.royalty_months, c.period_start, c.period_end,
         c.in_period, case when c.in_period then c.sign * c.base * coalesce(c.royalty_bps, 0) else 0 end::bigint,
         coalesce(c.withholding, false),
         case when c.contract_id is null then 'no_contract' when c.royalty_bps is null then 'no_rate' end,
         'estimate', null::uuid
    from cs_e c
$$;

create or replace function public.royalty_open_events(p_env text, p_month date, p_first date)
returns table(order_id uuid, kind text, natural_month date, cast_id uuid, product_id uuid, provider text,
              contract_id uuid, agency_id uuid, gross bigint, tax bigint, fee bigint, net bigint, base bigint,
              rate_bps integer, royalty_base text, royalty_months integer, period_start timestamptz, period_end timestamptz,
              in_period boolean, royalty_e4 bigint, withholding boolean, review text, fee_source text, fee_report_id uuid)
language sql stable set search_path = public as $$
  select l.* from public.royalty_live_events(p_env) l
   where not exists (select 1 from public.royalty_entries e
                      where (e.order_id = l.order_id or e.card_sale_id = l.order_id) and e.kind = l.kind)
     and (l.natural_month = p_month or (p_month = p_first and l.natural_month < p_month))
$$;

create or replace function public.royalty_events(p_env text, p_month date)
returns table(order_id uuid, kind text, natural_month date, cast_id uuid, product_id uuid, provider text,
              contract_id uuid, agency_id uuid, gross bigint, tax bigint, fee bigint, net bigint, base bigint,
              rate_bps integer, royalty_base text, royalty_months integer, period_start timestamptz, period_end timestamptz,
              in_period boolean, royalty_e4 bigint, withholding boolean, review text, fee_source text, fee_report_id uuid)
language plpgsql stable set search_path = public as $$
begin
  if p_month <> date_trunc('month', p_month)::date then
    raise exception 'invalid_input: month must be the first day' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.royalty_closings c where c.environment = p_env and c.month = p_month) then
    return query select coalesce(e.order_id, e.card_sale_id), e.kind, e.natural_month, e.cast_id, e.product_id, e.provider,
                        e.contract_id, e.agency_id, e.gross, e.tax, e.fee, e.net, e.base, e.rate_bps, e.royalty_base,
                        e.royalty_months, e.period_start, e.period_end, e.in_period, e.royalty_e4, e.withholding, e.review,
                        e.fee_source, e.fee_report_id
                   from public.royalty_entries e where e.environment = p_env and e.month = p_month;
    return;
  end if;
  return query select * from public.royalty_open_events(p_env, p_month, public.royalty_first_open_month(p_env));
end; $$;

-- A month with only a card sale is still a month to close.
create or replace function public.royalty_first_open_month(p_env text) returns date
language sql stable set search_path = public as $$
  select coalesce(
    (select (max(month) + interval '1 month')::date from public.royalty_closings where environment = p_env),
    (select min(m) from (
       select min(public.jst_month(paid_at)) as m from public.orders
        where environment = p_env and paid_at is not null and state in ('paid','partially_refunded','refunded','revoked')
       union all
       select min(month) from public.royalty_adjustments where environment = p_env
       union all
       select min(date_trunc('month', sold_on)::date) from public.card_sales where environment = p_env) x),
    public.jst_month(now()))
$$;

/** Close (ADR-0011): as before, and an event of a card sale is frozen with card_sale_id. */
create or replace function public.admin_close_royalty_month(p_actor uuid, p_env text, p_month date)
returns integer language plpgsql set search_path = public as $$
declare v_n integer; v_settings jsonb; v_carried integer;
begin
  perform public.assert_staff(p_actor, array['finance']);
  if p_env not in ('sandbox','production') then raise exception 'invalid_input: environment' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('royalty-close:' || p_env, 0));
  if p_month <> date_trunc('month', p_month)::date then
    raise exception 'invalid_input: month must be the first day' using errcode = 'P0001';
  end if;
  if p_month <> public.royalty_first_open_month(p_env) then
    raise exception 'conflict: not_next_month (close % first)', to_char(public.royalty_first_open_month(p_env), 'YYYY-MM') using errcode = 'P0001';
  end if;
  if (now() at time zone 'Asia/Tokyo')::date < (p_month + interval '1 month')::date then
    raise exception 'conflict: month_not_ended' using errcode = 'P0001';
  end if;
  select to_jsonb(s) - 'id' - 'updated_by' - 'updated_at' into v_settings from public.settlement_settings s where id;
  -- One statement: every part sees the same snapshot, so the events are read before the month is marked closed.
  with ev as (select l.*, exists (select 1 from public.card_sales x where x.id = l.order_id) as is_card_sale
                from public.royalty_open_events(p_env, p_month, p_month) l),
  closing as (insert into public.royalty_closings(environment, month, closed_by, settings) values (p_env, p_month, p_actor, v_settings))
  insert into public.royalty_entries(order_id, card_sale_id, kind, environment, month, natural_month, cast_id, product_id, provider,
                                     contract_id, agency_id, gross, tax, fee, net, base, rate_bps, royalty_base, royalty_months,
                                     period_start, period_end, in_period, royalty_e4, withholding, review, fee_source, fee_report_id)
  select case when e.is_card_sale then null else e.order_id end, case when e.is_card_sale then e.order_id end,
         e.kind, p_env, p_month, e.natural_month, e.cast_id, e.product_id, e.provider, e.contract_id, e.agency_id,
         e.gross, e.tax, e.fee, e.net, e.base, e.rate_bps, e.royalty_base, e.royalty_months, e.period_start, e.period_end,
         e.in_period, e.royalty_e4, e.withholding, e.review, e.fee_source, e.fee_report_id
    from ev e;
  get diagnostics v_n = row_count;

  -- Negative totals (refunds above sales) are not paid; the amount (rounded toward zero, as on the
  -- statement) becomes a carried adjustment of the next month for the same talent and payee.
  insert into public.royalty_adjustments(environment, month, cast_id, agency_id, amount, kind, reason, source_month, created_by)
  select p_env, (p_month + interval '1 month')::date, t.cast_id, t.agency_id, -((-t.e4) / 10000), 'carry',
         to_char(p_month, 'YYYY"年"FMMM"月"') || 'の返金超過を繰越', p_month, p_actor
    from (
      select x.cast_id, x.agency_id, sum(x.e4)::bigint as e4 from (
        select e.cast_id, e.agency_id, e.royalty_e4 as e4 from public.royalty_entries e where e.environment = p_env and e.month = p_month
        union all
        select a.cast_id, a.agency_id, a.amount * 10000 from public.royalty_adjustments a where a.environment = p_env and a.month = p_month
      ) x group by x.cast_id, x.agency_id
    ) t
   where t.e4 <= -10000;
  get diagnostics v_carried = row_count;
  perform public.audit(p_actor, 'royalty.close', to_char(p_month, 'YYYY-MM'),
    jsonb_build_object('environment', p_env, 'entries', v_n, 'carried', v_carried, 'settings', v_settings));
  return v_n;
end; $$;

-- ------------------------------------------------------------------ recording sales
/**
 * Record a sale or a shop's return. The batch row is locked so two records cannot both pass the
 * count check: sold (sales − returns) never exceeds the cards that can still be sold (issued minus
 * cards voided one by one), and a return never exceeds what was sold. A voided batch takes no new
 * sale (its unused cards no longer work), but a return is still accepted.
 */
create function public.admin_record_card_sale(
  p_actor uuid, p_env text, p_batch uuid, p_kind text, p_channel text, p_sold_on date, p_quantity integer,
  p_unit_amount integer, p_counterparty text, p_note text)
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
  insert into public.card_sales(environment, batch_id, kind, channel, sold_on, quantity, unit_amount_jpy, counterparty, note, created_by)
  values (p_env, p_batch, p_kind, p_channel, p_sold_on, p_quantity, p_unit_amount, nullif(btrim(p_counterparty), ''), nullif(btrim(p_note), ''), p_actor)
  returning id into v_id;
  return v_id;
end; $$;

/** Delete a mistaken record, only while it is not in a closed royalty month. */
create function public.admin_delete_card_sale(p_actor uuid, p_env text, p_id uuid)
returns public.card_sales language plpgsql set search_path = public as $$
declare v_s public.card_sales%rowtype; v_sold bigint;
begin
  perform public.assert_staff(p_actor, array['finance']);
  perform pg_advisory_xact_lock(hashtextextended('royalty-close:' || p_env, 0));
  select * into v_s from public.card_sales where id = p_id and environment = p_env;
  if not found then raise exception 'not_found: card sale' using errcode = 'P0001'; end if;
  perform 1 from public.card_batches where id = v_s.batch_id for update;
  if exists (select 1 from public.royalty_entries e where e.card_sale_id = p_id) then
    raise exception 'month_closed: the royalty month of this record is closed (record a return instead)' using errcode = 'P0001';
  end if;
  if v_s.kind = 'sale' then
    select coalesce(sum(case when kind = 'sale' then quantity else -quantity end), 0) into v_sold
      from public.card_sales where batch_id = v_s.batch_id and id <> p_id;
    if v_sold < 0 then raise exception 'conflict: returns_exceed_sales (delete the return first)' using errcode = 'P0001'; end if;
  end if;
  delete from public.card_sales where id = p_id;
  return v_s;
end; $$;

revoke all on table public.card_sales from public, anon, authenticated;
revoke execute on function public.card_sale_at(date) from public, anon, authenticated;
revoke execute on function public.royalty_live_events(text) from public, anon, authenticated;
revoke execute on function public.royalty_open_events(text, date, date) from public, anon, authenticated;
revoke execute on function public.royalty_events(text, date) from public, anon, authenticated;
revoke execute on function public.royalty_first_open_month(text) from public, anon, authenticated;
revoke execute on function public.admin_close_royalty_month(uuid, text, date) from public, anon, authenticated;
revoke execute on function public.admin_record_card_sale(uuid, text, uuid, text, text, date, integer, integer, text, text) from public, anon, authenticated;
revoke execute on function public.admin_delete_card_sale(uuid, text, uuid) from public, anon, authenticated;
