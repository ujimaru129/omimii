-- Phase2 P2-4 (ADR-0017): store / payment payout reports, reconciliation with orders, actual fees
-- in royalty statements, manual adjustments and carrying a negative month into the next.
--
-- * A payout report is evidence for amounts only. It never creates or revokes access: a refund
--   that appears in a report but not in our orders is shown as an issue and checked with the
--   provider (recheck), like every other refund (kit CLAUDE.md: grants only via verified sources).
-- * Only the columns needed to reconcile are stored (no buyer e-mail, postal code or names).
-- * Matching is done when reading (join on the store transaction id / SKU), so an order that is
--   recorded after the report was imported is matched as soon as it exists.
-- * Open months use actual fees as soon as a report covers the order; closing a month freezes the
--   fee and where it came from. A report used by a closed month cannot be deleted.

-- ------------------------------------------------------------------------------------ reports
create table public.payout_reports (
  id uuid primary key default gen_random_uuid(),
  environment text not null check (environment in ('sandbox','production')),
  provider text not null check (provider in ('apple','google','stripe')),
  filename text not null check (char_length(filename) between 1 and 200 and filename !~ '[\x01-\x1f\x7f-\x9f]'),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  period_start date not null,
  period_end date not null check (period_end >= period_start),
  skipped jsonb not null default '{}'::jsonb,
  duplicates integer not null default 0 check (duplicates >= 0),
  imported_by uuid not null references auth.users(id),
  imported_at timestamptz not null default now(),
  unique (environment, provider, sha256)
);
create index payout_reports_list on public.payout_reports(environment, imported_at desc);

create table public.payout_lines (
  id uuid primary key default gen_random_uuid(),
  report_id uuid not null references public.payout_reports(id) on delete cascade,
  line_no integer not null check (line_no > 0),
  environment text not null check (environment in ('sandbox','production')),
  provider text not null check (provider in ('apple','google','stripe')),
  line_key text check (line_key is null or char_length(line_key) between 1 and 300),
  kind text not null check (kind in ('sale','refund')),
  ref text check (ref is null or char_length(ref) between 1 and 200),
  sku text check (sku is null or char_length(sku) between 1 and 200),
  quantity integer not null check (quantity > 0),
  gross bigint not null,
  fee bigint not null,
  tax bigint not null,
  payout bigint not null,
  unit_price bigint check (unit_price is null or unit_price >= 0),
  unit_payout bigint check (unit_payout is null or unit_payout >= 0),
  occurred_at timestamptz,
  ack_at timestamptz,
  ack_by uuid references auth.users(id),
  ack_note text check (ack_note is null or (char_length(btrim(ack_note)) between 5 and 200 and ack_note !~ '[\x01-\x1f\x7f-\x9f]')),
  unique (report_id, line_no),
  check (payout = gross - fee - tax),
  check ((kind = 'sale' and gross >= 0) or (kind = 'refund' and gross <= 0)),
  check ((provider = 'apple') = (ref is null)),
  check ((provider = 'apple') = (line_key is null)),
  check (provider <> 'apple' or (sku is not null and unit_price is not null and unit_payout is not null)),
  check ((ack_at is null) = (ack_note is null))
);
create unique index payout_lines_key on public.payout_lines(environment, provider, line_key) where line_key is not null;
create index payout_lines_ref on public.payout_lines(environment, provider, ref, kind) where ref is not null;
create index payout_lines_sku on public.payout_lines(environment, sku) where provider = 'apple';
create index payout_lines_report on public.payout_lines(report_id);

alter table public.payout_reports enable row level security;
alter table public.payout_reports force row level security;
alter table public.payout_lines enable row level security;
alter table public.payout_lines force row level security;

/**
 * Imports one parsed report (lines as JSON from the server's parser). Rejects the same file twice,
 * an App Store report whose period overlaps one already imported, and a file whose every line was
 * already imported from another file. Lines seen before (same key) are skipped and counted.
 */
create function public.admin_import_payout_report(
  p_actor uuid, p_env text, p_provider text, p_filename text, p_sha256 text,
  p_start date, p_end date, p_skipped jsonb, p_lines jsonb)
returns table(report_id uuid, inserted integer, duplicates integer)
language plpgsql set search_path = public as $$
declare v_id uuid; v_n integer; v_total integer;
begin
  perform public.assert_staff(p_actor, array['finance']);
  if p_env not in ('sandbox','production') or p_provider not in ('apple','google','stripe') then
    raise exception 'invalid_input: environment or provider' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 or jsonb_array_length(p_lines) > 100000 then
    raise exception 'invalid_input: lines' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('payout-import:' || p_env || ':' || p_provider, 0));
  if exists (select 1 from public.payout_reports r where r.environment = p_env and r.provider = p_provider and r.sha256 = p_sha256) then
    raise exception 'report_duplicate: this file has already been imported' using errcode = 'P0001';
  end if;
  if p_provider = 'apple' and exists (
    select 1 from public.payout_reports r
     where r.environment = p_env and r.provider = 'apple'
       and daterange(r.period_start, r.period_end, '[]') && daterange(p_start, p_end, '[]')) then
    raise exception 'report_overlap: an App Store report for this period has already been imported' using errcode = 'P0001';
  end if;
  v_total := jsonb_array_length(p_lines);
  insert into public.payout_reports(environment, provider, filename, sha256, period_start, period_end, skipped, imported_by)
  values (p_env, p_provider, btrim(p_filename), p_sha256, p_start, p_end, coalesce(p_skipped, '{}'::jsonb), p_actor)
  returning id into v_id;
  insert into public.payout_lines(report_id, line_no, environment, provider, line_key, kind, ref, sku, quantity,
                                  gross, fee, tax, payout, unit_price, unit_payout, occurred_at)
  select v_id, x.ord::integer, p_env, p_provider, x.l->>'key', x.l->>'kind', x.l->>'ref', x.l->>'sku', (x.l->>'quantity')::integer,
         (x.l->>'gross')::bigint, (x.l->>'fee')::bigint, (x.l->>'tax')::bigint, (x.l->>'payout')::bigint,
         (x.l->>'unitPrice')::bigint, (x.l->>'unitPayout')::bigint, (x.l->>'occurredAt')::timestamptz
    from jsonb_array_elements(p_lines) with ordinality as x(l, ord)
  on conflict (environment, provider, line_key) where line_key is not null do nothing;
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'report_duplicate: every line of this file has already been imported' using errcode = 'P0001';
  end if;
  update public.payout_reports set duplicates = v_total - v_n where id = v_id;
  perform public.audit(p_actor, 'payout.import', v_id::text, jsonb_build_object(
    'environment', p_env, 'provider', p_provider, 'period_start', p_start, 'period_end', p_end,
    'lines', v_n, 'duplicates', v_total - v_n, 'sha256', p_sha256));
  return query select v_id, v_n, v_total - v_n;
end; $$;

/** Deletes a mistaken import. Refused once a closed royalty month used one of its fees. */
create function public.admin_delete_payout_report(p_actor uuid, p_env text, p_id uuid)
returns void language plpgsql set search_path = public as $$
declare v_r public.payout_reports%rowtype;
begin
  perform public.assert_staff(p_actor, array['finance']);
  perform pg_advisory_xact_lock(hashtextextended('royalty-close:' || p_env, 0));
  select * into v_r from public.payout_reports where id = p_id and environment = p_env for update;
  if not found then raise exception 'not_found: report' using errcode = 'P0001'; end if;
  if exists (select 1 from public.royalty_entries e where e.fee_report_id = p_id) then
    raise exception 'report_locked: a closed royalty month uses this report' using errcode = 'P0001';
  end if;
  delete from public.payout_reports where id = p_id;
  perform public.audit(p_actor, 'payout.delete', p_id::text, jsonb_build_object(
    'environment', p_env, 'provider', v_r.provider, 'period_start', v_r.period_start, 'period_end', v_r.period_end, 'sha256', v_r.sha256));
end; $$;

/** Marks a reconciliation issue as checked by a person (with a note); it stays visible as checked. */
create function public.admin_ack_payout_line(p_actor uuid, p_env text, p_line uuid, p_note text)
returns void language plpgsql set search_path = public as $$
begin
  perform public.assert_staff(p_actor, array['finance']);
  update public.payout_lines set ack_at = now(), ack_by = p_actor, ack_note = btrim(p_note)
   where id = p_line and environment = p_env;
  if not found then raise exception 'not_found: line' using errcode = 'P0001'; end if;
  perform public.audit(p_actor, 'payout.ack', p_line::text, jsonb_build_object('environment', p_env));
end; $$;

/**
 * A report shows a refund that our order does not have (the refund notification never arrived).
 * The report alone does not revoke access: this flags the order for review, and finance decides on
 * the order screen (keep / revoke, admin_resolve_order_review) after checking the provider.
 */
create function public.admin_flag_order_from_payout(p_actor uuid, p_env text, p_line uuid)
returns uuid language plpgsql set search_path = public as $$
declare v_l public.payout_lines%rowtype; v_r public.payout_reports%rowtype; v_o public.orders%rowtype;
begin
  perform public.assert_staff(p_actor, array['finance']);
  select * into v_l from public.payout_lines where id = p_line and environment = p_env;
  if not found or v_l.kind <> 'refund' or v_l.ref is null then raise exception 'not_found: refund line' using errcode = 'P0001'; end if;
  select * into v_r from public.payout_reports where id = v_l.report_id;
  select * into v_o from public.orders
   where environment = p_env and provider = v_l.provider and external_tx_id = v_l.ref for update;
  if not found then raise exception 'not_found: order' using errcode = 'P0001'; end if;
  if v_o.state not in ('paid','partially_refunded') then
    raise exception 'conflict: nothing_to_flag (order is %)', v_o.state using errcode = 'P0001';
  end if;
  update public.orders
     set needs_review = true,
         review_note = left(coalesce(review_note || ' / ', '') || 'payout report refund ' || v_r.period_start || '..' || v_r.period_end || ' ' || (-v_l.gross) || ' JPY', 1000),
         updated_at = now()
   where id = v_o.id;
  perform public.audit(p_actor, 'order.flag_payout', v_o.id::text, jsonb_build_object(
    'environment', p_env, 'line', p_line, 'report', v_l.report_id, 'refund', -v_l.gross, 'state', v_o.state));
  return v_o.id;
end; $$;

-- ------------------------------------------------------------------------------ actual fees
/**
 * The actual fee of each order that a report covers:
 * - Stripe / Google: the sale lines of the order's transaction id, when they add up to the
 *   order amount (otherwise the amounts differ and the estimate stays; see reconciliation).
 * - App Store: price − partner share of the report line for the order's SKU and price, when the
 *   order was paid within the report's period (Apple's dates, read in Pacific time).
 * A fee outside 0..gross is never used.
 */
create function public.payout_order_fees(p_env text)
returns table(order_id uuid, fee bigint, report_id uuid)
language sql stable set search_path = public as $$
  with tx as (
    select l.provider, l.ref, sum(l.gross) as gross, sum(l.fee) as fee, min(l.report_id::text)::uuid as report_id
      from public.payout_lines l
     where l.environment = p_env and l.kind = 'sale' and l.ref is not null
     group by l.provider, l.ref
  )
  select o.id, tx.fee, tx.report_id
    from public.orders o
    join tx on tx.provider = o.provider and tx.ref = o.external_tx_id
   where o.environment = p_env and o.provider in ('stripe','google') and o.currency = 'JPY'
     and tx.gross = o.amount_minor and tx.fee between 0 and o.amount_minor
  union all
  select * from (
  select distinct on (o.id) o.id, l.unit_price - l.unit_payout, l.report_id
    from public.orders o
    join public.skus s on s.id = o.sku_id
    join public.payout_lines l on l.environment = o.environment and l.provider = 'apple' and l.kind = 'sale'
                              and l.sku = s.external_id and l.unit_price = o.amount_minor
    join public.payout_reports r on r.id = l.report_id
   where o.environment = p_env and o.provider = 'apple' and o.currency = 'JPY' and o.paid_at is not null
     and (o.paid_at at time zone 'America/Los_Angeles')::date between r.period_start and r.period_end
     and l.unit_price - l.unit_payout between 0 and o.amount_minor
   order by o.id, r.imported_at
  ) apple
$$;

-- ---------------------------------------------------------------------------- adjustments
create table public.royalty_adjustments (
  id uuid primary key default gen_random_uuid(),
  environment text not null check (environment in ('sandbox','production')),
  month date not null check (month = date_trunc('month', month)::date),
  cast_id uuid not null references public.casts(id),
  agency_id uuid references public.agencies(id),
  amount bigint not null check (amount <> 0 and amount between -10000000 and 10000000),
  kind text not null check (kind in ('manual','carry')),
  reason text not null check (char_length(btrim(reason)) between 5 and 200 and reason !~ '[\x01-\x1f\x7f-\x9f]'),
  source_month date check (source_month is null or source_month = date_trunc('month', source_month)::date),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  check ((kind = 'carry') = (source_month is not null))
);
create index royalty_adjustments_month on public.royalty_adjustments(environment, month);
create unique index royalty_adjustments_carry on public.royalty_adjustments
  (environment, source_month, cast_id, coalesce(agency_id, '00000000-0000-0000-0000-000000000000'::uuid)) where kind = 'carry';
alter table public.royalty_adjustments enable row level security;
alter table public.royalty_adjustments force row level security;

-- A month with only an adjustment is still a month to close.
create or replace function public.royalty_first_open_month(p_env text) returns date
language sql stable set search_path = public as $$
  select coalesce(
    (select (max(month) + interval '1 month')::date from public.royalty_closings where environment = p_env),
    (select min(m) from (
       select min(public.jst_month(paid_at)) as m from public.orders
        where environment = p_env and paid_at is not null and state in ('paid','partially_refunded','refunded','revoked')
       union all
       select min(month) from public.royalty_adjustments where environment = p_env) x),
    public.jst_month(now()))
$$;

create function public.admin_add_royalty_adjustment(
  p_actor uuid, p_env text, p_month date, p_cast uuid, p_agency uuid, p_amount bigint, p_reason text)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  perform public.assert_staff(p_actor, array['finance']);
  if p_env not in ('sandbox','production') then raise exception 'invalid_input: environment' using errcode = 'P0001'; end if;
  if p_month <> date_trunc('month', p_month)::date then raise exception 'invalid_input: month must be the first day' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('royalty-close:' || p_env, 0));
  if exists (select 1 from public.royalty_closings c where c.environment = p_env and c.month >= p_month) then
    raise exception 'month_closed: % is closed', to_char(p_month, 'YYYY-MM') using errcode = 'P0001';
  end if;
  if p_month > public.jst_month(now()) then raise exception 'invalid_input: future month' using errcode = 'P0001'; end if;
  if not exists (select 1 from public.casts where id = p_cast) then raise exception 'not_found: cast' using errcode = 'P0001'; end if;
  if p_agency is not null and not exists (select 1 from public.agencies where id = p_agency) then
    raise exception 'not_found: agency' using errcode = 'P0001';
  end if;
  insert into public.royalty_adjustments(environment, month, cast_id, agency_id, amount, kind, reason, created_by)
  values (p_env, p_month, p_cast, p_agency, p_amount, 'manual', btrim(p_reason), p_actor)
  returning id into v_id;
  perform public.audit(p_actor, 'royalty.adjust', v_id::text, jsonb_build_object(
    'environment', p_env, 'month', to_char(p_month, 'YYYY-MM'), 'cast_id', p_cast, 'agency_id', p_agency, 'amount', p_amount, 'reason', btrim(p_reason)));
  return v_id;
end; $$;

create function public.admin_delete_royalty_adjustment(p_actor uuid, p_env text, p_id uuid)
returns void language plpgsql set search_path = public as $$
declare v_a public.royalty_adjustments%rowtype;
begin
  perform public.assert_staff(p_actor, array['finance']);
  perform pg_advisory_xact_lock(hashtextextended('royalty-close:' || p_env, 0));
  select * into v_a from public.royalty_adjustments where id = p_id and environment = p_env for update;
  if not found then raise exception 'not_found: adjustment' using errcode = 'P0001'; end if;
  if exists (select 1 from public.royalty_closings c where c.environment = p_env and c.month >= v_a.month) then
    raise exception 'month_closed: % is closed', to_char(v_a.month, 'YYYY-MM') using errcode = 'P0001';
  end if;
  if v_a.kind <> 'manual' then
    raise exception 'conflict: a carried balance cannot be deleted (add a manual adjustment instead)' using errcode = 'P0001';
  end if;
  delete from public.royalty_adjustments where id = p_id;
  perform public.audit(p_actor, 'royalty.adjust_delete', p_id::text, jsonb_build_object(
    'environment', p_env, 'month', to_char(v_a.month, 'YYYY-MM'), 'cast_id', v_a.cast_id, 'amount', v_a.amount));
end; $$;

-- ------------------------------------------------------------------- statements with fee source
alter table public.royalty_entries
  add column fee_source text not null default 'estimate' check (fee_source in ('estimate','actual')),
  add column fee_report_id uuid references public.payout_reports(id);
create index royalty_entries_fee_report on public.royalty_entries(fee_report_id) where fee_report_id is not null;

drop function public.royalty_events(text, date);
drop function public.royalty_open_events(text, date, date);
drop function public.royalty_live_events(text);

create function public.royalty_live_events(p_env text)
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
             (o.gross * case o.provider when 'apple' then s.fee_apple_bps when 'google' then s.fee_google_bps else s.fee_stripe_bps end / 10000)::bigint) as fee,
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

create function public.royalty_open_events(p_env text, p_month date, p_first date)
returns table(order_id uuid, kind text, natural_month date, cast_id uuid, product_id uuid, provider text,
              contract_id uuid, agency_id uuid, gross bigint, tax bigint, fee bigint, net bigint, base bigint,
              rate_bps integer, royalty_base text, royalty_months integer, period_start timestamptz, period_end timestamptz,
              in_period boolean, royalty_e4 bigint, withholding boolean, review text, fee_source text, fee_report_id uuid)
language sql stable set search_path = public as $$
  select l.* from public.royalty_live_events(p_env) l
   where not exists (select 1 from public.royalty_entries e where e.order_id = l.order_id and e.kind = l.kind)
     and (l.natural_month = p_month or (p_month = p_first and l.natural_month < p_month))
$$;

create function public.royalty_events(p_env text, p_month date)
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
    return query select e.order_id, e.kind, e.natural_month, e.cast_id, e.product_id, e.provider, e.contract_id, e.agency_id,
                        e.gross, e.tax, e.fee, e.net, e.base, e.rate_bps, e.royalty_base, e.royalty_months, e.period_start,
                        e.period_end, e.in_period, e.royalty_e4, e.withholding, e.review, e.fee_source, e.fee_report_id
                   from public.royalty_entries e where e.environment = p_env and e.month = p_month;
    return;
  end if;
  return query select * from public.royalty_open_events(p_env, p_month, public.royalty_first_open_month(p_env));
end; $$;

/** Close (ADR-0011) + freezes fee source; a talent whose month ends negative is carried into the next month. */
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
  with ev as (select * from public.royalty_open_events(p_env, p_month, p_month)),
  closing as (insert into public.royalty_closings(environment, month, closed_by, settings) values (p_env, p_month, p_actor, v_settings))
  insert into public.royalty_entries(order_id, kind, environment, month, natural_month, cast_id, product_id, provider, contract_id,
                                     agency_id, gross, tax, fee, net, base, rate_bps, royalty_base, royalty_months, period_start,
                                     period_end, in_period, royalty_e4, withholding, review, fee_source, fee_report_id)
  select e.order_id, e.kind, p_env, p_month, e.natural_month, e.cast_id, e.product_id, e.provider, e.contract_id, e.agency_id,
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

revoke all on table public.payout_reports, public.payout_lines, public.royalty_adjustments from public, anon, authenticated;
revoke execute on function public.admin_import_payout_report(uuid, text, text, text, text, date, date, jsonb, jsonb) from public, anon, authenticated;
revoke execute on function public.admin_delete_payout_report(uuid, text, uuid) from public, anon, authenticated;
revoke execute on function public.admin_ack_payout_line(uuid, text, uuid, text) from public, anon, authenticated;
revoke execute on function public.admin_flag_order_from_payout(uuid, text, uuid) from public, anon, authenticated;
revoke execute on function public.payout_order_fees(text) from public, anon, authenticated;
revoke execute on function public.royalty_first_open_month(text) from public, anon, authenticated;
revoke execute on function public.admin_add_royalty_adjustment(uuid, text, date, uuid, uuid, bigint, text) from public, anon, authenticated;
revoke execute on function public.admin_delete_royalty_adjustment(uuid, text, uuid) from public, anon, authenticated;
revoke execute on function public.royalty_live_events(text) from public, anon, authenticated;
revoke execute on function public.royalty_open_events(text, date, date) from public, anon, authenticated;
revoke execute on function public.royalty_events(text, date) from public, anon, authenticated;
revoke execute on function public.admin_close_royalty_month(uuid, text, date) from public, anon, authenticated;
