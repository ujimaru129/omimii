-- Release audit fixes (docs/phase1/release-audit-2026-12.md). Behaviour is unchanged except where noted.
-- Every function here keeps its signature and the default privileges (service_role only), and the
-- revokes at the end repeat that for clarity.

-- ---------------------------------------------------------------- D1: webhook payloads without personal data
-- The API now stores Stripe events redacted (redactStripeEvent: ids, status, amounts, metadata only).
-- Events stored before this keep the customer's name / e-mail / address / phone in the payload: remove them.
update public.billing_events
   set payload = payload #- '{data,object,customer_details}' #- '{data,object,collected_information}'
                         #- '{data,object,shipping_details}' #- '{data,object,shipping}' #- '{data,object,billing_details}'
                         #- '{data,object,customer_email}' #- '{data,object,receipt_email}' #- '{data,object,customer}'
                         #- '{data,object,charges}' #- '{data,object,latest_charge}' #- '{data,object,payment_method_details}'
                         #- '{data,object,evidence}' #- '{data,previous_attributes}'
 where provider = 'stripe' and jsonb_typeof(payload) = 'object';

-- ---------------------------------------------------------------- D4: a second payment of one content order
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
    if v_order.state in ('paid','partially_refunded') and v_order.provider = 'stripe'
       and v_order.external_tx_id is not null and v_order.external_tx_id <> p_external_tx_id then
      -- The same order paid a second time (two checkout tabs, a retried checkout): never swallow it.
      -- The order stays as it is; support refunds the second payment (its payment intent is in the
      -- note and in the webhook inbox).
      update public.orders set needs_review = true,
             review_note = left('duplicate payment: refund ' || p_external_tx_id, 500), updated_at = now()
       where id = v_order.id;
      return query select v_order.id, 'duplicate_payment'::text;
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

-- ---------------------------------------------------------------- D2: lock order for carts
-- Everything that touches several lines of a cart takes the cart lock, then the items in id order, so two
-- carts (or a cart and its refund / expiry) never wait on each other in opposite orders.
create function public.shop_lock_cart(p_cart uuid)
returns void language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('shopcart:' || p_cart, 0));
  perform 1 from public.shop_items i
   where i.id in (select o.item_id from public.shop_orders o where o.cart_id = p_cart)
   order by i.id for update;
end; $$;

create or replace function public.apply_verified_shop_payment(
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
    perform public.shop_lock_cart(p_cart_id);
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
  perform public.shop_lock_cart(v_cart);
  update public.shop_carts set needs_review = needs_review or p_kind = 'partial',
         review_note = case when p_kind = 'partial' then coalesce(p_reason, 'partial refund') else review_note end, updated_at = now()
   where id = v_cart;
  for v_id in select o.id from public.shop_orders o where o.cart_id = v_cart order by o.created_at, o.id loop
    order_id := v_id;
    outcome := public.shop_refund_order(v_id, p_kind, p_reason);
    return next;
  end loop;
end; $$;

create or replace function public.close_unpaid_shop_cart(p_cart uuid, p_state text)
returns text language plpgsql set search_path = public as $$
declare v_id uuid; v_out text := 'not_found'; v_s text;
begin
  perform public.shop_lock_cart(p_cart);
  for v_id in select id from public.shop_orders where cart_id = p_cart order by id loop
    v_s := public.close_unpaid_shop_order(v_id, p_state);
    if v_out = 'not_found' or v_s = p_state then v_out := v_s; end if;
  end loop;
  update public.shop_carts set updated_at = now() where id = p_cart;
  return v_out;
end; $$;

create or replace function public.release_expired_shop_reservations(p_limit int default 200)
returns int language plpgsql set search_path = public as $$
declare v_id uuid; v_n int := 0;
begin
  for v_id in
    select o.id from public.shop_orders o
     where o.stock_state = 'reserved' and o.reserved_until < now() and o.state in ('created','pending')
     order by o.reserved_until limit p_limit
     for update skip locked
  loop
    -- A payment holding this order's lock wins; the next run looks again (never wait here: the
    -- payment takes the lock before the row, this loop the row before the lock).
    continue when not pg_try_advisory_xact_lock(hashtextextended('shoporder:' || v_id, 0));
    -- Nor wait for the item: a payment holding it may be waiting for an order row this loop holds.
    continue when not exists (select 1 from public.shop_items i
                               where i.id = (select o.item_id from public.shop_orders o where o.id = v_id)
                               for update skip locked);
    -- Re-check under the lock: the payment may have just committed the stock.
    if exists (select 1 from public.shop_orders where id = v_id and stock_state = 'reserved' and state in ('created','pending')) then
      perform public.shop_release_reservation(v_id);
      update public.shop_orders set state = case when provider = 'stripe' then state else 'canceled' end, updated_at = now()
       where id = v_id;
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end; $$;

-- ---------------------------------------------------------------- D5: partial refund of an unpaid order
create or replace function public.shop_refund_order(p_order uuid, p_kind text, p_reason text)
returns text language plpgsql set search_path = public as $$
declare v_order public.shop_orders%rowtype; v_item public.shop_items%rowtype; v_state text;
begin
  perform pg_advisory_xact_lock(hashtextextended('shoporder:' || p_order, 0));
  select * into v_order from public.shop_orders where id = p_order for update;
  if v_order.state in ('refunded','revoked') then
    return 'already_terminal';
  end if;
  if p_kind = 'partial' and v_order.state not in ('paid','partially_refunded') then
    -- Money taken but the order never paid (amount mismatch): flag only. Its reservation still lapses
    -- as usual, and it never becomes 'partially_refunded' (which counts as paid everywhere).
    update public.shop_orders set needs_review = true, review_note = coalesce(p_reason, 'partial refund') || ' (order not paid)', updated_at = now()
     where id = v_order.id;
    return 'partial_flagged';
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

-- ---------------------------------------------------------------- P2: one line per item, whatever the letter case
create or replace function public.create_shop_cart(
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
         count(*), count(distinct (l->>'itemId')::uuid)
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

-- ---------------------------------------------------------------- W3: a job that keeps dying is failed
-- A job whose worker died (lease expired) 3 times is finished as failed instead of being claimed again
-- forever (e.g. an input that crashes ffmpeg). finish_media_job runs each kind's failure handling.
create or replace function public.claim_media_job(p_lease interval default interval '30 minutes')
returns setof public.media_jobs language plpgsql set search_path = public as $$
declare v_dead record;
begin
  for v_dead in select j.id, j.attempts from public.media_jobs j
                 where j.state = 'processing' and j.locked_at < now() - p_lease and j.attempts >= 3
                 order by j.created_at limit 20 for update skip locked loop
    perform public.finish_media_job(v_dead.id, v_dead.attempts, false,
                                    format('gave up: the worker stopped %s times (lease expired)', v_dead.attempts), null);
  end loop;
  return query
  update public.media_jobs j set state = 'processing', attempts = j.attempts + 1, locked_at = now(), updated_at = now()
   where j.id = (select id from public.media_jobs
                  where (state = 'queued') or (state = 'processing' and locked_at < now() - p_lease)
                  order by created_at limit 1 for update skip locked)
  returning j.*;
end; $$;

-- ---------------------------------------------------------------- S1: one license issue at a time per user
-- The device limit is "count, then insert": two requests at once could both pass it. Each issue_* now
-- takes a per-user lock first (the original body is kept under *_unlocked).

alter function public.issue_device_license(uuid, uuid, text, integer, text, interval) rename to issue_device_license_unlocked;

create function public.issue_device_license(p_user uuid, p_track uuid, p_device text, p_asset_version integer, p_environment text, p_ttl interval)
returns TABLE(license_id uuid, asset_id uuid, asset_version integer, expires_at timestamp with time zone, issued_at timestamp with time zone) language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('licenses:' || p_user, 0));
  return query select * from public.issue_device_license_unlocked(p_user, p_track, p_device, p_asset_version, p_environment, p_ttl);
end; $$;
revoke execute on function public.issue_device_license(uuid, uuid, text, integer, text, interval) from public, anon, authenticated;
revoke execute on function public.issue_device_license_unlocked(uuid, uuid, text, integer, text, interval) from public, anon, authenticated;

alter function public.issue_photobook_license(uuid, uuid, text, text, interval) rename to issue_photobook_license_unlocked;

create function public.issue_photobook_license(p_user uuid, p_product uuid, p_device text, p_environment text, p_ttl interval)
returns TABLE(license_id uuid, expires_at timestamp with time zone, issued_at timestamp with time zone) language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('licenses:' || p_user, 0));
  return query select * from public.issue_photobook_license_unlocked(p_user, p_product, p_device, p_environment, p_ttl);
end; $$;
revoke execute on function public.issue_photobook_license(uuid, uuid, text, text, interval) from public, anon, authenticated;
revoke execute on function public.issue_photobook_license_unlocked(uuid, uuid, text, text, interval) from public, anon, authenticated;

alter function public.issue_bonus_license(uuid, uuid, text, text, interval) rename to issue_bonus_license_unlocked;

create function public.issue_bonus_license(p_user uuid, p_product uuid, p_device text, p_environment text, p_ttl interval)
returns TABLE(license_id uuid, expires_at timestamp with time zone, issued_at timestamp with time zone) language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('licenses:' || p_user, 0));
  return query select * from public.issue_bonus_license_unlocked(p_user, p_product, p_device, p_environment, p_ttl);
end; $$;
revoke execute on function public.issue_bonus_license(uuid, uuid, text, text, interval) from public, anon, authenticated;
revoke execute on function public.issue_bonus_license_unlocked(uuid, uuid, text, text, interval) from public, anon, authenticated;

alter function public.issue_prize_license(uuid, uuid, text, text, interval) rename to issue_prize_license_unlocked;

create function public.issue_prize_license(p_user uuid, p_item uuid, p_device text, p_environment text, p_ttl interval)
returns TABLE(license_id uuid, expires_at timestamp with time zone, issued_at timestamp with time zone) language plpgsql set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('licenses:' || p_user, 0));
  return query select * from public.issue_prize_license_unlocked(p_user, p_item, p_device, p_environment, p_ttl);
end; $$;
revoke execute on function public.issue_prize_license(uuid, uuid, text, text, interval) from public, anon, authenticated;
revoke execute on function public.issue_prize_license_unlocked(uuid, uuid, text, text, interval) from public, anon, authenticated;

-- ---------------------------------------------------------------- S3: one deletion request per account
-- If deleting the sign-in account failed after step 1, the retry reuses the open request (the steps are
-- idempotent) instead of leaving a second 'requested' row behind.
alter function public.begin_account_deletion(uuid) rename to begin_account_deletion_steps;
create function public.begin_account_deletion(p_user uuid)
returns uuid language plpgsql set search_path = public as $$
declare v_prev uuid; v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('account_deletion:' || p_user, 0));
  select d.id into v_prev from public.account_deletions d
   where d.user_id = p_user and d.state in ('requested','failed') order by d.requested_at desc limit 1;
  v_id := public.begin_account_deletion_steps(p_user);
  if v_prev is null then return v_id; end if;
  delete from public.account_deletions where id = v_id;
  update public.account_deletions set state = 'requested' where id = v_prev;
  return v_prev;
end; $$;
revoke execute on function public.begin_account_deletion(uuid) from public, anon, authenticated;
revoke execute on function public.begin_account_deletion_steps(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- D8: staff references
-- "Who did it" columns no longer block deleting a former staff member's account: the reference is
-- cleared (the audit log keeps the action).
do $$
declare r record;
begin
  for r in
    select c.conname, c.conrelid::regclass as tbl, a.attname as col
      from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.confrelid = 'auth.users'::regclass and c.contype = 'f' and c.confdeltype = 'a'
       and c.connamespace = 'public'::regnamespace
       and (c.conrelid::regclass::text, a.attname) in (
         ('orders','recheck_requested_by'), ('orders','reviewed_by'), ('settlement_settings','updated_by'),
         ('royalty_closings','closed_by'), ('payout_reports','imported_by'), ('payout_lines','ack_by'),
         ('royalty_adjustments','created_by'))
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
    execute format('alter table %s alter column %I drop not null', r.tbl, r.col);
    execute format('alter table %s add constraint %I foreign key (%I) references auth.users(id) on delete set null',
                   r.tbl, r.conname, r.col);
  end loop;
end $$;

-- ---------------------------------------------------------------- privileges (service role only)
revoke execute on function public.apply_verified_purchase(text, text, uuid, text, text, bigint, text, timestamptz, uuid, text) from public, anon, authenticated;
revoke execute on function public.shop_lock_cart(uuid) from public, anon, authenticated;
revoke execute on function public.apply_verified_shop_payment(text, text, uuid, text, bigint, text, timestamptz, uuid, text, text, jsonb, uuid) from public, anon, authenticated;
revoke execute on function public.apply_shop_refund(text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.close_unpaid_shop_cart(uuid, text) from public, anon, authenticated;
revoke execute on function public.release_expired_shop_reservations(int) from public, anon, authenticated;
revoke execute on function public.shop_refund_order(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.create_shop_cart(uuid, jsonb, text, text, interval) from public, anon, authenticated;
revoke execute on function public.claim_media_job(interval) from public, anon, authenticated;
