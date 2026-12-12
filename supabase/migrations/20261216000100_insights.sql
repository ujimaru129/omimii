-- Sprint 5: sales dashboard inputs.
-- Product-interaction counts for the funnel (試聴→購入率). Privacy by construction (SPEC 分析):
-- only daily totals per event × product/track × platform are stored. No user id, device id, IP,
-- URL or timestamp finer than a JST day ever reaches the database. Sales, refunds and follows are
-- not collected from clients: they come from the server's own tables (confirmed transactions only).

create table public.analytics_daily (
  day date not null,
  environment text not null check (environment in ('sandbox','production')),
  event text not null check (event in ('view_product','preview_start','preview_complete','checkout_start','play_start','play_complete')),
  platform text not null check (platform in ('ios','android','web')),
  product_id uuid references public.products(id) on delete cascade,
  track_id uuid references public.tracks(id) on delete cascade,
  count integer not null default 0 check (count >= 0),
  check ((product_id is null) <> (track_id is null))
);
create unique index analytics_daily_key on public.analytics_daily
  (day, environment, event, platform, coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(track_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index analytics_daily_product on public.analytics_daily(product_id, day) where product_id is not null;
alter table public.analytics_daily enable row level security;
alter table public.analytics_daily force row level security;

/**
 * Adds one batch of client events. Product events need a published product, play events a track in
 * a published or delisted product; anything else is dropped silently (returns the count kept), so
 * junk ids cannot grow the table. Callers rate-limit and cap the batch size.
 */
create function public.record_analytics(p_environment text, p_platform text, p_events jsonb)
returns integer language plpgsql set search_path = public as $$
declare v_kept integer;
begin
  if p_environment not in ('sandbox','production') or p_platform not in ('ios','android','web') then
    raise exception 'invalid_input: environment/platform' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 50 then
    raise exception 'invalid_input: events' using errcode = 'P0001';
  end if;
  with ev as (
    select e->>'name' as name,
           case when (e->>'productId') ~* '^[0-9a-f-]{36}$' then (e->>'productId')::uuid end as product_id,
           case when (e->>'trackId') ~* '^[0-9a-f-]{36}$' then (e->>'trackId')::uuid end as track_id
      from jsonb_array_elements(p_events) e
  ), ok as (
    select ev.name, ev.product_id, null::uuid as track_id from ev
      join public.products p on p.id = ev.product_id and p.status = 'published'
     where ev.name in ('view_product','preview_start','preview_complete','checkout_start')
    union all
    select ev.name, null, ev.track_id from ev
     where ev.name in ('play_start','play_complete')
       and exists (select 1 from public.product_tracks pt join public.products p on p.id = pt.product_id
                    where pt.track_id = ev.track_id and p.status in ('published','delisted'))
  ), agg as (
    select name, product_id, track_id, count(*)::int as n from ok group by 1, 2, 3
  ), up as (
    insert into public.analytics_daily(day, environment, event, platform, product_id, track_id, count)
    select (now() at time zone 'Asia/Tokyo')::date, p_environment, name, p_platform, product_id, track_id, n from agg
    on conflict (day, environment, event, platform, coalesce(product_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(track_id, '00000000-0000-0000-0000-000000000000'::uuid))
    do update set count = public.analytics_daily.count + excluded.count
    returning 1
  )
  select coalesce(sum(n), 0)::int into v_kept from agg;
  return v_kept;
end; $$;

revoke execute on function public.record_analytics(text, text, jsonb) from public, anon, authenticated;

-- ------------------------------------------------------------------------- missing store amounts
-- Fix: a store order first recorded by billing/sync (RevenueCat REST has no price) kept amount NULL
-- even after the webhook with the price arrived, and counted as 0 yen in sales and royalties.
create or replace function public.apply_verified_purchase(
  p_provider text,          -- apple | google | stripe
  p_environment text,       -- sandbox | production
  p_user uuid,
  p_sku_external_id text,
  p_external_tx_id text,
  p_amount_minor bigint,
  p_currency text,
  p_paid_at timestamptz,
  p_order_id uuid default null,     -- Stripe: our order id carried in session metadata
  p_session_id text default null)
returns table(order_id uuid, outcome text)
language plpgsql set search_path = public as $$
declare
  v_sku public.skus%rowtype;
  v_order public.orders%rowtype;
begin
  if p_external_tx_id is null or p_user is null then
    raise exception 'invalid_input: tx id and user required' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tx:' || p_provider || ':' || p_environment || ':' || p_external_tx_id, 0));

  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'unknown_user: %', p_user using errcode = 'P0001';
  end if;

  -- Known SKU check. An inactive SKU still honours an already-completed purchase.
  select * into v_sku from public.skus where provider = p_provider and external_id = p_sku_external_id;
  if not found then
    raise exception 'unknown_sku: % %', p_provider, p_sku_external_id using errcode = 'P0001';
  end if;
  if v_sku.environment not in ('any', p_environment) then
    raise exception 'environment_mismatch: sku % is %', p_sku_external_id, v_sku.environment using errcode = 'P0001';
  end if;

  select * into v_order from public.orders
   where provider = p_provider and environment = p_environment and external_tx_id = p_external_tx_id
   for update;

  if not found and p_order_id is not null then
    select * into v_order from public.orders where id = p_order_id for update;
    if found and (v_order.provider <> p_provider or v_order.environment <> p_environment) then
      raise exception 'order_mismatch: provider/environment' using errcode = 'P0001';
    end if;
  end if;

  if found then
    if v_order.user_id is distinct from p_user then
      -- No automatic transfer between accounts (PAYMENT.md: 別ユーザーの復元).
      update public.orders set needs_review = true, review_note = 'ownership conflict', updated_at = now() where id = v_order.id;
      return query select v_order.id, 'ownership_conflict'::text;
      return;
    end if;
    if v_order.product_id <> v_sku.product_id then
      raise exception 'order_mismatch: sku/product' using errcode = 'P0001';
    end if;
    if v_order.amount_minor is not null and p_amount_minor is not null and v_order.provider = 'stripe'
       and v_order.amount_minor <> p_amount_minor then
      update public.orders set needs_review = true, review_note = 'amount mismatch', updated_at = now() where id = v_order.id;
      return query select v_order.id, 'amount_mismatch'::text;
      return;
    end if;
    if v_order.state in ('refunded','revoked') then
      return query select v_order.id, 'ignored_terminal'::text;   -- never resurrect
      return;
    end if;
    if v_order.state in ('paid','partially_refunded') then
      -- A client sync (no price from RevenueCat REST) may have recorded the order first; the webhook
      -- that follows carries the price: fill it in, never overwrite a known amount.
      if v_order.amount_minor is null and p_amount_minor is not null then
        update public.orders set amount_minor = p_amount_minor, currency = coalesce(upper(p_currency), currency), updated_at = now()
         where id = v_order.id;
      end if;
      return query select v_order.id, 'already_paid'::text;
      return;
    end if;
    update public.orders
       set state = 'paid', external_tx_id = coalesce(external_tx_id, p_external_tx_id),
           provider_session_id = coalesce(provider_session_id, p_session_id),
           sku_id = coalesce(sku_id, v_sku.id),
           amount_minor = coalesce(amount_minor, p_amount_minor),
           paid_at = coalesce(p_paid_at, now()), updated_at = now()
     where id = v_order.id;
  else
    insert into public.orders(user_id, product_id, sku_id, provider, external_tx_id, provider_session_id, state,
                              amount_minor, currency, environment, paid_at)
    values (p_user, v_sku.product_id, v_sku.id, p_provider, p_external_tx_id, p_session_id, 'paid',
            p_amount_minor, coalesce(upper(p_currency), 'JPY'), p_environment, coalesce(p_paid_at, now()))
    returning * into v_order;
  end if;

  perform public.snapshot_order_items(v_order.id);
  insert into public.purchase_grants(order_id, track_id, user_id)
  select oi.order_id, oi.track_id, p_user from public.order_items oi where oi.order_id = v_order.id
  on conflict do nothing;

  return query select v_order.id, 'granted'::text;
end; $$;

-- Royalties: an order whose amount is still unknown is flagged (no_amount) instead of silently 0.
create or replace function public.royalty_live_events(p_env text)
returns table(order_id uuid, kind text, natural_month date, cast_id uuid, product_id uuid, provider text,
              contract_id uuid, agency_id uuid, gross bigint, tax bigint, fee bigint, net bigint, base bigint,
              rate_bps integer, royalty_base text, royalty_months integer, period_start timestamptz, period_end timestamptz,
              in_period boolean, royalty_e4 bigint, withholding boolean, review text)
language sql stable set search_path = public as $$
  with s as (select * from public.settlement_settings where id),
  o as (
    select o.id, o.provider, o.state, o.paid_at, o.refunded_at, o.product_id, p.cast_id, p.published_at,
           case when o.currency = 'JPY' then coalesce(o.amount_minor, 0) else 0 end as gross,
           o.currency, o.amount_minor is null as no_amount, k.id as contract_id, k.agency_id, k.royalty_bps, k.royalty_months, k.royalty_base, k.withholding
      from public.orders o
      join public.products p on p.id = o.product_id
      left join lateral (select * from public.cast_contracts c where c.cast_id = p.cast_id and c.starts_at <= o.paid_at
                          order by c.starts_at desc limit 1) k on true
     where o.environment = p_env and o.paid_at is not null and o.state in ('paid','partially_refunded','refunded','revoked')
  ),
  a as (
    select o.*, (o.gross * 10000 / (10000 + s.tax_rate_bps))::bigint as ex_tax,
           (o.gross * case o.provider when 'apple' then s.fee_apple_bps when 'google' then s.fee_google_bps else s.fee_stripe_bps end / 10000)::bigint as fee,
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
           case when a.currency <> 'JPY' then 'currency' when a.no_amount then 'no_amount' when a.contract_id is null then 'no_contract'
                when a.royalty_bps is null then 'no_rate' when a.state = 'partially_refunded' then 'partial_refund' end as review,
           a.state, a.refunded_at
      from a
  ),
  sale_e4 as (
    select sale.*, case when sale.in_period then sale.base * sale.rate_bps else 0 end::bigint as royalty_e4 from sale
  )
  select order_id, kind, natural_month, cast_id, product_id, provider, contract_id, agency_id, gross, tax, fee, net, base,
         rate_bps, royalty_base, royalty_months, period_start, period_end, in_period, royalty_e4, withholding, review
    from sale_e4
  union all
  select x.order_id, 'refund', public.jst_month(x.refunded_at), x.cast_id, x.product_id, x.provider,
         coalesce(e.contract_id, x.contract_id), coalesce(e.agency_id, x.agency_id),
         -coalesce(e.gross, x.gross), -coalesce(e.tax, x.tax), -coalesce(e.fee, x.fee), -coalesce(e.net, x.net), -coalesce(e.base, x.base),
         coalesce(e.rate_bps, x.rate_bps), coalesce(e.royalty_base, x.royalty_base), coalesce(e.royalty_months, x.royalty_months),
         coalesce(e.period_start, x.period_start), coalesce(e.period_end, x.period_end), coalesce(e.in_period, x.in_period),
         -coalesce(e.royalty_e4, x.royalty_e4), coalesce(e.withholding, x.withholding),
         case when coalesce(e.review, x.review) = 'currency' then 'currency' end
    from sale_e4 x
    left join public.royalty_entries e on e.order_id = x.order_id and e.kind = 'sale'
   where x.state in ('refunded','revoked') and x.refunded_at is not null
$$;

-- Repair orders already recorded that way, from the price in their processed webhook (if any).
update public.orders o
   set amount_minor = round((e.payload->'event'->>'price_in_purchased_currency')::numeric)::bigint,
       currency = coalesce(upper(e.payload->'event'->>'currency'), o.currency), updated_at = now()
  from public.billing_events e
 where o.amount_minor is null and o.provider in ('apple','google') and e.provider = 'revenuecat'
   and e.environment = o.environment and e.payload->'event'->>'transaction_id' = o.external_tx_id
   and (e.payload->'event'->>'price_in_purchased_currency') ~ '^[0-9]+(\.[0-9]+)?$';
