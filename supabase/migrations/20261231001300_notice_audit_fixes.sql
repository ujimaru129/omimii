-- Fixes from the review of gifts, gift notices and order e-mails (2026-12-18). See docs/phase1/progress.md.

-- ------------------------------------------------------------------ order e-mails (ADR-0033)

-- A retried e-mail is resent with the same content and the same Idempotency-Key: rows sent together
-- keep the key of their first attempt and are never merged with new rows.
alter table public.email_notifications add column batch_key text check (batch_key is null or char_length(batch_key) <= 100);

-- No e-mail while an account deletion is open (requested, or failed half-way: the address and the
-- buyer links still exist, but the user asked to leave and their e-mail setting is already gone).
create or replace function public.email_updates_wanted(p_user uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from auth.users u where u.id = p_user and u.email is not null and u.email <> '')
     and not exists (select 1 from public.account_deletions d where d.user_id = p_user and d.state in ('requested','failed'))
     and coalesce((select p.updates from public.email_prefs p where p.user_id = p_user), true);
$$;

-- The push for the same event: 'done' (sent, or maybe sent), 'pending' (the push worker is handling it,
-- or it waits for quiet hours to end) or 'none' (no push, it failed or was cancelled, or the push worker
-- has not touched it for 15 minutes after it was due: a stalled push must not hold the e-mail back).
drop function public.email_event_push(text, uuid);
create function public.email_event_push(p_kind text, p_ref uuid, p_now timestamptz)
returns text language sql stable set search_path = public as $$
  with s as (
    select n.state, n.scheduled_at, n.updated_at from public.gift_notifications n
     where p_kind in ('gift_claimed','gift_returned') and n.order_id = p_ref
       and n.kind = case p_kind when 'gift_claimed' then 'claimed' else 'returned' end
    union all
    select n.state, n.scheduled_at, n.updated_at from public.shop_notifications n
     where p_kind = 'shop_shipped' and n.order_id = p_ref and n.kind = 'shipped'
  )
  select case when exists (select 1 from s where state in ('sent','unknown')) then 'done'
              when exists (select 1 from s where state in ('queued','sending')
                             and (scheduled_at > p_now - interval '15 minutes' or updated_at > p_now - interval '15 minutes')) then 'pending'
              else 'none' end;
$$;

-- Claims whole users (every due e-mail of up to p_limit users), so one run sends one e-mail per user, and
-- checks the push once more in the claim itself (a push sent between the statements below wins).
drop function public.email_notices_claim(timestamptz, int, int);
create function public.email_notices_claim(p_now timestamptz, p_limit int, p_window_hours int)
returns table(notice_id uuid, user_id uuid, email text, kind text, ref_id uuid, title text, batch_key text)
language plpgsql set search_path = public as $$
begin
  update public.email_notifications n set state = 'unknown', reason = 'worker_lost', updated_at = p_now
   where n.state = 'sending' and n.updated_at < p_now - interval '30 minutes';
  update public.email_notifications n set state = 'cancelled', reason = 'expired', updated_at = p_now
   where n.state = 'queued' and n.created_at < p_now - make_interval(hours => p_window_hours);
  update public.email_notifications n set state = 'cancelled', reason = 'not_wanted', updated_at = p_now
   where n.state = 'queued' and n.scheduled_at <= p_now
     and not (public.email_updates_wanted(n.user_id) and public.email_event_holds(n.user_id, n.kind, n.ref_id));
  update public.email_notifications n set state = 'cancelled', reason = 'pushed', updated_at = p_now
   where n.state = 'queued' and n.scheduled_at <= p_now and public.email_event_push(n.kind, n.ref_id, p_now) = 'done';
  update public.email_notifications n set scheduled_at = p_now + interval '10 minutes', updated_at = p_now
   where n.state = 'queued' and n.scheduled_at <= p_now and public.email_event_push(n.kind, n.ref_id, p_now) = 'pending';

  return query
  with users as (
    select x.user_id from public.email_notifications x
     where x.state = 'queued' and x.scheduled_at <= p_now
     group by x.user_id order by min(x.scheduled_at) limit p_limit
  ), claimed as (
    update public.email_notifications n
       set state = 'sending', attempts = n.attempts + 1, updated_at = p_now
     where n.id in (select x.id from public.email_notifications x
                     where x.state = 'queued' and x.scheduled_at <= p_now
                       and x.user_id in (select u.user_id from users u)
                       and public.email_event_push(x.kind, x.ref_id, p_now) = 'none'
                     for update skip locked)
    returning n.id, n.user_id, n.kind, n.ref_id, n.created_at, n.batch_key
  )
  select c.id, c.user_id, u.email::text, c.kind, c.ref_id,
         coalesce((select p.title from public.orders o join public.products p on p.id = o.product_id where o.id = c.ref_id and c.kind <> 'shop_shipped'),
                  (select i.title from public.shop_orders o join public.shop_items i on i.id = o.item_id where o.id = c.ref_id and c.kind = 'shop_shipped'),
                  ''),
         c.batch_key
    from claimed c
    join auth.users u on u.id = c.user_id
   order by c.user_id, c.created_at;
end; $$;

revoke execute on function public.email_updates_wanted(uuid) from public, anon, authenticated;
revoke execute on function public.email_event_push(text, uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.email_notices_claim(timestamptz, int, int) from public, anon, authenticated;

-- ================================================================ gift audit fixes (ADR-0032)

-- A canceled gift is refunded by hand in Stripe. Until the refund webhook ends the order, the review
-- flag cannot be cleared (neither kept nor revoked in the DB only), so the refund is not forgotten.
create or replace function public.admin_resolve_order_review(p_actor uuid, p_order uuid, p_decision text, p_note text)
returns text language plpgsql set search_path = public as $$
declare v_order public.orders%rowtype; v_out text;
begin
  if p_decision not in ('keep','revoke') then raise exception 'invalid_input: decision' using errcode = 'P0001'; end if;
  if p_note is null or char_length(btrim(p_note)) < 5 then raise exception 'invalid_input: note required' using errcode = 'P0001'; end if;
  perform public.assert_staff(p_actor, case when p_decision = 'revoke' then array['finance'] else array['support','finance'] end);
  select * into v_order from public.orders where id = p_order for update;
  if not found then raise exception 'not_found: order' using errcode = 'P0001'; end if;
  if not v_order.needs_review then raise exception 'conflict: not_flagged' using errcode = 'P0001'; end if;
  if v_order.state in ('paid','partially_refunded')
     and exists (select 1 from public.gifts g where g.order_id = p_order and g.canceled_at is not null) then
    raise exception 'conflict: gift_refund_due (refund the payment in Stripe first)' using errcode = 'P0001';
  end if;
  if p_decision = 'revoke' then
    if v_order.state not in ('paid','partially_refunded') or v_order.external_tx_id is null then
      raise exception 'conflict: nothing_to_revoke (%)', v_order.state using errcode = 'P0001';
    end if;
    select outcome into v_out from public.apply_refund(v_order.provider, v_order.environment, v_order.external_tx_id, 'revoke', 'support: ' || btrim(p_note));
  else
    v_out := 'kept';
  end if;
  update public.orders set needs_review = false, reviewed_at = now(), reviewed_by = p_actor,
         review_note = left(coalesce(review_note || ' / ', '') || 'reviewed: ' || btrim(p_note), 1000), updated_at = now()
   where id = p_order;
  perform public.audit(p_actor, 'order.review', p_order::text,
    jsonb_build_object('decision', p_decision, 'note', btrim(p_note), 'flag', v_order.review_note, 'state_before', v_order.state, 'outcome', v_out));
  return v_out;
end; $$;

-- A gift order has no user until it is received; its buyer's account is what must still exist.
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
  if v_order.provider = 'stripe' and v_order.provider_session_id is null then
    raise exception 'conflict: no checkout session' using errcode = 'P0001';
  end if;
  update public.orders set recheck_requested_at = now(), recheck_requested_by = p_actor where id = p_order;
  perform public.audit(p_actor, 'order.recheck_request', p_order::text, jsonb_build_object('provider', v_order.provider, 'state', v_order.state));
end; $$;

-- Cancel keeps any earlier review note, and canceling again re-flags an order still waiting for its refund.
create or replace function public.cancel_gift(p_order uuid, p_buyer uuid, p_environment text)
returns text language plpgsql set search_path = public as $$
declare v_state text;
begin
  perform public.gift_lock_for_buyer(p_order, p_buyer, p_environment);
  v_state := public.gift_state(p_order);
  if v_state = 'canceling' then
    update public.orders set needs_review = true, updated_at = now()
     where id = p_order and not needs_review and state in ('paid','partially_refunded');
    return 'canceling';
  end if;
  if v_state not in ('ready','returned','expired') then
    raise exception 'conflict: gift_state (% cannot be canceled)', v_state using errcode = 'P0001';
  end if;
  update public.gifts set canceled_at = now(), updated_at = now() where order_id = p_order;
  update public.orders set needs_review = true,
         review_note = left(coalesce(review_note || ' / ', '') || 'gift canceled before it was received: refund ' || coalesce(external_tx_id, '?'), 1000),
         updated_at = now()
   where id = p_order;
  return 'canceling';
end; $$;

create or replace function public.create_gift_order(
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
    -- Only an order that can still be paid is handed back; a finished one (paid, refunded, expired,
    -- failed) must never get a new checkout session under the old key.
    if (select o.state from public.orders o where o.id = v_gift.order_id) not in ('created','pending') then
      raise exception 'conflict: idempotency key already used' using errcode = 'P0001';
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

revoke execute on function public.admin_resolve_order_review(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.admin_request_order_recheck(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.cancel_gift(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.create_gift_order(uuid, uuid, text, text, text, text, text) from public, anon, authenticated;
