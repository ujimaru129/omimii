-- Phase2 P2-3: new-release notifications for 推し (ADR-0019).
--
-- Explicit opt-in twice: notification_prefs.enabled (account, default off) AND follows.notify (per cast,
-- default off). Quiet hours always exist; a delivery due inside them is scheduled for when they end.
-- Publishing a product records one event (once per product, ever); a scheduled worker fans it out to
-- followers and sends one grouped push per user. Behind FEATURE_NOTIFICATIONS (checked by the API and
-- the worker). Tokens and preferences are personal data: deleted with the account.

create table public.push_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  token text not null unique check (token ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$'),
  platform text not null check (platform in ('ios','android')),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  disabled_at timestamptz,
  disabled_reason text
);
create index push_devices_user on public.push_devices(user_id) where disabled_at is null;

create table public.notification_prefs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  quiet_start time not null default '22:00',
  quiet_end time not null default '08:00',
  time_zone text not null default 'Asia/Tokyo',
  show_details boolean not null default false,
  last_sent_at timestamptz,
  updated_at timestamptz not null default now(),
  check (quiet_start <> quiet_end)
);

create table public.notification_events (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('new_release')),
  product_id uuid not null references public.products(id),
  cast_id uuid not null references public.casts(id),
  state text not null default 'pending' check (state in ('pending','fanned_out','skipped')),
  reason text,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (kind, product_id)
);
create index notification_events_pending on public.notification_events(created_at) where state = 'pending';

create table public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.notification_events(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  state text not null default 'queued' check (state in ('queued','sending','sent','failed','cancelled','unknown')),
  reason text,
  scheduled_at timestamptz not null,
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (user_id, event_id)
);
create index notification_deliveries_due on public.notification_deliveries(scheduled_at) where state = 'queued';
create index notification_deliveries_user on public.notification_deliveries(user_id);

-- Expo push tickets, kept until the receipt is checked (DeviceNotRegistered disables the device).
create table public.push_tickets (
  id text primary key,
  device_id uuid not null references public.push_devices(id) on delete cascade,
  created_at timestamptz not null default now(),
  checked_at timestamptz,
  error text
);
create index push_tickets_unchecked on public.push_tickets(created_at) where checked_at is null;

-- Publishing sets published_at once (coalesce in publish_product); re-publishing after a delist keeps
-- it, so a product notifies at most once. (The dev seed publishes by update too: its events reach
-- followers only if the feature is on within the window, which is what local testing wants.)
create function public.notification_on_publish() returns trigger
language plpgsql set search_path = public as $$
begin
  if old.published_at is null and new.published_at is not null then
    insert into public.notification_events(kind, product_id, cast_id)
    values ('new_release', new.id, new.cast_id) on conflict (kind, product_id) do nothing;
  end if;
  return new;
end; $$;
create trigger products_notify after update of published_at on public.products
  for each row execute function public.notification_on_publish();

-- First instant at or after p_at that is outside the quiet hours [start, end) in p_tz.
-- start > end wraps midnight (22:00–08:00). Local times are computed in the zone, so DST is honoured.
create function public.notification_next_allowed(p_at timestamptz, p_start time, p_end time, p_tz text)
returns timestamptz language plpgsql stable set search_path = public as $$
declare v_local timestamp := p_at at time zone p_tz; v_t time := v_local::time;
begin
  if p_start = p_end then return p_at; end if;
  if p_start < p_end then
    if v_t >= p_start and v_t < p_end then return (v_local::date + p_end) at time zone p_tz; end if;
  else
    if v_t >= p_start then return (v_local::date + 1 + p_end) at time zone p_tz; end if;
    if v_t < p_end then return (v_local::date + p_end) at time zone p_tz; end if;
  end if;
  return p_at;
end; $$;

-- Earliest time a push may go to this user: after the minimum interval since the last push, outside
-- quiet hours. NULL prefs never reach this (deliveries are only created for enabled prefs).
create function public.notification_due_at(p_user uuid, p_at timestamptz)
returns timestamptz language sql stable set search_path = public as $$
  select public.notification_next_allowed(
           greatest(p_at, coalesce(np.last_sent_at + interval '60 minutes', p_at)),
           np.quiet_start, np.quiet_end, np.time_zone)
    from public.notification_prefs np where np.user_id = p_user;
$$;

-- Whether a delivery may still go out: the user still wants it and the product is still on sale.
create function public.notification_wanted(p_user uuid, p_event uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.notification_events e
      join public.follows f on f.cast_id = e.cast_id and f.user_id = p_user and f.notify
      join public.notification_prefs np on np.user_id = p_user and np.enabled
     where e.id = p_event
       and public.product_on_sale(e.product_id)
       and exists (select 1 from public.push_devices d where d.user_id = p_user and d.disabled_at is null));
$$;

-- Fan-out of pending events. An event waits while its product is not on sale yet (sale_starts_at in
-- the future) and is skipped once the window has passed, so enabling the feature never sends a pile
-- of old releases. Returns the number of deliveries created.
create function public.notifications_fanout(p_now timestamptz, p_window_hours int)
returns int language plpgsql set search_path = public as $$
declare v_e record; v_n int := 0; v_c int;
begin
  update public.notification_events e set state = 'skipped', reason = 'expired', processed_at = p_now
    from public.products p
   where p.id = e.product_id and e.state = 'pending'
     and greatest(e.created_at, coalesce(p.sale_starts_at, e.created_at)) < p_now - make_interval(hours => p_window_hours);
  for v_e in
    select e.id, e.cast_id from public.notification_events e
     where e.state = 'pending' and public.product_on_sale(e.product_id)
     order by e.created_at for update of e skip locked
  loop
    insert into public.notification_deliveries(event_id, user_id, scheduled_at)
    select v_e.id, f.user_id, public.notification_due_at(f.user_id, p_now)
      from public.follows f
      join public.notification_prefs np on np.user_id = f.user_id and np.enabled
     where f.cast_id = v_e.cast_id and f.notify
       and exists (select 1 from public.push_devices d where d.user_id = f.user_id and d.disabled_at is null)
    on conflict (user_id, event_id) do nothing;
    get diagnostics v_c = row_count;
    v_n := v_n + v_c;
    update public.notification_events set state = 'fanned_out', processed_at = p_now where id = v_e.id;
  end loop;
  return v_n;
end; $$;

-- Claims due deliveries for up to p_users users and marks them 'sending' (at most once: a worker that
-- dies leaves them 'sending', and they become 'unknown' instead of being sent twice). Before claiming:
-- deliveries the user no longer wants are cancelled, stale ones expire, and ones that are now inside
-- the user's quiet hours or minimum interval are moved to when they are allowed.
create function public.notifications_claim(p_now timestamptz, p_users int, p_window_hours int)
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

-- Same as 20261219000100_playlists.sql, plus push devices (tickets cascade), notification preferences
-- and deliveries.
create or replace function public.begin_account_deletion(p_user uuid)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  insert into public.account_deletions(user_id, orders_retained)
  values (p_user, (select count(*) from public.orders where user_id = p_user))
  returning id into v_id;
  delete from public.follows where user_id = p_user;
  delete from public.playback_progress where user_id = p_user;
  delete from public.playlists where user_id = p_user;
  delete from public.push_devices where user_id = p_user;
  delete from public.notification_deliveries where user_id = p_user;
  delete from public.notification_prefs where user_id = p_user;
  update public.device_licenses set revoked_at = now() where user_id = p_user and revoked_at is null;
  delete from public.profiles where id = p_user;
  return v_id;
end; $$;

alter table public.push_devices enable row level security;
alter table public.push_devices force row level security;
alter table public.notification_prefs enable row level security;
alter table public.notification_prefs force row level security;
alter table public.notification_events enable row level security;
alter table public.notification_events force row level security;
alter table public.notification_deliveries enable row level security;
alter table public.notification_deliveries force row level security;
alter table public.push_tickets enable row level security;
alter table public.push_tickets force row level security;
revoke all on public.push_devices, public.notification_prefs, public.notification_events,
              public.notification_deliveries, public.push_tickets from public, anon, authenticated;
revoke execute on function public.notification_on_publish() from public, anon, authenticated;
revoke execute on function public.notification_next_allowed(timestamptz, time, time, text) from public, anon, authenticated;
revoke execute on function public.notification_due_at(uuid, timestamptz) from public, anon, authenticated;
revoke execute on function public.notification_wanted(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.notifications_fanout(timestamptz, int) from public, anon, authenticated;
revoke execute on function public.notifications_claim(timestamptz, int, int) from public, anon, authenticated;
revoke execute on function public.begin_account_deletion(uuid) from public, anon, authenticated;
