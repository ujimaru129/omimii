-- Shop: "your order has shipped" push (ADR-0031 §7, ADR-0019).
--
-- Same opt-in as new-release notifications: the account switch (notification_prefs.enabled, off by
-- default) and an active push device; plus its own switch (shop_updates, on by default, so turning
-- notifications on is enough). Quiet hours are kept; the 60-minute gap between new-release pushes is
-- not applied (one notice per shipment, sent by staff action, not a burst).
-- A notice is queued only if the buyer wants it at the moment of shipping (nothing is kept for users
-- who would never get it), re-checked before sending, sent at most once (sending → unknown when a
-- worker is lost, never resent) and dropped after 72 hours. Lock screen text names the item only when
-- the user asked for details (show_details); the payload carries the order route, never the address.

alter table public.notification_prefs add column shop_updates boolean not null default true;

create table public.shop_notifications (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.shop_orders(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('shipped')),
  state text not null default 'queued' check (state in ('queued','sending','sent','failed','cancelled','unknown')),
  reason text,
  scheduled_at timestamptz not null default now(),
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (order_id, kind)
);
create index shop_notifications_due on public.shop_notifications(scheduled_at) where state = 'queued';
create index shop_notifications_user on public.shop_notifications(user_id);

-- Whether a shipped notice may (still) go to this user: the order is theirs, shipped and not refunded,
-- they want shop notices, and they have a device.
create function public.shop_notice_wanted(p_user uuid, p_order uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.shop_orders o
      join public.notification_prefs np on np.user_id = p_user and np.enabled and np.shop_updates
     where o.id = p_order and o.user_id = p_user and o.fulfilment = 'shipped'
       and o.state in ('paid','partially_refunded')
       and exists (select 1 from public.push_devices d where d.user_id = p_user and d.disabled_at is null));
$$;

-- Queued on the transition to shipped only: editing the tracking number later sends nothing, and the
-- unique key keeps one notice per order even if an order were ever shipped twice.
create function public.shop_orders_ship_notice() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.fulfilment = 'shipped' and old.fulfilment is distinct from 'shipped' and new.user_id is not null
     and public.shop_notice_wanted(new.user_id, new.id) then
    insert into public.shop_notifications(order_id, user_id, kind) values (new.id, new.user_id, 'shipped')
    on conflict (order_id, kind) do nothing;
  end if;
  return new;
end; $$;
create trigger shop_orders_ship_notice after update of fulfilment on public.shop_orders
  for each row execute function public.shop_orders_ship_notice();

-- Claims due notices (marks them 'sending'). Before claiming: lost ones become 'unknown', stale ones and
-- ones no longer wanted are cancelled, ones now inside the user's quiet hours move to when they end.
create function public.shop_notices_claim(p_now timestamptz, p_limit int, p_window_hours int)
returns table(notice_id uuid, user_id uuid, order_id uuid, item_title text, show_details boolean)
language plpgsql set search_path = public as $$
begin
  update public.shop_notifications n set state = 'unknown', reason = 'worker_lost', updated_at = p_now
   where n.state = 'sending' and n.updated_at < p_now - interval '30 minutes';
  update public.shop_notifications n set state = 'cancelled', reason = 'expired', updated_at = p_now
   where n.state = 'queued' and n.created_at < p_now - make_interval(hours => p_window_hours);
  update public.shop_notifications n set state = 'cancelled', reason = 'not_wanted', updated_at = p_now
   where n.state = 'queued' and n.scheduled_at <= p_now and not public.shop_notice_wanted(n.user_id, n.order_id);
  update public.shop_notifications n
     set scheduled_at = public.notification_next_allowed(p_now, np.quiet_start, np.quiet_end, np.time_zone), updated_at = p_now
    from public.notification_prefs np
   where np.user_id = n.user_id and n.state = 'queued' and n.scheduled_at <= p_now
     and public.notification_next_allowed(p_now, np.quiet_start, np.quiet_end, np.time_zone) > p_now;

  return query
  with claimed as (
    update public.shop_notifications n
       set state = 'sending', attempts = n.attempts + 1, updated_at = p_now
     where n.id in (select x.id from public.shop_notifications x
                     where x.state = 'queued' and x.scheduled_at <= p_now
                     order by x.scheduled_at limit p_limit
                     for update skip locked)
    returning n.id, n.user_id, n.order_id
  )
  select c.id, c.user_id, c.order_id, i.title, np.show_details
    from claimed c
    join public.shop_orders o on o.id = c.order_id
    join public.shop_items i on i.id = o.item_id
    join public.notification_prefs np on np.user_id = c.user_id
   order by c.user_id, o.shipped_at;
end; $$;

-- Account deletion (begin_account_deletion records the request): pending and past notices go with it.
create function public.shop_notifications_on_account_deletion() returns trigger
language plpgsql set search_path = public as $$
begin
  delete from public.shop_notifications where user_id = new.user_id;
  return new;
end; $$;
create trigger account_deletions_shop_notifications after insert on public.account_deletions
  for each row execute function public.shop_notifications_on_account_deletion();

alter table public.shop_notifications enable row level security;
alter table public.shop_notifications force row level security;
revoke all on public.shop_notifications from public, anon, authenticated;
revoke execute on function public.shop_notice_wanted(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.shop_orders_ship_notice() from public, anon, authenticated;
revoke execute on function public.shop_notices_claim(timestamptz, int, int) from public, anon, authenticated;
revoke execute on function public.shop_notifications_on_account_deletion() from public, anon, authenticated;
