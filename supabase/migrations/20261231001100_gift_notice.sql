-- Gifts: tell the buyer when the gift was received or sent back (ADR-0032 §8, ADR-0019).
--
-- The same opt-in as the shop's shipped notices: the account switch (notification_prefs.enabled, off by
-- default), an active push device, and its own switch (gift_updates, on by default). Quiet hours are
-- kept; the 60-minute gap between new-release pushes is not applied (one notice per event).
-- A notice is queued only if the buyer wants it at that moment, re-checked before sending (the gift must
-- still be in that state: a refund after the claim cancels it), sent at most once (sending → unknown
-- when a worker is lost, never resent) and dropped after 72 hours. The lock screen names the work only
-- when the buyer asked for details (show_details); nothing about the recipient is ever sent (no name,
-- no e-mail address), and the payload carries no link (the app has no gift screen: ADR-0032 §1).

alter table public.notification_prefs add column gift_updates boolean not null default true;

create table public.gift_notifications (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('claimed','returned')),
  state text not null default 'queued' check (state in ('queued','sending','sent','failed','cancelled','unknown')),
  reason text,
  scheduled_at timestamptz not null default now(),
  attempts int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (order_id, kind)
);
create index gift_notifications_due on public.gift_notifications(scheduled_at) where state = 'queued';
create index gift_notifications_user on public.gift_notifications(user_id);

-- Whether a notice of this kind may (still) go to this user: they bought the gift, it is still in that
-- state, they want gift notices, and they have a device.
create function public.gift_notice_wanted(p_user uuid, p_order uuid, p_kind text)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.gifts g
      join public.notification_prefs np on np.user_id = p_user and np.enabled and np.gift_updates
     where g.order_id = p_order and g.buyer_id = p_user
       and public.gift_state(p_order) = p_kind
       and exists (select 1 from public.push_devices d where d.user_id = p_user and d.disabled_at is null));
$$;

-- Queued on the claim and on the send-back only (each happens at most once per gift).
create function public.gifts_notice() returns trigger
language plpgsql set search_path = public as $$
declare
  v_kind text;
begin
  if new.claimed_at is not null and old.claimed_at is null then v_kind := 'claimed';
  elsif new.returned_at is not null and old.returned_at is null then v_kind := 'returned';
  else return new;
  end if;
  if new.buyer_id is not null and public.gift_notice_wanted(new.buyer_id, new.order_id, v_kind) then
    insert into public.gift_notifications(order_id, user_id, kind) values (new.order_id, new.buyer_id, v_kind)
    on conflict (order_id, kind) do nothing;
  end if;
  return new;
end; $$;
create trigger gifts_notice after update of claimed_at, returned_at on public.gifts
  for each row execute function public.gifts_notice();

-- Claims due notices (marks them 'sending'). Before claiming: lost ones become 'unknown', stale ones and
-- ones no longer wanted are cancelled, ones now inside the user's quiet hours move to when they end.
create function public.gift_notices_claim(p_now timestamptz, p_limit int, p_window_hours int)
returns table(notice_id uuid, user_id uuid, order_id uuid, kind text, product_title text, show_details boolean)
language plpgsql set search_path = public as $$
begin
  update public.gift_notifications n set state = 'unknown', reason = 'worker_lost', updated_at = p_now
   where n.state = 'sending' and n.updated_at < p_now - interval '30 minutes';
  update public.gift_notifications n set state = 'cancelled', reason = 'expired', updated_at = p_now
   where n.state = 'queued' and n.created_at < p_now - make_interval(hours => p_window_hours);
  update public.gift_notifications n set state = 'cancelled', reason = 'not_wanted', updated_at = p_now
   where n.state = 'queued' and n.scheduled_at <= p_now and not public.gift_notice_wanted(n.user_id, n.order_id, n.kind);
  update public.gift_notifications n
     set scheduled_at = public.notification_next_allowed(p_now, np.quiet_start, np.quiet_end, np.time_zone), updated_at = p_now
    from public.notification_prefs np
   where np.user_id = n.user_id and n.state = 'queued' and n.scheduled_at <= p_now
     and public.notification_next_allowed(p_now, np.quiet_start, np.quiet_end, np.time_zone) > p_now;

  return query
  with claimed as (
    update public.gift_notifications n
       set state = 'sending', attempts = n.attempts + 1, updated_at = p_now
     where n.id in (select x.id from public.gift_notifications x
                     where x.state = 'queued' and x.scheduled_at <= p_now
                     order by x.scheduled_at limit p_limit
                     for update skip locked)
    returning n.id, n.user_id, n.order_id, n.kind, n.created_at
  )
  select c.id, c.user_id, c.order_id, c.kind, p.title, np.show_details
    from claimed c
    join public.orders o on o.id = c.order_id
    join public.products p on p.id = o.product_id
    join public.notification_prefs np on np.user_id = c.user_id
   order by c.user_id, c.created_at;
end; $$;

-- Account deletion (begin_account_deletion records the request): pending and past notices go with it.
create function public.gift_notifications_on_account_deletion() returns trigger
language plpgsql set search_path = public as $$
begin
  delete from public.gift_notifications where user_id = new.user_id;
  return new;
end; $$;
create trigger account_deletions_gift_notifications after insert on public.account_deletions
  for each row execute function public.gift_notifications_on_account_deletion();

alter table public.gift_notifications enable row level security;
alter table public.gift_notifications force row level security;
revoke all on public.gift_notifications from public, anon, authenticated;
revoke execute on function public.gift_notice_wanted(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.gifts_notice() from public, anon, authenticated;
revoke execute on function public.gift_notices_claim(timestamptz, int, int) from public, anon, authenticated;
revoke execute on function public.gift_notifications_on_account_deletion() from public, anon, authenticated;
