-- Download cards (ADR-0040): a card sold offline carries a code; a signed-in user redeems it on the Web
-- and the product is theirs (the app shows it in the library). The grant is made by apply_verified_purchase
-- (provider 'card'), called only from redeem_card() after the server matched an unused card it issued.

-- ---------------------------------------------------------------- provider 'card'
alter table public.skus drop constraint skus_provider_check;
alter table public.skus add constraint skus_provider_check check (provider in ('apple','google','stripe','card'));
alter table public.orders drop constraint orders_provider_check;
alter table public.orders add constraint orders_provider_check check (provider in ('apple','google','stripe','card'));

-- The fee estimate for card sales (shop margin etc.), 0% unless the operator sets one.
alter table public.settlement_settings add column fee_card_bps integer not null default 0 check (fee_card_bps between 0 and 10000);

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
$$;

-- ---------------------------------------------------------------- tables
create table public.card_batches (
  id uuid primary key default gen_random_uuid(),
  -- Printed on every card with the serial (e.g. K7Q2M9-0042): not secret, used to find a card.
  ref text not null unique check (ref ~ '^[0-9A-HJKMNP-TV-Z]{6}$'),
  environment text not null check (environment in ('sandbox','production')),
  product_id uuid not null references public.products(id),
  label text not null check (char_length(btrim(label)) between 1 and 60),
  quantity integer not null check (quantity between 1 and 5000),
  -- Yen incl. tax: the amount of the order a redeemed card makes (royalties count it in that month).
  unit_price_jpy integer not null check (unit_price_jpy between 0 and 1000000),
  expires_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references auth.users(id) on delete set null,
  void_reason text,
  check ((voided_at is null) = (void_reason is null))
);
create index card_batches_product on public.card_batches(product_id);
alter table public.card_batches enable row level security;
alter table public.card_batches force row level security;

create table public.card_codes (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.card_batches(id),
  serial integer not null check (serial > 0),
  -- SHA-256 of the code. The code itself is never stored (it is derived again from CARD_CODE_SECRET).
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  state text not null default 'active' check (state in ('active','redeemed','voided','revoked')),
  redeemed_by uuid references auth.users(id) on delete set null,
  redeemed_at timestamptz,
  order_id uuid unique references public.orders(id),
  voided_at timestamptz,
  void_reason text,
  unique (batch_id, serial),
  check (state <> 'redeemed' or (redeemed_at is not null and order_id is not null)),
  check (state <> 'voided' or (voided_at is not null and void_reason is not null and order_id is null))
);
create index card_codes_redeemed_by on public.card_codes(redeemed_by) where redeemed_by is not null;
alter table public.card_codes enable row level security;
alter table public.card_codes force row level security;

-- A card is never deleted: it is the record of what was printed and sold.
create function public.card_codes_no_delete() returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'forbidden: cards are never deleted' using errcode = 'P0001';
end; $$;
create trigger card_codes_no_delete before delete on public.card_codes for each row execute function public.card_codes_no_delete();
create trigger card_batches_no_delete before delete on public.card_batches for each row execute function public.card_codes_no_delete();

-- ---------------------------------------------------------------- helpers
create function public.new_card_batch_ref()
returns text language plpgsql volatile set search_path = public as $$
declare a constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; b bytea := uuid_send(gen_random_uuid()); n bigint := 0; s text := ''; i int;
begin
  for i in 0..3 loop n := n * 256 + get_byte(b, i); end loop;
  for i in 1..6 loop s := substr(a, (n % 32)::int + 1, 1) || s; n := n / 32; end loop;
  return s;
end; $$;

-- Does the user already have the whole product (so a card would add nothing)?
create function public.card_product_owned(p_user uuid, p_product uuid, p_environment text)
returns boolean language sql stable set search_path = public as $$
  select case when p.kind in ('premium','photobook')
              then public.has_photobook_access(p_user, p.id, p_environment)
              else exists (select 1 from public.product_tracks pt where pt.product_id = p.id)
                   and not exists (select 1 from public.product_tracks pt
                                    where pt.product_id = p.id and not public.has_track_access(p_user, pt.track_id, p_environment))
         end
    from public.products p where p.id = p_product;
$$;

-- One word for the redeem page. The environment is part of the key: a sandbox card is unknown in production.
create function public.card_state(p_card uuid, p_user uuid)
returns text language sql stable set search_path = public as $$
  select case
    when c.state = 'redeemed' then case when p_user is not null and c.redeemed_by = p_user then 'redeemed_by_you' else 'used' end
    when c.state in ('voided','revoked') or b.voided_at is not null then 'void'
    when b.expires_at is not null and b.expires_at <= now() then 'expired'
    when p.status not in ('published','delisted') then 'not_available'
    when p_user is not null and public.card_product_owned(p_user, p.id, b.environment) then 'already_owned'
    else 'ready' end
    from public.card_codes c join public.card_batches b on b.id = c.batch_id join public.products p on p.id = b.product_id
   where c.id = p_card;
$$;

-- ---------------------------------------------------------------- staff
-- p_batch is chosen by the server: the codes are derived from it before the rows exist.
create function public.admin_create_card_batch(p_actor uuid, p_batch uuid, p_environment text, p_product uuid, p_label text,
                                                p_unit_price integer, p_expires_at timestamptz, p_hashes text[])
returns text language plpgsql set search_path = public as $$
declare v_id uuid := p_batch; v_ref text; v_n int := coalesce(array_length(p_hashes, 1), 0); i int;
begin
  perform public.assert_staff(p_actor, array['finance']);
  if p_environment not in ('sandbox','production') then raise exception 'invalid_input: environment' using errcode = 'P0001'; end if;
  if v_n < 1 or v_n > 5000 then raise exception 'invalid_input: quantity' using errcode = 'P0001'; end if;
  if p_expires_at is not null and p_expires_at <= now() then raise exception 'invalid_input: expires in the past' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.products where id = p_product) then raise exception 'not_found: product' using errcode = 'P0001'; end if;
  for i in 1..20 loop
    v_ref := public.new_card_batch_ref();
    exit when not exists (select 1 from public.card_batches where ref = v_ref);
  end loop;
  insert into public.card_batches(id, ref, environment, product_id, label, quantity, unit_price_jpy, expires_at, created_by)
  values (v_id, v_ref, p_environment, p_product, btrim(p_label), v_n, p_unit_price, p_expires_at, p_actor)
  returning id into v_id;
  insert into public.card_codes(batch_id, serial, code_hash)
  select v_id, h.ord::int, h.hash from unnest(p_hashes) with ordinality as h(hash, ord);
  -- The product's card SKU (one per product, shared by both environments), for apply_verified_purchase.
  insert into public.skus(product_id, provider, external_id, environment, active)
  values (p_product, 'card', 'card-' || p_product, 'any', true)
  on conflict (provider, external_id) do nothing;
  return v_ref;
end; $$;

create function public.admin_void_card_batch(p_actor uuid, p_batch uuid, p_environment text, p_reason text)
returns integer language plpgsql set search_path = public as $$
declare v_n integer;
begin
  perform public.assert_staff(p_actor, array['support','finance']);
  if p_reason is null or char_length(btrim(p_reason)) < 5 then raise exception 'invalid_input: reason required' using errcode = 'P0001'; end if;
  update public.card_batches set voided_at = now(), voided_by = p_actor, void_reason = btrim(p_reason)
   where id = p_batch and environment = p_environment and voided_at is null;
  if not found then
    if exists (select 1 from public.card_batches where id = p_batch and environment = p_environment) then
      raise exception 'conflict: already_void' using errcode = 'P0001';
    end if;
    raise exception 'not_found: batch' using errcode = 'P0001';
  end if;
  -- Unused cards stop working; redeemed ones stay (their buyers keep the product).
  update public.card_codes set state = 'voided', voided_at = now(), void_reason = btrim(p_reason)
   where batch_id = p_batch and state = 'active';
  get diagnostics v_n = row_count;
  return v_n;
end; $$;

create function public.admin_void_card(p_actor uuid, p_card uuid, p_environment text, p_reason text)
returns void language plpgsql set search_path = public as $$
declare v_card public.card_codes%rowtype;
begin
  perform public.assert_staff(p_actor, array['support','finance']);
  if p_reason is null or char_length(btrim(p_reason)) < 5 then raise exception 'invalid_input: reason required' using errcode = 'P0001'; end if;
  select c.* into v_card from public.card_codes c join public.card_batches b on b.id = c.batch_id
   where c.id = p_card and b.environment = p_environment for update of c;
  if not found then raise exception 'not_found: card' using errcode = 'P0001'; end if;
  if v_card.state <> 'active' then raise exception 'conflict: not_active (%)', v_card.state using errcode = 'P0001'; end if;
  update public.card_codes set state = 'voided', voided_at = now(), void_reason = btrim(p_reason) where id = p_card;
end; $$;

-- A stolen card that was already redeemed: the product is taken back and never given again.
create function public.admin_revoke_card(p_actor uuid, p_card uuid, p_environment text, p_reason text)
returns text language plpgsql set search_path = public as $$
declare v_card public.card_codes%rowtype; v_out text;
begin
  perform public.assert_staff(p_actor, array['finance']);
  if p_reason is null or char_length(btrim(p_reason)) < 5 then raise exception 'invalid_input: reason required' using errcode = 'P0001'; end if;
  select c.* into v_card from public.card_codes c join public.card_batches b on b.id = c.batch_id
   where c.id = p_card and b.environment = p_environment for update of c;
  if not found then raise exception 'not_found: card' using errcode = 'P0001'; end if;
  if v_card.state <> 'redeemed' then raise exception 'conflict: not_redeemed (%)', v_card.state using errcode = 'P0001'; end if;
  select outcome into v_out from public.apply_refund('card', p_environment, 'card:' || v_card.id, 'revoke', left('card: ' || btrim(p_reason), 500));
  update public.card_codes set state = 'revoked', voided_at = now(), void_reason = btrim(p_reason) where id = p_card;
  return v_out;
end; $$;

-- ---------------------------------------------------------------- redeem
-- p_hash is SHA-256 of a well-formed code, computed by the server. Outcomes:
--   redeemed | redeemed_by_you (same user again: same order) | used | void | expired | not_available
--   | already_owned (the card is NOT used: it can be given to someone else) | not_found
create function public.redeem_card(p_hash text, p_user uuid, p_environment text)
returns table(outcome text, order_id uuid, product_id uuid)
language plpgsql set search_path = public as $$
declare v_card public.card_codes%rowtype; v_batch public.card_batches%rowtype; v_state text; v_order uuid; v_out text;
begin
  if p_user is null then raise exception 'invalid_input: user required' using errcode = 'P0001'; end if;
  select c.* into v_card from public.card_codes c join public.card_batches b on b.id = c.batch_id
   where c.code_hash = p_hash and b.environment = p_environment for update of c;
  if not found then return query select 'not_found'::text, null::uuid, null::uuid; return; end if;
  select * into v_batch from public.card_batches where id = v_card.batch_id;
  v_state := public.card_state(v_card.id, p_user);
  if v_state = 'redeemed_by_you' then return query select v_state, v_card.order_id, v_batch.product_id; return; end if;
  if v_state <> 'ready' then return query select v_state, null::uuid, v_batch.product_id; return; end if;

  select r.order_id, r.outcome into v_order, v_out
    from public.apply_verified_purchase('card', p_environment, p_user, 'card-' || v_batch.product_id, 'card:' || v_card.id,
                                         v_batch.unit_price_jpy::bigint, 'JPY', now()) r;
  if v_out <> 'granted' then
    -- A card whose order exists but is not this user's fresh grant (e.g. revoked): never give it again.
    raise exception 'conflict: card_order_%', v_out using errcode = 'P0001';
  end if;
  update public.card_codes set state = 'redeemed', redeemed_by = p_user, redeemed_at = now(), order_id = v_order where id = v_card.id;
  return query select 'redeemed'::text, v_order, v_batch.product_id;
end; $$;

revoke execute on function public.card_codes_no_delete() from public, anon, authenticated;
revoke execute on function public.new_card_batch_ref() from public, anon, authenticated;
revoke execute on function public.card_product_owned(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.card_state(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.admin_create_card_batch(uuid, uuid, text, uuid, text, integer, timestamptz, text[]) from public, anon, authenticated;
revoke execute on function public.admin_void_card_batch(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.admin_void_card(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.admin_revoke_card(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.redeem_card(text, uuid, text) from public, anon, authenticated;

-- A card order has no payment provider to ask again (the card is the proof); refuse the request.
create or replace function public.admin_request_order_recheck(p_actor uuid, p_order uuid)
returns void language plpgsql set search_path = public as $$
declare v_order public.orders%rowtype;
begin
  perform public.assert_staff(p_actor, array['support','finance']);
  select * into v_order from public.orders where id = p_order for update;
  if not found then raise exception 'not_found: order' using errcode = 'P0001'; end if;
  if v_order.user_id is null
     and not exists (select 1 from public.gifts g where g.order_id = p_order and g.buyer_id is not null) then
    raise exception 'conflict: account deleted' using errcode = 'P0001';
  end if;
  if v_order.provider = 'card' then
    raise exception 'conflict: card orders have no provider to recheck' using errcode = 'P0001';
  end if;
  if v_order.provider = 'stripe' and v_order.provider_session_id is null then
    raise exception 'conflict: no checkout session' using errcode = 'P0001';
  end if;
  update public.orders set recheck_requested_at = now(), recheck_requested_by = p_actor where id = p_order;
  perform public.audit(p_actor, 'order.recheck_request', p_order::text, jsonb_build_object('provider', v_order.provider, 'state', v_order.state));
end; $$;
revoke execute on function public.admin_request_order_recheck(uuid, uuid) from public, anon, authenticated;
