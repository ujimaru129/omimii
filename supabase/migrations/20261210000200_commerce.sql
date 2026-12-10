-- Purchase / entitlement logic. All functions run with the caller's rights (SECURITY INVOKER)
-- and are executable by service_role only (see 20261210000900_security.sql).
-- Errors use SQLSTATE P0001 with a stable machine-readable message prefix ("code: detail").

-- Access check (API.md concept SQL, made environment-aware).
create function public.has_track_access(p_user uuid, p_track uuid, p_environment text)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1
      from public.purchase_grants g
      join public.orders o on o.id = g.order_id
      join public.tracks t on t.id = g.track_id
     where g.user_id = p_user
       and g.track_id = p_track
       and g.revoked_at is null
       and o.environment = p_environment
       and o.state in ('paid','partially_refunded')
       and not t.playback_blocked);
$$;

create function public.owned_track_ids(p_user uuid, p_product uuid, p_environment text)
returns setof uuid language sql stable set search_path = public as $$
  select pt.track_id from public.product_tracks pt
   where pt.product_id = p_product
     and public.has_track_access(p_user, pt.track_id, p_environment);
$$;

-- Snapshot the (frozen) composition into order_items. Idempotent.
create function public.snapshot_order_items(p_order uuid)
returns void language plpgsql set search_path = public as $$
begin
  insert into public.order_items(order_id, track_id, position)
  select o.id, pt.track_id, pt.position
    from public.orders o join public.product_tracks pt on pt.product_id = o.product_id
   where o.id = p_order
  on conflict do nothing;
  if not found and not exists (select 1 from public.order_items where order_id = p_order) then
    raise exception 'empty_composition: order %', p_order using errcode = 'P0001';
  end if;
end; $$;

-- ----------------------------------------------------------------------------------------------
-- Web (Stripe) checkout: create or reuse an open order. Amount comes from the server-side SKU/price,
-- never from the client. Serialised per (user, product) with an advisory lock to prevent duplicate
-- open orders from concurrent taps.
create function public.create_checkout_order(
  p_user uuid, p_product uuid, p_idempotency_key text, p_environment text)
returns table(order_id uuid, reused boolean, sku_external_id text, amount_minor bigint)
language plpgsql set search_path = public as $$
declare
  v_product public.products%rowtype;
  v_sku public.skus%rowtype;
  v_existing public.orders%rowtype;
  v_unowned int;
begin
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 128 then
    raise exception 'invalid_input: idempotency key' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('checkout:' || p_user || ':' || p_product, 0));

  select * into v_existing from public.orders
   where user_id = p_user and idempotency_key = p_idempotency_key;
  if found then
    if v_existing.product_id <> p_product then
      raise exception 'conflict: idempotency key reused for another product' using errcode = 'P0001';
    end if;
    return query select v_existing.id, true, (select external_id from public.skus where id = v_existing.sku_id), v_existing.amount_minor;
    return;
  end if;

  select * into v_product from public.products where id = p_product;
  if not found or v_product.status <> 'published'
     or (v_product.sale_starts_at is not null and v_product.sale_starts_at > now())
     or (v_product.sale_end_at is not null and v_product.sale_end_at <= now()) then
    raise exception 'not_for_sale: product %', p_product using errcode = 'P0001';
  end if;

  select count(*) into v_unowned from public.product_tracks pt
   where pt.product_id = p_product and not public.has_track_access(p_user, pt.track_id, p_environment);
  if v_unowned = 0 then
    raise exception 'already_owned: product %', p_product using errcode = 'P0001';
  end if;

  select * into v_sku from public.skus
   where product_id = p_product and provider = 'stripe' and active
     and environment in ('any', p_environment)
   order by environment desc limit 1;
  if not found then
    raise exception 'not_for_sale: no active web price' using errcode = 'P0001';
  end if;

  -- Reuse a still-open order for the same product instead of creating a second one.
  select * into v_existing from public.orders
   where user_id = p_user and product_id = p_product and provider = 'stripe'
     and environment = p_environment and state in ('created','pending')
     and created_at > now() - interval '23 hours'
   order by created_at desc limit 1;
  if found then
    return query select v_existing.id, true, v_sku.external_id, v_existing.amount_minor;
    return;
  end if;

  insert into public.orders(user_id, product_id, sku_id, provider, state, amount_minor, currency, environment, idempotency_key)
  values (p_user, p_product, v_sku.id, 'stripe', 'created', v_product.price_jpy, 'JPY', p_environment, p_idempotency_key)
  returning id into order_id;
  perform public.snapshot_order_items(order_id);
  return query select order_id, false, v_sku.external_id, v_product.price_jpy::bigint;
end; $$;

-- ----------------------------------------------------------------------------------------------
-- Apply a purchase that the SERVER has verified with the provider (webhook + provider API check).
-- Never call this from a client claim. Idempotent; never resurrects refunded/revoked orders;
-- never transfers an order to a different user.
create function public.apply_verified_purchase(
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

-- ----------------------------------------------------------------------------------------------
-- Refund / revoke. 'full' and 'revoke' revoke only the grants that came from THIS order, so
-- grants from other orders (e.g. the single bought before the set) survive (QA T07).
-- 'partial' never changes grants automatically (API.md): flagged for manual review.
create function public.apply_refund(
  p_provider text, p_environment text, p_external_tx_id text, p_kind text, p_reason text)
returns table(order_id uuid, outcome text)
language plpgsql set search_path = public as $$
declare
  v_order public.orders%rowtype;
  v_state text;
begin
  if p_kind not in ('full','partial','revoke') then
    raise exception 'invalid_input: refund kind %', p_kind using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tx:' || p_provider || ':' || p_environment || ':' || p_external_tx_id, 0));
  select * into v_order from public.orders
   where provider = p_provider and environment = p_environment and external_tx_id = p_external_tx_id
   for update;
  if not found then
    -- Refund arrived before the purchase was recorded: caller retries later (out-of-order delivery).
    return query select null::uuid, 'order_not_found'::text;
    return;
  end if;
  if v_order.state in ('refunded','revoked') then
    return query select v_order.id, 'already_terminal'::text;
    return;
  end if;
  if p_kind = 'partial' then
    update public.orders set state = 'partially_refunded', needs_review = true,
           review_note = coalesce(p_reason, 'partial refund'), updated_at = now()
     where id = v_order.id;
    return query select v_order.id, 'partial_flagged'::text;
    return;
  end if;
  v_state := case p_kind when 'full' then 'refunded' else 'revoked' end;
  update public.orders set state = v_state, refunded_at = now(), updated_at = now() where id = v_order.id;
  update public.purchase_grants set revoked_at = now(), revoked_reason = coalesce(p_reason, v_state)
   where purchase_grants.order_id = v_order.id and revoked_at is null;
  update public.device_licenses dl set revoked_at = now()
   where dl.revoked_at is null and dl.user_id = v_order.user_id
     and dl.track_id in (select track_id from public.purchase_grants where purchase_grants.order_id = v_order.id)
     and not exists (select 1 from public.purchase_grants g2 join public.orders o2 on o2.id = g2.order_id
                      where g2.user_id = dl.user_id and g2.track_id = dl.track_id and g2.revoked_at is null
                        and o2.environment = v_order.environment and o2.state in ('paid','partially_refunded'));
  return query select v_order.id, v_state;
end; $$;

-- Stripe checkout ended without payment.
create function public.close_unpaid_order(p_order uuid, p_state text)
returns text language plpgsql set search_path = public as $$
declare v_state text;
begin
  if p_state not in ('failed','canceled','pending') then
    raise exception 'invalid_input: state %', p_state using errcode = 'P0001';
  end if;
  select state into v_state from public.orders where id = p_order for update;
  if not found then return 'order_not_found'; end if;
  if v_state not in ('created','pending') then return 'ignored_' || v_state; end if;
  update public.orders set state = p_state, updated_at = now() where id = p_order;
  return p_state;
end; $$;

-- ----------------------------------------------------------------------------------------------
-- Webhook inbox.
create function public.record_billing_event(
  p_provider text, p_environment text, p_event_id text, p_event_type text, p_event_at timestamptz, p_payload jsonb)
returns boolean language plpgsql set search_path = public as $$
begin
  insert into public.billing_events(provider, environment, event_id, event_type, event_at, payload)
  values (p_provider, p_environment, p_event_id, p_event_type, p_event_at, p_payload)
  on conflict do nothing;
  return found;  -- false = duplicate delivery
end; $$;

create function public.claim_billing_events(p_limit int, p_lease interval default interval '5 minutes')
returns setof public.billing_events language plpgsql set search_path = public as $$
begin
  return query
  update public.billing_events e
     set status = 'processing', attempts = e.attempts + 1, locked_at = now()
   where (e.provider, e.environment, e.event_id) in (
          select provider, environment, event_id from public.billing_events
           where (status in ('received','retry') and next_attempt_at <= now())
              or (status = 'processing' and locked_at < now() - p_lease)
           order by event_at nulls last, received_at
           limit p_limit
           for update skip locked)
  returning e.*;
end; $$;

create function public.finish_billing_event(
  p_provider text, p_environment text, p_event_id text, p_ok boolean, p_error text, p_order uuid, p_max_attempts int default 8)
returns text language plpgsql set search_path = public as $$
declare v_attempts int; v_status text;
begin
  select attempts into v_attempts from public.billing_events
   where provider = p_provider and environment = p_environment and event_id = p_event_id for update;
  if not found then return 'missing'; end if;
  v_status := case when p_ok then 'done' when v_attempts >= p_max_attempts then 'dead' else 'retry' end;
  update public.billing_events
     set status = v_status, last_error = left(p_error, 1000), order_id = coalesce(p_order, order_id),
         locked_at = null, processed_at = case when p_ok then now() else processed_at end,
         next_attempt_at = now() + least(interval '6 hours', interval '30 seconds' * power(2, v_attempts))
   where provider = p_provider and environment = p_environment and event_id = p_event_id;
  return v_status;
end; $$;

-- ----------------------------------------------------------------------------------------------
-- Offline download licenses (signed by the API; rows allow revocation and audit).
create table public.device_licenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  track_id uuid not null references public.tracks(id),
  device_id text not null check (char_length(device_id) between 8 and 128),
  asset_id uuid not null references public.assets(id),
  environment text not null check (environment in ('sandbox','production')),
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  check (expires_at > issued_at)
);
create index device_licenses_lookup on public.device_licenses(user_id, track_id, device_id);

create function public.issue_device_license(
  p_user uuid, p_track uuid, p_device text, p_asset_version int, p_environment text, p_ttl interval)
returns table(license_id uuid, asset_id uuid, asset_version int, expires_at timestamptz, issued_at timestamptz)
language plpgsql set search_path = public as $$
declare v_asset public.assets%rowtype; v_id uuid; v_exp timestamptz; v_iat timestamptz := now();
begin
  if not public.has_track_access(p_user, p_track, p_environment) then
    raise exception 'forbidden: no entitlement' using errcode = 'P0001';
  end if;
  select * into v_asset from public.assets a
   where a.track_id = p_track and a.kind = 'delivery' and a.state = 'ready' and a.qc_passed
   order by a.version desc limit 1;
  if not found then raise exception 'not_ready: no delivery asset' using errcode = 'P0001'; end if;
  if p_asset_version is not null and p_asset_version <> v_asset.version then
    raise exception 'stale_asset: current version %', v_asset.version using errcode = 'P0001';
  end if;
  -- Limit concurrently licensed devices per user (anti-abuse; value is a hypothesis, see ADR-0007).
  if (select count(distinct device_id) from public.device_licenses dl
       where dl.user_id = p_user and dl.revoked_at is null and dl.expires_at > now() and dl.device_id <> p_device) >= 5 then
    raise exception 'device_limit: too many devices' using errcode = 'P0001';
  end if;
  v_exp := v_iat + p_ttl;
  update public.device_licenses dl set revoked_at = now()
   where dl.user_id = p_user and dl.track_id = p_track and dl.device_id = p_device and dl.revoked_at is null;
  insert into public.device_licenses(user_id, track_id, device_id, asset_id, environment, issued_at, expires_at)
  values (p_user, p_track, p_device, v_asset.id, p_environment, v_iat, v_exp) returning id into v_id;
  return query select v_id, v_asset.id, v_asset.version, v_exp, v_iat;
end; $$;

-- ----------------------------------------------------------------------------------------------
create function public.save_progress(p_user uuid, p_track uuid, p_position_ms int, p_environment text)
returns int language plpgsql set search_path = public as $$
declare v_duration int;
begin
  if not public.has_track_access(p_user, p_track, p_environment) then
    raise exception 'forbidden: no entitlement' using errcode = 'P0001';
  end if;
  select duration_ms into v_duration from public.tracks where id = p_track;
  if p_position_ms < 0 or p_position_ms > v_duration then
    raise exception 'invalid_input: position out of range' using errcode = 'P0001';
  end if;
  insert into public.playback_progress(user_id, track_id, position_ms) values (p_user, p_track, p_position_ms)
  on conflict (user_id, track_id) do update set position_ms = excluded.position_ms, updated_at = now();
  return p_position_ms;
end; $$;
