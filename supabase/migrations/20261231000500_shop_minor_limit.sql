-- Monthly spending cap on lotteries for minors (ADR-0031 §10, open-questions B37).
--
-- Before the first lottery purchase the buyer declares their birth year and month (self-declared;
-- not verified). Under 18 (the age of majority in Japan) a monthly cap applies to lottery orders:
-- paid ones of the month (Japan time) plus open reservations. The caps are in shop_minor_limits
-- (defaults: under 16 → 5,000 yen, 16–17 → 10,000 yen; the operator confirms them). The month of
-- birth is the only age data kept; it is deleted with the profile (begin_account_deletion).
-- The declared month cannot be changed by the buyer (support can clear it, audited).
-- A store purchase made without a reservation is paid already and is never refused here: the
-- stores' own parental controls apply (Ask to Buy / Family Link).

alter table public.profiles add column birth_month date
  check (birth_month is null or (extract(day from birth_month) = 1 and birth_month >= date '1900-01-01'));
alter table public.profiles add column birth_month_declared_at timestamptz;

create table public.shop_minor_limits (
  max_age int primary key check (max_age between 0 and 17),
  monthly_jpy int not null check (monthly_jpy between 0 and 1000000)
);
insert into public.shop_minor_limits(max_age, monthly_jpy) values (15, 5000), (17, 10000);
alter table public.shop_minor_limits enable row level security;
alter table public.shop_minor_limits force row level security;
revoke all on public.shop_minor_limits from public, anon, authenticated;

-- Completed years at p_at, counted conservatively: someone born in a month is taken to have their
-- birthday at the end of it (the age rises from the following month).
create function public.buyer_age(p_birth date, p_at timestamptz default now())
returns int language sql stable set search_path = public as $$
  select greatest(0, ((extract(year from p_at at time zone 'Asia/Tokyo')::int * 12 + extract(month from p_at at time zone 'Asia/Tokyo')::int)
                    - (extract(year from p_birth)::int * 12 + extract(month from p_birth)::int) - 1) / 12);
$$;

-- What the buyer may still spend on lotteries this month (Japan time). limit_jpy null: no cap.
create function public.shop_minor_status(p_user uuid, p_environment text)
returns table(birth_month date, age int, limit_jpy int, spent_jpy bigint)
language plpgsql stable set search_path = public as $$
declare v_birth date; v_age int; v_limit int; v_month timestamptz;
begin
  select p.birth_month into v_birth from public.profiles p where p.id = p_user;
  v_month := date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo';
  if v_birth is not null then
    v_age := public.buyer_age(v_birth);
    select l.monthly_jpy into v_limit from public.shop_minor_limits l where l.max_age >= v_age order by l.max_age limit 1;
  end if;
  return query select v_birth, v_age, v_limit,
    coalesce((select sum(o.amount_minor) from public.shop_orders o join public.shop_items i on i.id = o.item_id
               where o.user_id = p_user and o.environment = p_environment and i.kind = 'lottery'
                 and ((o.state in ('paid','partially_refunded') and o.paid_at >= v_month)
                      or (o.state in ('created','pending') and o.stock_state = 'reserved' and o.reserved_until > now()))), 0)::bigint;
end; $$;

create function public.shop_check_minor_limit(p_user uuid, p_environment text, p_amount bigint)
returns void language plpgsql set search_path = public as $$
declare v record;
begin
  select * into v from public.shop_minor_status(p_user, p_environment);
  if v.birth_month is null then
    raise exception 'age_required: declare the birth month before buying a lottery' using errcode = 'P0001';
  end if;
  if v.limit_jpy is not null and v.spent_jpy + p_amount > v.limit_jpy then
    raise exception 'minor_limit: monthly lottery limit for minors reached' using errcode = 'P0001';
  end if;
end; $$;

-- The buyer declares once. Not in the future, not over 120 years ago.
create function public.declare_birth_month(p_user uuid, p_birth date)
returns void language plpgsql set search_path = public as $$
declare v_current date;
begin
  if p_birth is null or extract(day from p_birth) <> 1
     or p_birth > (date_trunc('month', now() at time zone 'Asia/Tokyo'))::date
     or p_birth < (date_trunc('month', now() at time zone 'Asia/Tokyo') - interval '120 years')::date then
    raise exception 'invalid_input: birth month' using errcode = 'P0001';
  end if;
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'unknown_user: %', p_user using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shopcheckout:' || p_user, 0));
  select birth_month into v_current from public.profiles where id = p_user;
  if v_current is not null then
    if v_current = p_birth then return; end if;
    raise exception 'age_locked: the birth month is already declared; contact support to correct it' using errcode = 'P0001';
  end if;
  insert into public.profiles(id, birth_month, birth_month_declared_at) values (p_user, p_birth, now())
  on conflict (id) do update set birth_month = excluded.birth_month, birth_month_declared_at = excluded.birth_month_declared_at;
end; $$;

-- Support clears a wrong declaration (the buyer declares again). Audited; the month is not logged.
create function public.admin_clear_birth_month(p_actor uuid, p_user uuid, p_reason text)
returns void language plpgsql set search_path = public as $$
begin
  perform public.assert_staff(p_actor, array['support']);
  if p_reason is null or char_length(btrim(p_reason)) < 4 then
    raise exception 'invalid_input: reason' using errcode = 'P0001';
  end if;
  update public.profiles set birth_month = null, birth_month_declared_at = null where id = p_user and birth_month is not null;
  if not found then raise exception 'not_found: no declared birth month' using errcode = 'P0001'; end if;
  perform public.audit(p_actor, 'shop.birth_month_cleared', p_user::text, jsonb_build_object('reason', btrim(p_reason)));
end; $$;

create or replace function public.create_shop_order(
  p_user uuid, p_item uuid, p_quantity int, p_idempotency_key text, p_environment text,
  p_provider text, p_hold interval, p_sku_external_id text default null)
returns table(order_id uuid, reused boolean, amount_minor bigint, unit_price_jpy int, shipping_jpy int,
              quantity int, title text, kind text, lottery_mode text, reserved_until timestamptz, state text)
language plpgsql set search_path = public as $$
declare
  v_item public.shop_items%rowtype;
  v_order public.shop_orders%rowtype;
  v_qty int := p_quantity;
  v_sku public.shop_skus%rowtype;
begin
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 128 then
    raise exception 'invalid_input: idempotency key' using errcode = 'P0001';
  end if;
  if p_provider not in ('stripe','apple','google') or p_environment not in ('sandbox','production') then
    raise exception 'invalid_input: provider/environment' using errcode = 'P0001';
  end if;
  if p_hold < interval '10 minutes' or p_hold > interval '2 hours' then
    raise exception 'invalid_input: hold' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shopcheckout:' || p_user, 0));

  select * into v_order from public.shop_orders o where o.user_id = p_user and o.idempotency_key = p_idempotency_key;
  if found then
    if v_order.item_id <> p_item or v_order.provider <> p_provider then
      raise exception 'conflict: idempotency key reused for another item' using errcode = 'P0001';
    end if;
    select * into v_item from public.shop_items where id = v_order.item_id;
    return query select v_order.id, true, v_order.amount_minor, v_order.unit_price_jpy, v_order.shipping_jpy,
                        v_order.quantity, v_item.title, v_item.kind, v_item.lottery_mode, v_order.reserved_until, v_order.state;
    return;
  end if;

  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'unknown_user: %', p_user using errcode = 'P0001';
  end if;
  select * into v_item from public.shop_items where id = p_item for update;
  if not found or not public.shop_item_on_sale(p_item) then
    raise exception 'not_for_sale: item %', p_item using errcode = 'P0001';
  end if;

  if p_provider = 'stripe' then
    if p_sku_external_id is not null then
      raise exception 'invalid_input: sku is for store purchases' using errcode = 'P0001';
    end if;
  else
    -- In the app only digital prizes are sold, and only through the store (Apple 3.1.1).
    if v_item.lottery_mode is distinct from 'digital' then
      raise exception 'not_for_sale: store purchases are for digital lotteries only' using errcode = 'P0001';
    end if;
    select * into v_sku from public.shop_skus s
     where s.provider = p_provider and s.external_id = p_sku_external_id and s.item_id = p_item
       and s.active and s.environment in ('any', p_environment);
    if not found then
      raise exception 'not_for_sale: no store product' using errcode = 'P0001';
    end if;
    v_qty := v_sku.draws;
  end if;
  if v_qty is null or v_qty < 1 or v_qty > v_item.max_per_order then
    raise exception 'invalid_input: quantity' using errcode = 'P0001';
  end if;

  -- Lotteries: the buyer's birth month is declared first; under-18s have a monthly cap (B37). The
  -- per-user lock above makes concurrent checkouts see each other.
  if v_item.kind = 'lottery' then
    perform public.shop_check_minor_limit(p_user, p_environment, v_item.price_jpy::bigint * v_qty + v_item.shipping_jpy);
  end if;

  -- Holding stock is limited per account, so nobody can lock a sale up by opening checkouts.
  if (select count(*) from public.shop_orders o
       where o.user_id = p_user and o.stock_state = 'reserved' and o.environment = p_environment) >= 3 then
    raise exception 'too_many_open_orders: finish or wait for open checkouts' using errcode = 'P0001';
  end if;

  update public.shop_items set stock_left = stock_left - v_qty, updated_at = now()
   where id = p_item and stock_left >= v_qty;
  if not found then
    raise exception 'sold_out: item %', p_item using errcode = 'P0001';
  end if;

  insert into public.shop_orders(user_id, item_id, provider, environment, state, quantity, unit_price_jpy, shipping_jpy,
                                 amount_minor, sku_external_id, idempotency_key, stock_state, reserved_until)
  values (p_user, p_item, p_provider, p_environment, case when p_provider = 'stripe' then 'created' else 'pending' end,
          v_qty, v_item.price_jpy, v_item.shipping_jpy, v_item.price_jpy::bigint * v_qty + v_item.shipping_jpy,
          p_sku_external_id, p_idempotency_key, 'reserved', now() + p_hold)
  returning * into v_order;

  return query select v_order.id, false, v_order.amount_minor, v_order.unit_price_jpy, v_order.shipping_jpy,
                      v_order.quantity, v_item.title, v_item.kind, v_item.lottery_mode, v_order.reserved_until, v_order.state;
end; $$;

revoke execute on function public.buyer_age(date, timestamptz) from public, anon, authenticated;
revoke execute on function public.shop_minor_status(uuid, text) from public, anon, authenticated;
revoke execute on function public.shop_check_minor_limit(uuid, text, bigint) from public, anon, authenticated;
revoke execute on function public.declare_birth_month(uuid, date) from public, anon, authenticated;
revoke execute on function public.admin_clear_birth_month(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.create_shop_order(uuid, uuid, int, text, text, text, interval, text) from public, anon, authenticated;
