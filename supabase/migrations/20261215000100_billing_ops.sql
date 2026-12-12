-- Sprint 4: billing operations.
-- * Fixed-window rate limits for user-triggered provider calls (API.md: billing/sync "rate limit").
-- * Support tools: resolve orders flagged for review, requeue dead webhook events, ask for a
--   provider re-check. Refunds themselves are made in the store / Stripe dashboard; their webhooks
--   revoke access as before. The admin API holds no payment secrets: a re-check is only a request,
--   carried out by the reconcile job (cron), which has them.
-- Grants are still created only by apply_verified_purchase().

create table public.rate_limits (
  key text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (key, window_start)
);
alter table public.rate_limits enable row level security;
alter table public.rate_limits force row level security;

/** Counts one hit; returns 0 when allowed, otherwise the seconds until the window resets. */
create function public.rate_limit_hit(p_key text, p_window_seconds integer, p_max integer)
returns integer language plpgsql set search_path = public as $$
declare v_start timestamptz; v_hits integer;
begin
  if p_window_seconds < 1 or p_max < 1 then raise exception 'invalid_input: rate limit' using errcode = 'P0001'; end if;
  v_start := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into public.rate_limits(key, window_start, hits) values (p_key, v_start, 1)
  on conflict (key, window_start) do update set hits = public.rate_limits.hits + 1
  returning hits into v_hits;
  -- Old windows are useless; trim now and then instead of needing a cron.
  if random() < 0.01 then delete from public.rate_limits where window_start < now() - interval '1 day'; end if;
  if v_hits <= p_max then return 0; end if;
  return greatest(1, ceil(extract(epoch from (v_start + make_interval(secs => p_window_seconds) - now())))::integer);
end; $$;

-- ------------------------------------------------------------------------------- order review
alter table public.orders
  add column reviewed_at timestamptz,
  add column reviewed_by uuid references auth.users(id),
  add column recheck_requested_at timestamptz,
  add column recheck_requested_by uuid references auth.users(id),
  add column rechecked_at timestamptz,
  add column recheck_note text;
create index orders_recheck on public.orders(recheck_requested_at) where recheck_requested_at is not null;
create index orders_needs_review on public.orders(updated_at desc) where needs_review;
create index orders_external_tx on public.orders(external_tx_id);
create index orders_session on public.orders(provider_session_id);
create index billing_events_order on public.billing_events(order_id);
create index billing_events_attention on public.billing_events(received_at desc) where status in ('dead','retry');

/**
 * keep: access stays as it is (e.g. small partial refund, or ownership conflict explained to the
 *       customer); clears the flag. support / finance.
 * revoke: ends every grant of this order (e.g. partial refund that covered the whole content).
 *       finance only. Uses apply_refund('revoke'), so the royalty statement deducts it.
 */
create function public.admin_resolve_order_review(p_actor uuid, p_order uuid, p_decision text, p_note text)
returns text language plpgsql set search_path = public as $$
declare v_order public.orders%rowtype; v_out text;
begin
  if p_decision not in ('keep','revoke') then raise exception 'invalid_input: decision' using errcode = 'P0001'; end if;
  if p_note is null or char_length(btrim(p_note)) < 5 then raise exception 'invalid_input: note required' using errcode = 'P0001'; end if;
  perform public.assert_staff(p_actor, case when p_decision = 'revoke' then array['finance'] else array['support','finance'] end);
  select * into v_order from public.orders where id = p_order for update;
  if not found then raise exception 'not_found: order' using errcode = 'P0001'; end if;
  if not v_order.needs_review then raise exception 'conflict: not_flagged' using errcode = 'P0001'; end if;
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

/** Puts a dead (or stuck) webhook event back in the queue with a fresh attempt budget. */
create function public.admin_requeue_billing_event(p_actor uuid, p_provider text, p_environment text, p_event_id text)
returns void language plpgsql set search_path = public as $$
declare v_status text;
begin
  perform public.assert_staff(p_actor, array['support','finance']);
  select status into v_status from public.billing_events
   where provider = p_provider and environment = p_environment and event_id = p_event_id for update;
  if not found then raise exception 'not_found: billing event' using errcode = 'P0001'; end if;
  if v_status not in ('dead','retry') then raise exception 'conflict: event is %', v_status using errcode = 'P0001'; end if;
  update public.billing_events set status = 'retry', attempts = 0, next_attempt_at = now(), locked_at = null
   where provider = p_provider and environment = p_environment and event_id = p_event_id;
  perform public.audit(p_actor, 'billing_event.requeue', p_provider || ':' || p_event_id,
    jsonb_build_object('environment', p_environment, 'previous_status', v_status));
end; $$;

/** Queues a provider re-check of one order for the reconcile job. support / finance. */
create function public.admin_request_order_recheck(p_actor uuid, p_order uuid)
returns void language plpgsql set search_path = public as $$
declare v_order public.orders%rowtype;
begin
  perform public.assert_staff(p_actor, array['support','finance']);
  select * into v_order from public.orders where id = p_order for update;
  if not found then raise exception 'not_found: order' using errcode = 'P0001'; end if;
  if v_order.user_id is null then raise exception 'conflict: account deleted' using errcode = 'P0001'; end if;
  if v_order.provider = 'stripe' and v_order.provider_session_id is null then
    raise exception 'conflict: no checkout session' using errcode = 'P0001';
  end if;
  update public.orders set recheck_requested_at = now(), recheck_requested_by = p_actor where id = p_order;
  perform public.audit(p_actor, 'order.recheck_request', p_order::text, jsonb_build_object('provider', v_order.provider, 'state', v_order.state));
end; $$;

revoke execute on function public.admin_request_order_recheck(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.rate_limit_hit(text, integer, integer) from public, anon, authenticated;
revoke execute on function public.admin_resolve_order_review(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.admin_requeue_billing_event(uuid, text, text, text) from public, anon, authenticated;
