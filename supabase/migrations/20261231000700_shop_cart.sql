-- Shop: cart (B41, ADR-0031 §11). Several goods in one payment with one shipping fee.
--
-- The cart (shop_carts) holds the Stripe session and payment intent; each line stays an ordinary
-- shop order (cart_id), so stock, fulfilment, addresses and refunds keep working per line. Goods only
-- (lotteries draw per order and have the minors' cap) and Stripe only.

create table public.shop_carts (
  id uuid primary key default gen_random_uuid(),
  -- set null on account deletion, like shop_orders (kept for accounting).
  user_id uuid references auth.users(id) on delete set null,
  provider text not null default 'stripe' check (provider = 'stripe'),
  environment text not null check (environment in ('sandbox','production')),
  amount_minor bigint not null check (amount_minor >= 0),
  shipping_jpy int not null check (shipping_jpy >= 0),
  -- As requested: [{"itemId", "quantity"}]; a retry with the same key must ask for the same lines.
  lines jsonb not null check (jsonb_typeof(lines) = 'array'),
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 128),
  provider_session_id text,
  external_tx_id text,
  needs_review boolean not null default false,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, idempotency_key),
  unique (provider, environment, external_tx_id),
  unique (provider, environment, provider_session_id)
);
create index shop_carts_user on public.shop_carts(user_id, created_at desc);

alter table public.shop_orders add column cart_id uuid references public.shop_carts(id);
create index shop_orders_cart on public.shop_orders(cart_id) where cart_id is not null;
-- A line of a cart is a Stripe goods order without its own key, session or payment intent.
alter table public.shop_orders add constraint shop_orders_cart_line
  check (cart_id is null or (provider = 'stripe' and idempotency_key is null and provider_session_id is null and external_tx_id is null));

-- Open checkouts (held stock) of a user: a cart counts once, whatever its number of lines.
create function public.shop_open_checkouts(p_user uuid, p_environment text)
returns int language sql stable set search_path = public as $$
  select count(distinct coalesce(o.cart_id, o.id))::int from public.shop_orders o
   where o.user_id = p_user and o.stock_state = 'reserved' and o.environment = p_environment;
$$;

-- Same as 20261231000500_shop_minor_limit.sql, counting a cart as one open checkout.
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
  if public.shop_open_checkouts(p_user, p_environment) >= 3 then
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

-- ---------------------------------------------------------------- cart checkout
-- Several goods in one Stripe Checkout. Each line is an ordinary shop order (stock, fulfilment,
-- refunds, addresses work as before) linked by cart_id; the cart holds the payment (one session, one
-- payment intent). Shipping is charged once: the highest shipping fee of the lines, carried by the
-- first line that has it, so every order still has amount = price × quantity + shipping.
create function public.create_shop_cart(
  p_user uuid, p_lines jsonb, p_idempotency_key text, p_environment text, p_hold interval)
returns table(cart_id uuid, reused boolean, cart_amount_minor bigint, cart_shipping_jpy int, reserved_until timestamptz,
              order_id uuid, item_id uuid, title text, unit_price_jpy int, quantity int, shipping_jpy int, state text)
language plpgsql set search_path = public as $$
declare
  v_cart public.shop_carts%rowtype;
  v_lines jsonb;
  v_n int;
  v_line record;
  v_item public.shop_items%rowtype;
  v_ship int := 0;
  v_ship_pos int;
  v_amount bigint := 0;
  v_until timestamptz := now() + p_hold;
begin
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 128 then
    raise exception 'invalid_input: idempotency key' using errcode = 'P0001';
  end if;
  if p_environment not in ('sandbox','production') then
    raise exception 'invalid_input: environment' using errcode = 'P0001';
  end if;
  if p_hold < interval '10 minutes' or p_hold > interval '2 hours' then
    raise exception 'invalid_input: hold' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' then
    raise exception 'invalid_input: lines' using errcode = 'P0001';
  end if;
  -- Normalised as requested (order kept): [{"itemId": uuid, "quantity": int}].
  select coalesce(jsonb_agg(jsonb_build_object('itemId', (l->>'itemId')::uuid, 'quantity', (l->>'quantity')::int) order by n), '[]'::jsonb),
         count(*), count(distinct (l->>'itemId'))
    into v_lines, v_n, v_ship_pos
    from jsonb_array_elements(p_lines) with ordinality as e(l, n);
  if v_n not between 1 and 10 or v_ship_pos <> v_n then
    raise exception 'invalid_input: 1 to 10 different items' using errcode = 'P0001';
  end if;
  if exists (select 1 from jsonb_array_elements(v_lines) l where (l->>'quantity')::int not between 1 and 50) then
    raise exception 'invalid_input: quantity' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shopcheckout:' || p_user, 0));

  select * into v_cart from public.shop_carts c where c.user_id = p_user and c.idempotency_key = p_idempotency_key;
  if found then
    if v_cart.lines <> v_lines then
      raise exception 'conflict: idempotency key reused for another cart' using errcode = 'P0001';
    end if;
    return query
      select v_cart.id, true, v_cart.amount_minor, v_cart.shipping_jpy, o.reserved_until, o.id, o.item_id, i.title,
             o.unit_price_jpy, o.quantity, o.shipping_jpy, o.state
        from public.shop_orders o join public.shop_items i on i.id = o.item_id
       where o.cart_id = v_cart.id order by o.created_at, o.id;
    return;
  end if;

  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'unknown_user: %', p_user using errcode = 'P0001';
  end if;
  -- A cart counts as one open checkout.
  if public.shop_open_checkouts(p_user, p_environment) >= 3 then
    raise exception 'too_many_open_orders: finish or wait for open checkouts' using errcode = 'P0001';
  end if;

  -- Items are locked in id order (two carts with the same items never deadlock).
  for v_line in
    select (l->>'itemId')::uuid as item, (l->>'quantity')::int as qty, n
      from jsonb_array_elements(v_lines) with ordinality as e(l, n) order by (l->>'itemId')::uuid
  loop
    select * into v_item from public.shop_items where id = v_line.item for update;
    if not found or v_item.kind <> 'goods' or not public.shop_item_on_sale(v_line.item) then
      raise exception 'not_for_sale: item %', v_line.item using errcode = 'P0001';
    end if;
    if v_line.qty > v_item.max_per_order then
      raise exception 'invalid_input: quantity' using errcode = 'P0001';
    end if;
    update public.shop_items set stock_left = stock_left - v_line.qty, updated_at = now()
     where id = v_line.item and stock_left >= v_line.qty;
    if not found then
      raise exception 'sold_out: item %', v_line.item using errcode = 'P0001';
    end if;
  end loop;

  select max(i.shipping_jpy) into v_ship
    from jsonb_array_elements(v_lines) l join public.shop_items i on i.id = (l->>'itemId')::uuid;
  select min(n) into v_ship_pos
    from jsonb_array_elements(v_lines) with ordinality as e(l, n) join public.shop_items i on i.id = (l->>'itemId')::uuid
   where i.shipping_jpy = v_ship;
  select sum(i.price_jpy::bigint * (l->>'quantity')::int) + v_ship into v_amount
    from jsonb_array_elements(v_lines) l join public.shop_items i on i.id = (l->>'itemId')::uuid;

  insert into public.shop_carts(user_id, environment, amount_minor, shipping_jpy, lines, idempotency_key)
  values (p_user, p_environment, v_amount, v_ship, v_lines, p_idempotency_key)
  returning * into v_cart;

  -- created_at is the same for all; inserting in line order and sorting by (created_at, id) is not
  -- enough, so the position is kept through clock_timestamp().
  for v_line in
    select (l->>'itemId')::uuid as item, (l->>'quantity')::int as qty, n
      from jsonb_array_elements(v_lines) with ordinality as e(l, n) order by n
  loop
    select * into v_item from public.shop_items where id = v_line.item;
    insert into public.shop_orders(user_id, item_id, provider, environment, state, quantity, unit_price_jpy, shipping_jpy,
                                   amount_minor, stock_state, reserved_until, cart_id, created_at)
    values (p_user, v_line.item, 'stripe', p_environment, 'created', v_line.qty, v_item.price_jpy,
            case when v_line.n = v_ship_pos then v_ship else 0 end,
            v_item.price_jpy::bigint * v_line.qty + case when v_line.n = v_ship_pos then v_ship else 0 end,
            'reserved', v_until, v_cart.id, clock_timestamp());
  end loop;

  return query
    select v_cart.id, false, v_cart.amount_minor, v_cart.shipping_jpy, o.reserved_until, o.id, o.item_id, i.title,
           o.unit_price_jpy, o.quantity, o.shipping_jpy, o.state
      from public.shop_orders o join public.shop_items i on i.id = o.item_id
     where o.cart_id = v_cart.id order by o.created_at, o.id;
end; $$;

-- Stripe checkout of a cart ended without payment, or is waiting: every line follows.
create function public.close_unpaid_shop_cart(p_cart uuid, p_state text)
returns text language plpgsql set search_path = public as $$
declare v_id uuid; v_out text := 'not_found'; v_s text;
begin
  for v_id in select id from public.shop_orders where cart_id = p_cart order by id loop
    v_s := public.close_unpaid_shop_order(v_id, p_state);
    if v_out = 'not_found' or v_s = p_state then v_out := v_s; end if;
  end loop;
  update public.shop_carts set updated_at = now() where id = p_cart;
  return v_out;
end; $$;

-- ---------------------------------------------------------------- verified payment
-- Internal step of apply_verified_shop_payment() (nothing else calls it): marks a checked, locked
-- order paid, takes the stock (or flags oversold), sets shipping and draws a lottery's prizes.
-- p_tx is null for the lines of a cart (the payment intent is on the cart).
create function public.shop_settle_verified_order(
  p_order uuid, p_user uuid, p_tx text, p_session text, p_paid_at timestamptz, p_currency text, p_shipping jsonb)
returns text language plpgsql set search_path = public as $$
declare v_order public.shop_orders%rowtype; v_item public.shop_items%rowtype;
begin
  select * into v_order from public.shop_orders where id = p_order;
  select * into v_item from public.shop_items where id = v_order.item_id for update;
  update public.shop_orders
     set state = 'paid', external_tx_id = coalesce(p_tx, external_tx_id),
         provider_session_id = case when p_tx is null then provider_session_id else coalesce(provider_session_id, p_session) end,
         paid_at = coalesce(p_paid_at, now()), currency = coalesce(upper(p_currency), currency),
         shipping = coalesce(p_shipping, shipping), updated_at = now()
   where id = v_order.id;

  -- Stock: a live reservation is committed; otherwise take it now, or flag the order oversold.
  if v_order.stock_state = 'reserved' then
    update public.shop_orders set stock_state = 'committed', reserved_until = null where id = v_order.id;
  else
    update public.shop_items set stock_left = stock_left - v_order.quantity, updated_at = now()
     where id = v_item.id and stock_left >= v_order.quantity;
    if not found then
      update public.shop_orders set stock_state = 'oversold', fulfilment = 'hold', needs_review = true,
             review_note = 'oversold: paid after the reservation lapsed and nothing is left; refund'
       where id = v_order.id;
      return 'oversold';
    end if;
    update public.shop_orders set stock_state = 'committed' where id = v_order.id;
  end if;

  if v_item.kind = 'goods' or v_item.lottery_mode = 'physical' then
    if coalesce(p_shipping, v_order.shipping) is null then
      update public.shop_orders set fulfilment = 'hold', needs_review = true, review_note = 'shipping address missing' where id = v_order.id;
    else
      update public.shop_orders set fulfilment = 'to_ship' where id = v_order.id;
    end if;
  end if;

  if v_item.kind = 'lottery' then
    perform public.shop_draw(v_order.id, v_item.id, p_user, v_order.quantity);
  end if;
  return 'paid';
end; $$;

-- Pays a shop order (or every line of a cart) that the SERVER has verified with the provider. Never
-- call this from a client claim. Same rules as before (ADR-0031): idempotent; never pays a refunded /
-- revoked order again; never moves an order to another user; Stripe amounts must match. A cart is
-- paid as a whole by one payment intent (p_cart_id from the session metadata).
drop function public.apply_verified_shop_payment(text, text, uuid, text, bigint, text, timestamptz, uuid, text, text, jsonb);
create function public.apply_verified_shop_payment(
  p_provider text,          -- apple | google | stripe
  p_environment text,       -- sandbox | production
  p_user uuid,
  p_external_tx_id text,
  p_amount_minor bigint,
  p_currency text,
  p_paid_at timestamptz,
  p_order_id uuid default null,         -- Stripe: our order id from the session metadata
  p_session_id text default null,
  p_sku_external_id text default null,  -- store: the consumable bought
  p_shipping jsonb default null,        -- Stripe: address collected by Checkout
  p_cart_id uuid default null)          -- Stripe: our cart id from the session metadata
returns table(order_id uuid, outcome text)
language plpgsql set search_path = public as $$
declare
  v_order public.shop_orders%rowtype;
  v_item public.shop_items%rowtype;
  v_sku public.shop_skus%rowtype;
  v_cart public.shop_carts%rowtype;
  v_found boolean := false;
  v_amount_ok boolean;
  v_id uuid;
begin
  if p_external_tx_id is null or p_user is null then
    raise exception 'invalid_input: tx id and user required' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shoptx:' || p_provider || ':' || p_environment || ':' || p_external_tx_id, 0));
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception 'unknown_user: %', p_user using errcode = 'P0001';
  end if;

  -- ------------------------------------------------ a cart
  if p_cart_id is not null then
    if p_provider <> 'stripe' or p_order_id is not null then
      raise exception 'invalid_input: a cart is paid by Stripe alone' using errcode = 'P0001';
    end if;
    if exists (select 1 from public.shop_orders o where o.provider = p_provider and o.environment = p_environment
                and o.external_tx_id = p_external_tx_id) then
      raise exception 'order_mismatch: transaction already pays an order' using errcode = 'P0001';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('shopcart:' || p_cart_id, 0));
    select * into v_cart from public.shop_carts where id = p_cart_id for update;
    if not found then
      raise exception 'unknown_order: cart %', p_cart_id using errcode = 'P0001';
    end if;
    if v_cart.provider <> p_provider or v_cart.environment <> p_environment then
      raise exception 'order_mismatch: provider/environment' using errcode = 'P0001';
    end if;
    if v_cart.user_id is distinct from p_user then
      update public.shop_carts set needs_review = true, review_note = 'ownership conflict', updated_at = now() where id = v_cart.id;
      update public.shop_orders set needs_review = true, review_note = 'ownership conflict', updated_at = now() where cart_id = v_cart.id;
      return query select o.id, 'ownership_conflict'::text from public.shop_orders o where o.cart_id = v_cart.id order by o.created_at, o.id;
      return;
    end if;
    if v_cart.external_tx_id is not null and v_cart.external_tx_id <> p_external_tx_id then
      raise exception 'order_mismatch: already paid by another transaction' using errcode = 'P0001';
    end if;
    v_amount_ok := p_amount_minor is not null and p_amount_minor = v_cart.amount_minor;
    update public.shop_carts set external_tx_id = p_external_tx_id, provider_session_id = coalesce(provider_session_id, p_session_id),
           needs_review = needs_review or not v_amount_ok,
           review_note = case when v_amount_ok then review_note else 'amount mismatch' end, updated_at = now()
     where id = v_cart.id;
    for v_id in select o.id from public.shop_orders o where o.cart_id = v_cart.id order by o.created_at, o.id loop
      perform pg_advisory_xact_lock(hashtextextended('shoporder:' || v_id, 0));
      select * into v_order from public.shop_orders where id = v_id for update;
      order_id := v_id;
      if v_order.state in ('refunded','revoked') then
        outcome := 'ignored_terminal';            -- never resurrect
      elsif v_order.state in ('paid','partially_refunded') then
        outcome := 'already_paid';
      elsif not v_amount_ok then
        update public.shop_orders set needs_review = true, review_note = 'amount mismatch', updated_at = now() where id = v_id;
        outcome := 'amount_mismatch';
      else
        outcome := public.shop_settle_verified_order(v_id, p_user, null, p_session_id, p_paid_at, p_currency, p_shipping);
      end if;
      return next;
    end loop;
    return;
  end if;

  -- ------------------------------------------------ one order
  select * into v_order from public.shop_orders o
   where o.provider = p_provider and o.environment = p_environment and o.external_tx_id = p_external_tx_id;
  v_found := found;

  if not v_found and p_provider = 'stripe' then
    if p_order_id is null then
      raise exception 'invalid_input: stripe payment without order' using errcode = 'P0001';
    end if;
    select * into v_order from public.shop_orders o where o.id = p_order_id;
    v_found := found;
    if not v_found then
      raise exception 'unknown_order: %', p_order_id using errcode = 'P0001';
    end if;
  elsif not v_found then
    -- Store purchase: the consumable names the lottery and the number of draws.
    select * into v_sku from public.shop_skus s where s.provider = p_provider and s.external_id = p_sku_external_id;
    if not found then
      raise exception 'unknown_sku: % %', p_provider, p_sku_external_id using errcode = 'P0001';
    end if;
    if v_sku.environment not in ('any', p_environment) then
      raise exception 'environment_mismatch: sku % is %', p_sku_external_id, v_sku.environment using errcode = 'P0001';
    end if;
    -- One store purchase at a time per user and consumable picks its reservation.
    perform pg_advisory_xact_lock(hashtextextended('shopsku:' || p_user || ':' || p_sku_external_id, 0));
    -- The user's oldest open reservation for this consumable (reserved before buying in the app).
    select * into v_order from public.shop_orders o
     where o.user_id = p_user and o.item_id = v_sku.item_id and o.provider = p_provider and o.environment = p_environment
       and o.external_tx_id is null and o.sku_external_id = p_sku_external_id and o.state in ('created','pending','canceled')
     order by (o.stock_state = 'reserved') desc, o.created_at
     limit 1;
    v_found := found;
    if not v_found then
      -- Bought without a reservation (e.g. a store retry after the hold lapsed): stock is taken below.
      select * into v_item from public.shop_items where id = v_sku.item_id;
      insert into public.shop_orders(user_id, item_id, provider, environment, state, quantity, unit_price_jpy, shipping_jpy,
                                     amount_minor, sku_external_id, stock_state)
      values (p_user, v_sku.item_id, p_provider, p_environment, 'pending', v_sku.draws, v_item.price_jpy, 0,
              v_item.price_jpy::bigint * v_sku.draws, p_sku_external_id, 'none')
      returning * into v_order;
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('shoporder:' || v_order.id, 0));
  select * into v_order from public.shop_orders where id = v_order.id for update;

  if v_order.cart_id is not null then
    -- A line of a cart is paid with its cart, never on its own.
    raise exception 'order_mismatch: order belongs to a cart' using errcode = 'P0001';
  end if;
  if v_order.provider <> p_provider or v_order.environment <> p_environment then
    raise exception 'order_mismatch: provider/environment' using errcode = 'P0001';
  end if;
  if v_order.user_id is distinct from p_user then
    update public.shop_orders set needs_review = true, review_note = 'ownership conflict', updated_at = now() where id = v_order.id;
    return query select v_order.id, 'ownership_conflict'::text;
    return;
  end if;
  if v_order.external_tx_id is not null and v_order.external_tx_id <> p_external_tx_id then
    raise exception 'order_mismatch: already paid by another transaction' using errcode = 'P0001';
  end if;
  if v_order.state in ('refunded','revoked') then
    return query select v_order.id, 'ignored_terminal'::text;   -- never resurrect
    return;
  end if;
  if v_order.state in ('paid','partially_refunded') then
    return query select v_order.id, 'already_paid'::text;
    return;
  end if;
  if p_provider = 'stripe' and (p_amount_minor is null or p_amount_minor <> v_order.amount_minor) then
    update public.shop_orders set needs_review = true, review_note = 'amount mismatch', external_tx_id = p_external_tx_id,
           provider_session_id = coalesce(provider_session_id, p_session_id), updated_at = now()
     where id = v_order.id;
    return query select v_order.id, 'amount_mismatch'::text;
    return;
  end if;

  return query select v_order.id, public.shop_settle_verified_order(v_order.id, p_user, p_external_tx_id, p_session_id, p_paid_at, p_currency, p_shipping);
end; $$;

-- ---------------------------------------------------------------- refunds
-- Internal step of apply_shop_refund(): one order (lock taken here).
create function public.shop_refund_order(p_order uuid, p_kind text, p_reason text)
returns text language plpgsql set search_path = public as $$
declare v_order public.shop_orders%rowtype; v_item public.shop_items%rowtype; v_state text;
begin
  perform pg_advisory_xact_lock(hashtextextended('shoporder:' || p_order, 0));
  select * into v_order from public.shop_orders where id = p_order for update;
  if v_order.state in ('refunded','revoked') then
    return 'already_terminal';
  end if;
  if p_kind = 'partial' then
    update public.shop_orders set state = 'partially_refunded', needs_review = true, review_note = coalesce(p_reason, 'partial refund'), updated_at = now()
     where id = v_order.id;
    return 'partial_flagged';
  end if;
  v_state := case p_kind when 'full' then 'refunded' else 'revoked' end;
  select * into v_item from public.shop_items where id = v_order.item_id for update;
  update public.lottery_draws set revoked_at = now() where lottery_draws.order_id = v_order.id and revoked_at is null;
  if v_order.fulfilment = 'shipped' then
    update public.shop_orders set needs_review = true, review_note = coalesce(p_reason, v_state) || ' after shipping' where id = v_order.id;
  elsif v_order.fulfilment in ('to_ship','hold') then
    update public.shop_orders set fulfilment = 'canceled' where id = v_order.id;
  end if;
  if v_item.kind = 'goods' and v_order.stock_state = 'committed' and v_order.fulfilment <> 'shipped' then
    update public.shop_items set stock_left = least(stock_total, stock_left + v_order.quantity), updated_at = now() where id = v_item.id;
    update public.shop_orders set stock_state = 'returned' where id = v_order.id;
  elsif v_order.stock_state = 'reserved' then
    perform public.shop_release_reservation(v_order.id);
  end if;
  update public.shop_orders set state = v_state, refunded_at = now(), updated_at = now() where id = v_order.id;
  return v_state;
end; $$;

-- full / revoke: the order is closed for good (for a cart: every line); partial: flagged only (for a
-- cart every line is flagged: the refund does not say which line it was for).
create or replace function public.apply_shop_refund(
  p_provider text, p_environment text, p_external_tx_id text, p_kind text, p_reason text)
returns table(order_id uuid, outcome text)
language plpgsql set search_path = public as $$
declare v_id uuid; v_cart uuid;
begin
  if p_kind not in ('full','partial','revoke') then
    raise exception 'invalid_input: refund kind %', p_kind using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('shoptx:' || p_provider || ':' || p_environment || ':' || p_external_tx_id, 0));
  select o.id into v_id from public.shop_orders o
   where o.provider = p_provider and o.environment = p_environment and o.external_tx_id = p_external_tx_id;
  if found then
    return query select v_id, public.shop_refund_order(v_id, p_kind, p_reason);
    return;
  end if;
  select c.id into v_cart from public.shop_carts c
   where c.provider = p_provider and c.environment = p_environment and c.external_tx_id = p_external_tx_id;
  if not found then
    return query select null::uuid, 'order_not_found'::text;   -- caller retries (out of order)
    return;
  end if;
  update public.shop_carts set needs_review = needs_review or p_kind = 'partial',
         review_note = case when p_kind = 'partial' then coalesce(p_reason, 'partial refund') else review_note end, updated_at = now()
   where id = v_cart;
  for v_id in select o.id from public.shop_orders o where o.cart_id = v_cart order by o.created_at, o.id loop
    order_id := v_id;
    outcome := public.shop_refund_order(v_id, p_kind, p_reason);
    return next;
  end loop;
end; $$;

-- ---------------------------------------------------------------- shipping a cart
-- One parcel: every line of the cart that is waiting is marked shipped with the same tracking.
create function public.admin_mark_cart_shipped(p_actor uuid, p_cart uuid, p_note text, p_carrier text default null, p_tracking text default null)
returns int language plpgsql set search_path = public as $$
declare v_id uuid; v_n int := 0;
begin
  perform public.assert_staff(p_actor, array['support','finance']);
  if not exists (select 1 from public.shop_carts where id = p_cart) then
    raise exception 'not_found: cart' using errcode = 'P0001';
  end if;
  for v_id in select o.id from public.shop_orders o
               where o.cart_id = p_cart and o.fulfilment = 'to_ship' and o.state in ('paid','partially_refunded')
               order by o.created_at, o.id loop
    perform public.admin_mark_shipped(p_actor, v_id, p_note, p_carrier, p_tracking);
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then
    raise exception 'conflict: nothing in this cart is waiting for shipment' using errcode = 'P0001';
  end if;
  return v_n;
end; $$;

alter table public.shop_carts enable row level security;
alter table public.shop_carts force row level security;
revoke all on public.shop_carts from public, anon, authenticated;
revoke execute on function public.shop_open_checkouts(uuid, text) from public, anon, authenticated;
revoke execute on function public.create_shop_order(uuid, uuid, int, text, text, text, interval, text) from public, anon, authenticated;
revoke execute on function public.create_shop_cart(uuid, jsonb, text, text, interval) from public, anon, authenticated;
revoke execute on function public.close_unpaid_shop_cart(uuid, text) from public, anon, authenticated;
revoke execute on function public.shop_settle_verified_order(uuid, uuid, text, text, timestamptz, text, jsonb) from public, anon, authenticated;
revoke execute on function public.apply_verified_shop_payment(text, text, uuid, text, bigint, text, timestamptz, uuid, text, text, jsonb, uuid) from public, anon, authenticated;
revoke execute on function public.shop_refund_order(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.apply_shop_refund(text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.admin_mark_cart_shipped(uuid, uuid, text, text, text) from public, anon, authenticated;
