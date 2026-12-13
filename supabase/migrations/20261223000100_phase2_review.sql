-- Phase2 wrap-up review fixes (docs/progress.md "Phase2 のまとめ").
--
-- 1. Royalty adjustments: before the first close, an adjustment for an old month (e.g. 2020-01) used to
--    move royalty_first_open_month back to that month, forcing every month since then to be closed one
--    by one. ADR-0017 §7 allows adjustments only for the next month to close or later.
-- 2. Notifications: a user who still has a delivery in flight ('sending', another worker run) is not
--    claimed again, so overlapping cron runs cannot break the 60-minute gap (ADR-0019 §5).

create or replace function public.admin_add_royalty_adjustment(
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
  if p_month < public.royalty_first_open_month(p_env) then
    raise exception 'invalid_input: % is before the next month to close (%)', to_char(p_month, 'YYYY-MM'),
      to_char(public.royalty_first_open_month(p_env), 'YYYY-MM') using errcode = 'P0001';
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

create or replace function public.notifications_claim(p_now timestamptz, p_users int, p_window_hours int)
returns table(delivery_id uuid, user_id uuid, product_id uuid, product_title text, cast_name text, show_details boolean)
language plpgsql set search_path = public as $$
begin
  update public.notification_deliveries d set state = 'unknown', reason = 'worker_lost', updated_at = p_now
   where d.state = 'sending' and d.updated_at < p_now - interval '30 minutes';
  update public.notification_deliveries d set state = 'cancelled', reason = 'expired', updated_at = p_now
   where d.state = 'queued' and d.created_at < p_now - make_interval(hours => p_window_hours);
  update public.notification_deliveries d set state = 'cancelled', reason = 'not_wanted', updated_at = p_now
   where d.state = 'queued' and d.scheduled_at <= p_now and not public.notification_wanted(d.user_id, d.event_id);
  update public.notification_deliveries d set scheduled_at = public.notification_due_at(d.user_id, p_now), updated_at = p_now
   where d.state = 'queued' and d.scheduled_at <= p_now and public.notification_due_at(d.user_id, p_now) > p_now;

  return query
  with users as (
    select d.user_id from public.notification_deliveries d
     where d.state = 'queued' and d.scheduled_at <= p_now
       and not exists (select 1 from public.notification_deliveries s where s.user_id = d.user_id and s.state = 'sending')
     group by d.user_id order by min(d.scheduled_at) limit p_users
  ), claimed as (
    update public.notification_deliveries d
       set state = 'sending', attempts = d.attempts + 1, updated_at = p_now
     where d.id in (select x.id from public.notification_deliveries x
                     where x.user_id in (select u.user_id from users u) and x.state = 'queued' and x.scheduled_at <= p_now
                     for update skip locked)
    returning d.id, d.user_id, d.event_id
  )
  select c.id, c.user_id, p.id, p.title, ca.name, np.show_details
    from claimed c
    join public.notification_events e on e.id = c.event_id
    join public.products p on p.id = e.product_id
    join public.casts ca on ca.id = p.cast_id
    join public.notification_prefs np on np.user_id = c.user_id
   order by c.user_id, e.created_at;
end; $$;

revoke execute on function public.admin_add_royalty_adjustment(uuid, text, date, uuid, uuid, bigint, text) from public, anon, authenticated;
revoke execute on function public.notifications_claim(timestamptz, int, int) from public, anon, authenticated;
