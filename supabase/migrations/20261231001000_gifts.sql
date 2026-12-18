-- Gifts of digital products (ADR-0032, FEATURE_GIFTS, default off).
--
-- A gift is an ordinary content order paid on the Web (Stripe, card only) whose owner is not known at
-- payment time: orders.user_id stays null and apply_verified_purchase creates the grants with no holder
-- (purchase_grants.user_id null, which no access check matches). Whoever opens the gift link and signs
-- in claims it: claim_gift sets the order's and the grants' holder. Grants are still created only by
-- apply_verified_purchase; the claim never creates one, it only names who holds them.
--
-- The link is "/gift#<token>": token = order id + link version + HMAC (server secret GIFT_LINK_SECRET).
-- Nothing secret is stored here; a new link (link_version + 1) makes every earlier link unusable.

create table public.gifts (
  order_id uuid primary key references public.orders(id),
  -- The payer. set null on account deletion (the trigger below then removes the name and message).
  buyer_id uuid references auth.users(id) on delete set null,
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 128),
  sender_name text not null,
  message text check (message is null or char_length(message) <= 200),
  card text not null check (card in ('thanks','birthday','congrats','simple')),
  link_version int not null default 1 check (link_version between 1 and 1000),
  -- Set when the payment is verified: paid_at + 180 days (ADR-0032 §5).
  expires_at timestamptz,
  recipient_id uuid references auth.users(id) on delete set null,
  claimed_at timestamptz,
  -- The recipient already had the product and sent the gift back to the buyer.
  returned_at timestamptz,
  -- The buyer asked to cancel before it was received: support refunds the payment.
  canceled_at timestamptz,
  -- The buyer took a returned or expired gift into their own library.
  kept_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (buyer_id, idempotency_key),
  check (char_length(sender_name) between 1 and 20 or buyer_id is null),
  check (num_nonnulls(claimed_at, canceled_at, kept_at) <= 1),
  check (recipient_id is null or claimed_at is not null)
);
create index gifts_buyer on public.gifts(buyer_id, created_at desc);
alter table public.gifts enable row level security;
alter table public.gifts force row level security;

-- A deleted buyer's name and message are personal data: remove them. The gift itself stays claimable.
create function public.gifts_scrub_deleted_buyer()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.buyer_id is null and old.buyer_id is not null then
    new.sender_name := '';
    new.message := null;
  end if;
  return new;
end; $$;
create trigger gifts_scrub_deleted_buyer before update of buyer_id on public.gifts
  for each row execute function public.gifts_scrub_deleted_buyer();

-- ---------------------------------------------------------------- state
-- One word for the buyer's list and the recipient's page.
create function public.gift_state(p_order uuid)
returns text language sql stable set search_path = public as $$
  select case
    when o.state in ('created','pending') then 'unpaid'
    when o.state in ('failed','canceled') then 'closed'
    when o.state in ('refunded','revoked') then 'refunded'
    when g.claimed_at is not null then 'claimed'
    when g.kept_at is not null then 'kept'
    when g.canceled_at is not null then 'canceling'
    when o.state = 'partially_refunded' then 'on_hold'
    when g.returned_at is not null then 'returned'
    when g.expires_at is not null and g.expires_at <= now() then 'expired'
    else 'ready' end
    from public.gifts g join public.orders o on o.id = g.order_id
   where g.order_id = p_order;
$$;

-- Whether p_user already has everything the gift contains (its order snapshot).
create function public.gift_already_owned(p_user uuid, p_order uuid, p_environment text)
returns boolean language sql stable set search_path = public as $$
  select case when p.kind in ('premium','photobook')
              then public.has_photobook_access(p_user, p.id, p_environment)
              else exists (select 1 from public.order_items oi where oi.order_id = o.id)
                   and not exists (select 1 from public.order_items oi
                                    where oi.order_id = o.id and not public.has_track_access(p_user, oi.track_id, p_environment))
         end
    from public.orders o join public.products p on p.id = o.product_id
   where o.id = p_order;
$$;

-- Names the holder of the order and of the grants apply_verified_purchase created for it.
create function public.gift_assign(p_order uuid, p_user uuid)
returns void language plpgsql set search_path = public as $$
begin
  update public.orders set user_id = p_user, updated_at = now() where id = p_order and user_id is null;
  if not found then raise exception 'conflict: gift_state (already assigned)' using errcode = 'P0001'; end if;
  update public.purchase_grants set user_id = p_user where order_id = p_order and user_id is null;
end; $$;

-- ---------------------------------------------------------------- buying
create function public.create_gift_order(
  p_buyer uuid, p_product uuid, p_idempotency_key text, p_environment text,
  p_sender_name text, p_message text, p_card text)
returns table(order_id uuid, reused boolean, sku_external_id text, amount_minor bigint)
language plpgsql set search_path = public as $$
declare
  v_product public.products%rowtype;
  v_sku public.skus%rowtype;
  v_gift public.gifts%rowtype;
  v_order uuid;
  v_name text := btrim(coalesce(p_sender_name, ''));
  v_message text := nullif(btrim(coalesce(p_message, '')), '');
begin
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 128 then
    raise exception 'invalid_input: idempotency key' using errcode = 'P0001';
  end if;
  if char_length(v_name) not between 1 and 20 then
    raise exception 'invalid_input: sender name' using errcode = 'P0001';
  end if;
  if v_message is not null and char_length(v_message) > 200 then
    raise exception 'invalid_input: message' using errcode = 'P0001';
  end if;
  if p_card not in ('thanks','birthday','congrats','simple') then
    raise exception 'invalid_input: card' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('gift:' || p_buyer, 0));

  select * into v_gift from public.gifts where buyer_id = p_buyer and idempotency_key = p_idempotency_key;
  if found then
    if (select o.product_id from public.orders o where o.id = v_gift.order_id) <> p_product then
      raise exception 'conflict: idempotency key reused for another product' using errcode = 'P0001';
    end if;
    return query select o.id, true, s.external_id, o.amount_minor
      from public.orders o join public.skus s on s.id = o.sku_id where o.id = v_gift.order_id;
    return;
  end if;

  select * into v_product from public.products where id = p_product;
  if not found or not public.product_on_sale(p_product) then
    raise exception 'not_for_sale: product %', p_product using errcode = 'P0001';
  end if;
  select * into v_sku from public.skus
   where product_id = p_product and provider = 'stripe' and active and environment in ('any', p_environment)
   order by environment desc limit 1;
  if not found then
    raise exception 'not_for_sale: no active web price' using errcode = 'P0001';
  end if;

  -- Limits against card testing and resale with stolen cards (ADR-0032 §7).
  if (select count(*) from public.gifts g join public.orders o on o.id = g.order_id
       where g.buyer_id = p_buyer and o.environment = p_environment and o.state in ('created','pending')
         and o.created_at > now() - interval '23 hours') >= 3 then
    raise exception 'too_many_open_orders: finish or wait for the open gift checkouts' using errcode = 'P0001';
  end if;
  if (select count(*) from public.gifts g join public.orders o on o.id = g.order_id
       where g.buyer_id = p_buyer and o.environment = p_environment and o.state in ('paid','partially_refunded')
         and o.paid_at > now() - interval '24 hours') >= 10
     or (select count(*) from public.gifts g join public.orders o on o.id = g.order_id
          where g.buyer_id = p_buyer and o.environment = p_environment and public.gift_state(g.order_id) in ('ready','returned')) >= 20 then
    raise exception 'gift_limit: too many gifts' using errcode = 'P0001';
  end if;

  insert into public.orders(user_id, product_id, sku_id, provider, state, amount_minor, currency, environment)
  values (null, p_product, v_sku.id, 'stripe', 'created', v_product.price_jpy, 'JPY', p_environment)
  returning id into v_order;
  perform public.snapshot_order_items(v_order);
  insert into public.gifts(order_id, buyer_id, idempotency_key, sender_name, message, card)
  values (v_order, p_buyer, p_idempotency_key, v_name, v_message, p_card);
  return query select v_order, false, v_sku.external_id, v_product.price_jpy::bigint;
end; $$;

-- ---------------------------------------------------------------- payment (the only grant path)
-- As 20261231000900_audit_fixes.sql, plus: a gift order belongs to its buyer for the payment checks, is
-- Web only, gets its expiry when paid, and its grants are created without a holder until it is claimed.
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
  v_gift public.gifts%rowtype;
  v_is_gift boolean := false;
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
    select * into v_gift from public.gifts g where g.order_id = v_order.id for update;
    v_is_gift := found;
    if v_is_gift and v_order.provider <> 'stripe' then
      raise exception 'order_mismatch: gifts are paid on the web' using errcode = 'P0001';
    end if;
    if (case when v_is_gift then v_gift.buyer_id else v_order.user_id end) is distinct from p_user then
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
     where id = v_order.id
     returning * into v_order;
    if v_is_gift then
      update public.gifts set expires_at = coalesce(expires_at, v_order.paid_at + interval '180 days'), updated_at = now()
       where gifts.order_id = v_order.id;
    end if;
  else
    insert into public.orders(user_id, product_id, sku_id, provider, external_tx_id, provider_session_id, state,
                              amount_minor, currency, environment, paid_at)
    values (p_user, v_sku.product_id, v_sku.id, p_provider, p_external_tx_id, p_session_id, 'paid',
            p_amount_minor, coalesce(upper(p_currency), 'JPY'), p_environment, coalesce(p_paid_at, now()))
    returning * into v_order;
  end if;

  perform public.snapshot_order_items(v_order.id);
  -- The order's holder: the buyer, or nobody yet for an unclaimed gift (then no access check matches).
  insert into public.purchase_grants(order_id, track_id, user_id)
  select oi.order_id, oi.track_id, v_order.user_id from public.order_items oi where oi.order_id = v_order.id
  on conflict do nothing;

  return query select v_order.id, 'granted'::text;
end; $$;

-- ---------------------------------------------------------------- receiving
-- p_version is the link version from a verified link token; an older link answers 'link_replaced'.
create function public.claim_gift(p_order uuid, p_version int, p_user uuid, p_environment text)
returns text language plpgsql set search_path = public as $$
declare
  v_order public.orders%rowtype;
  v_gift public.gifts%rowtype;
  v_state text;
begin
  select * into v_order from public.orders where id = p_order for update;
  if not found or v_order.environment <> p_environment then return 'not_found'; end if;
  select * into v_gift from public.gifts where order_id = p_order for update;
  if not found then return 'not_found'; end if;
  if v_gift.link_version <> p_version then return 'link_replaced'; end if;
  v_state := public.gift_state(p_order);
  if v_state = 'claimed' then
    return case when v_gift.recipient_id = p_user then 'claimed' else 'already_claimed' end;
  end if;
  if v_state = 'unpaid' then return 'not_ready'; end if;
  if v_state = 'expired' then return 'expired'; end if;
  if v_state <> 'ready' then return 'unavailable'; end if;
  if v_gift.buyer_id = p_user then return 'own_gift'; end if;
  if public.gift_already_owned(p_user, p_order, p_environment) then return 'already_owned'; end if;

  perform public.gift_assign(p_order, p_user);
  update public.gifts set recipient_id = p_user, claimed_at = now(), updated_at = now() where order_id = p_order;
  return 'claimed';
end; $$;

-- The recipient already has the product: the gift goes back to the buyer (keep it or cancel it).
create function public.return_gift(p_order uuid, p_version int, p_user uuid, p_environment text)
returns text language plpgsql set search_path = public as $$
declare
  v_order public.orders%rowtype;
  v_gift public.gifts%rowtype;
begin
  select * into v_order from public.orders where id = p_order for update;
  if not found or v_order.environment <> p_environment then return 'not_found'; end if;
  select * into v_gift from public.gifts where order_id = p_order for update;
  if not found then return 'not_found'; end if;
  if v_gift.link_version <> p_version then return 'link_replaced'; end if;
  if public.gift_state(p_order) <> 'ready' then return 'unavailable'; end if;
  if v_gift.buyer_id = p_user then return 'own_gift'; end if;
  -- Only someone who could not receive it may send it back.
  if not public.gift_already_owned(p_user, p_order, p_environment) then return 'not_owned'; end if;
  update public.gifts set returned_at = now(), updated_at = now() where order_id = p_order;
  return 'returned';
end; $$;

-- ---------------------------------------------------------------- the buyer's actions
create function public.gift_lock_for_buyer(p_order uuid, p_buyer uuid, p_environment text)
returns public.gifts language plpgsql set search_path = public as $$
declare v_gift public.gifts%rowtype;
begin
  perform 1 from public.orders where id = p_order and environment = p_environment for update;
  if not found then raise exception 'not_found: gift' using errcode = 'P0001'; end if;
  select * into v_gift from public.gifts where order_id = p_order for update;
  if not found or v_gift.buyer_id is distinct from p_buyer then
    raise exception 'not_found: gift' using errcode = 'P0001';
  end if;
  return v_gift;
end; $$;

-- A new link: every earlier link stops working (sent to the wrong person, or lost).
create function public.reissue_gift_link(p_order uuid, p_buyer uuid, p_environment text)
returns int language plpgsql set search_path = public as $$
declare v_gift public.gifts%rowtype;
begin
  v_gift := public.gift_lock_for_buyer(p_order, p_buyer, p_environment);
  if public.gift_state(p_order) <> 'ready' then
    raise exception 'conflict: gift_state (only a gift waiting to be received gets a new link)' using errcode = 'P0001';
  end if;
  update public.gifts set link_version = link_version + 1, updated_at = now() where order_id = p_order
  returning link_version into v_gift.link_version;
  return v_gift.link_version;
end; $$;

-- Cancel before it is received: the link stops working and support refunds the payment (Stripe). The
-- refund webhook then ends the order as usual.
create function public.cancel_gift(p_order uuid, p_buyer uuid, p_environment text)
returns text language plpgsql set search_path = public as $$
declare v_state text;
begin
  perform public.gift_lock_for_buyer(p_order, p_buyer, p_environment);
  v_state := public.gift_state(p_order);
  if v_state = 'canceling' then return 'canceling'; end if;
  if v_state not in ('ready','returned','expired') then
    raise exception 'conflict: gift_state (% cannot be canceled)', v_state using errcode = 'P0001';
  end if;
  update public.gifts set canceled_at = now(), updated_at = now() where order_id = p_order;
  update public.orders set needs_review = true,
         review_note = left('gift canceled before it was received: refund ' || coalesce(external_tx_id, '?'), 500),
         updated_at = now()
   where id = p_order;
  return 'canceling';
end; $$;

-- A gift that came back (returned / expired) goes into the buyer's own library.
create function public.keep_gift(p_order uuid, p_buyer uuid, p_environment text)
returns text language plpgsql set search_path = public as $$
declare v_state text;
begin
  perform public.gift_lock_for_buyer(p_order, p_buyer, p_environment);
  v_state := public.gift_state(p_order);
  if v_state = 'kept' then return 'kept'; end if;
  if v_state not in ('returned','expired') then
    raise exception 'conflict: gift_state (% cannot be kept)', v_state using errcode = 'P0001';
  end if;
  if public.gift_already_owned(p_buyer, p_order, p_environment) then
    raise exception 'already_owned: you already have this product; cancel the gift instead' using errcode = 'P0001';
  end if;
  perform public.gift_assign(p_order, p_buyer);
  update public.gifts set kept_at = now(), updated_at = now() where order_id = p_order;
  return 'kept';
end; $$;

-- ---------------------------------------------------------------- privileges (service role only)
revoke all on table public.gifts from public, anon, authenticated;
revoke execute on function public.gifts_scrub_deleted_buyer() from public, anon, authenticated;
revoke execute on function public.gift_state(uuid) from public, anon, authenticated;
revoke execute on function public.gift_already_owned(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.gift_assign(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.create_gift_order(uuid, uuid, text, text, text, text, text) from public, anon, authenticated;
revoke execute on function public.apply_verified_purchase(text, text, uuid, text, text, bigint, text, timestamptz, uuid, text) from public, anon, authenticated;
revoke execute on function public.claim_gift(uuid, int, uuid, text) from public, anon, authenticated;
revoke execute on function public.return_gift(uuid, int, uuid, text) from public, anon, authenticated;
revoke execute on function public.gift_lock_for_buyer(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.reissue_gift_link(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.cancel_gift(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.keep_gift(uuid, uuid, text) from public, anon, authenticated;
