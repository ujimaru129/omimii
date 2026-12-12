-- Monthly royalty statements (operator back office, finance / admin only).
--
-- * Royalty terms live on the contract, separately from the sales permission (`ends_at`):
--   royalty_months counts from each product's first publication; royalty_base chooses what the
--   rate applies to; withholding marks payees that are individuals.
-- * Payee = the contract's agency when set, otherwise the cast. Contact person name / e-mail are
--   kept for both, readable only through finance/admin routes (never in public APIs).
-- * Amounts for an open month are computed live from orders with the current estimate settings.
--   Closing a month freezes every event in it into royalty_entries (with the settings used), so a
--   closed statement never changes. Months close in order; an event that arrives late for a
--   closed month (or a refund after close) is counted in the first open month instead.
-- * Royalty amounts are kept exactly in 1/10000 yen (base × rate_bps); the payee total per cast
--   and month is rounded down once.

-- ------------------------------------------------------------------------------- payee contacts
alter table public.agencies
  add column contact_name text check (contact_name is null or char_length(contact_name) between 1 and 100),
  add column contact_email text check (contact_email is null or (char_length(contact_email) <= 254 and contact_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  add column updated_at timestamptz not null default now(),
  add constraint agencies_name_len check (char_length(btrim(name)) between 1 and 120);
create unique index agencies_name_unique on public.agencies (lower(btrim(name)));

-- Contact for casts paid directly (no agency). Separate from casts so that editor-facing cast
-- queries cannot pick it up by accident.
create table public.cast_payment_contacts (
  cast_id uuid primary key references public.casts(id),
  contact_name text check (contact_name is null or char_length(contact_name) between 1 and 100),
  contact_email text check (contact_email is null or (char_length(contact_email) <= 254 and contact_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------------------------------ contract terms
alter table public.cast_contracts
  add column royalty_months integer check (royalty_months is null or royalty_months between 1 and 240),
  add column royalty_base text not null default 'net' check (royalty_base in ('net','gross')),
  add column withholding boolean not null default false;

drop function public.admin_upsert_contract(uuid, uuid, uuid, uuid, boolean, timestamptz, timestamptz, boolean, text, integer);
create function public.admin_upsert_contract(
  p_actor uuid, p_id uuid, p_cast uuid, p_agency uuid, p_adult_verified boolean,
  p_starts timestamptz, p_ends timestamptz, p_continuing boolean, p_terms_ref text, p_royalty_bps int,
  p_royalty_months int, p_royalty_base text, p_withholding boolean)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  perform public.assert_staff(p_actor, array['admin']);
  insert into public.cast_contracts(id, cast_id, agency_id, adult_verified, starts_at, ends_at, continuing_access, terms_ref,
                                    royalty_bps, royalty_months, royalty_base, withholding)
  values (coalesce(p_id, gen_random_uuid()), p_cast, p_agency, p_adult_verified, p_starts, p_ends, p_continuing, p_terms_ref,
          p_royalty_bps, p_royalty_months, coalesce(p_royalty_base, 'net'), coalesce(p_withholding, false))
  on conflict (id) do update set agency_id = excluded.agency_id, adult_verified = excluded.adult_verified,
     starts_at = excluded.starts_at, ends_at = excluded.ends_at, continuing_access = excluded.continuing_access,
     terms_ref = excluded.terms_ref, royalty_bps = excluded.royalty_bps, royalty_months = excluded.royalty_months,
     royalty_base = excluded.royalty_base, withholding = excluded.withholding
  returning id into v_id;
  perform public.audit(p_actor, 'contract.upsert', v_id::text, jsonb_build_object(
    'cast_id', p_cast, 'agency_id', p_agency, 'royalty_bps', p_royalty_bps, 'royalty_months', p_royalty_months,
    'royalty_base', coalesce(p_royalty_base, 'net'), 'withholding', coalesce(p_withholding, false)));
  return v_id;
end; $$;

-- ---------------------------------------------------------------------------- estimate settings
-- Store / payment fees are estimates until reconciled with store payout reports (ADR 0011).
create table public.settlement_settings (
  id boolean primary key default true check (id),
  tax_rate_bps integer not null default 1000 check (tax_rate_bps between 0 and 5000),
  fee_apple_bps integer not null default 1500 check (fee_apple_bps between 0 and 10000),
  fee_google_bps integer not null default 1500 check (fee_google_bps between 0 and 10000),
  fee_stripe_bps integer not null default 360 check (fee_stripe_bps between 0 and 10000),
  withholding_bps integer not null default 1021 check (withholding_bps between 0 and 10000),
  withholding_high_bps integer not null default 2042 check (withholding_high_bps between 0 and 10000),
  withholding_threshold integer not null default 1000000 check (withholding_threshold >= 0),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id)
);
insert into public.settlement_settings default values;

-- ------------------------------------------------------------------------------ closed months
create table public.royalty_closings (
  environment text not null check (environment in ('sandbox','production')),
  month date not null check (month = date_trunc('month', month)::date),
  closed_at timestamptz not null default now(),
  closed_by uuid not null references auth.users(id),
  settings jsonb not null,
  primary key (environment, month)
);

create table public.royalty_entries (
  order_id uuid not null references public.orders(id),
  kind text not null check (kind in ('sale','refund')),
  environment text not null,
  month date not null,
  natural_month date not null,
  cast_id uuid not null references public.casts(id),
  product_id uuid not null references public.products(id),
  provider text not null,
  contract_id uuid references public.cast_contracts(id),
  agency_id uuid references public.agencies(id),
  gross bigint not null,
  tax bigint not null,
  fee bigint not null,
  net bigint not null,
  base bigint not null,
  rate_bps integer not null,
  royalty_base text not null,
  royalty_months integer,
  period_start timestamptz,
  period_end timestamptz,
  in_period boolean not null,
  royalty_e4 bigint not null,
  withholding boolean not null,
  review text,
  primary key (order_id, kind),
  foreign key (environment, month) references public.royalty_closings(environment, month)
);
create index royalty_entries_month on public.royalty_entries(environment, month);

alter table public.cast_payment_contacts enable row level security;
alter table public.cast_payment_contacts force row level security;
alter table public.settlement_settings enable row level security;
alter table public.settlement_settings force row level security;
alter table public.royalty_closings enable row level security;
alter table public.royalty_closings force row level security;
alter table public.royalty_entries enable row level security;
alter table public.royalty_entries force row level security;

-- ------------------------------------------------------------------------------- computation
create function public.jst_month(p_ts timestamptz) returns date
language sql immutable set search_path = public as $$
  select date_trunc('month', p_ts at time zone 'Asia/Tokyo')::date
$$;

/** Month that the next close must be: the one after the last closed month, or the first month with a sale. */
create function public.royalty_first_open_month(p_env text) returns date
language sql stable set search_path = public as $$
  select coalesce(
    (select (max(month) + interval '1 month')::date from public.royalty_closings where environment = p_env),
    (select min(public.jst_month(paid_at)) from public.orders
      where environment = p_env and paid_at is not null and state in ('paid','partially_refunded','refunded','revoked')),
    public.jst_month(now()))
$$;

/**
 * Every sale and refund event of an environment with amounts computed from the current contract
 * and settings (refunds of an already closed sale reverse the frozen amounts instead).
 * review: currency (non-JPY, excluded), no_contract, no_rate, partial_refund (not deducted).
 */
create function public.royalty_live_events(p_env text)
returns table(order_id uuid, kind text, natural_month date, cast_id uuid, product_id uuid, provider text,
              contract_id uuid, agency_id uuid, gross bigint, tax bigint, fee bigint, net bigint, base bigint,
              rate_bps integer, royalty_base text, royalty_months integer, period_start timestamptz, period_end timestamptz,
              in_period boolean, royalty_e4 bigint, withholding boolean, review text)
language sql stable set search_path = public as $$
  with s as (select * from public.settlement_settings where id),
  o as (
    select o.id, o.provider, o.state, o.paid_at, o.refunded_at, o.product_id, p.cast_id, p.published_at,
           case when o.currency = 'JPY' then coalesce(o.amount_minor, 0) else 0 end as gross,
           o.currency, k.id as contract_id, k.agency_id, k.royalty_bps, k.royalty_months, k.royalty_base, k.withholding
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
           case when a.currency <> 'JPY' then 'currency' when a.contract_id is null then 'no_contract'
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

/** Live events not yet frozen that belong to an open month (p_first = first open month takes late events too). */
create function public.royalty_open_events(p_env text, p_month date, p_first date)
returns table(order_id uuid, kind text, natural_month date, cast_id uuid, product_id uuid, provider text,
              contract_id uuid, agency_id uuid, gross bigint, tax bigint, fee bigint, net bigint, base bigint,
              rate_bps integer, royalty_base text, royalty_months integer, period_start timestamptz, period_end timestamptz,
              in_period boolean, royalty_e4 bigint, withholding boolean, review text)
language sql stable set search_path = public as $$
  select l.* from public.royalty_live_events(p_env) l
   where not exists (select 1 from public.royalty_entries e where e.order_id = l.order_id and e.kind = l.kind)
     and (l.natural_month = p_month or (p_month = p_first and l.natural_month < p_month))
$$;

/** Events of one statement month: frozen entries for a closed month, live events otherwise. */
create function public.royalty_events(p_env text, p_month date)
returns table(order_id uuid, kind text, natural_month date, cast_id uuid, product_id uuid, provider text,
              contract_id uuid, agency_id uuid, gross bigint, tax bigint, fee bigint, net bigint, base bigint,
              rate_bps integer, royalty_base text, royalty_months integer, period_start timestamptz, period_end timestamptz,
              in_period boolean, royalty_e4 bigint, withholding boolean, review text)
language plpgsql stable set search_path = public as $$
begin
  if p_month <> date_trunc('month', p_month)::date then
    raise exception 'invalid_input: month must be the first day' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.royalty_closings c where c.environment = p_env and c.month = p_month) then
    return query select e.order_id, e.kind, e.natural_month, e.cast_id, e.product_id, e.provider, e.contract_id, e.agency_id,
                        e.gross, e.tax, e.fee, e.net, e.base, e.rate_bps, e.royalty_base, e.royalty_months, e.period_start,
                        e.period_end, e.in_period, e.royalty_e4, e.withholding, e.review
                   from public.royalty_entries e where e.environment = p_env and e.month = p_month;
    return;
  end if;
  return query select * from public.royalty_open_events(p_env, p_month, public.royalty_first_open_month(p_env));
end; $$;

create function public.admin_close_royalty_month(p_actor uuid, p_env text, p_month date)
returns integer language plpgsql set search_path = public as $$
declare v_n integer; v_settings jsonb;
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
                                     period_end, in_period, royalty_e4, withholding, review)
  select e.order_id, e.kind, p_env, p_month, e.natural_month, e.cast_id, e.product_id, e.provider, e.contract_id, e.agency_id,
         e.gross, e.tax, e.fee, e.net, e.base, e.rate_bps, e.royalty_base, e.royalty_months, e.period_start, e.period_end,
         e.in_period, e.royalty_e4, e.withholding, e.review
    from ev e;
  get diagnostics v_n = row_count;
  perform public.audit(p_actor, 'royalty.close', to_char(p_month, 'YYYY-MM'), jsonb_build_object('environment', p_env, 'entries', v_n, 'settings', v_settings));
  return v_n;
end; $$;

revoke execute on function public.admin_upsert_contract(uuid, uuid, uuid, uuid, boolean, timestamptz, timestamptz, boolean, text, integer, integer, text, boolean) from public, anon, authenticated;
revoke execute on function public.jst_month(timestamptz) from public, anon, authenticated;
revoke execute on function public.royalty_first_open_month(text) from public, anon, authenticated;
revoke execute on function public.royalty_live_events(text) from public, anon, authenticated;
revoke execute on function public.royalty_open_events(text, date, date) from public, anon, authenticated;
revoke execute on function public.royalty_events(text, date) from public, anon, authenticated;
revoke execute on function public.admin_close_royalty_month(uuid, text, date) from public, anon, authenticated;
