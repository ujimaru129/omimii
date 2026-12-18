-- E-mail notices (ADR-0033, FEATURE_EMAIL_NOTICES, default off).
--
-- Service e-mails about the user's own orders, for people the app's push does not reach (Web-only
-- buyers, notifications off, no device): "your gift was received / sent back" (ADR-0032) and "your goods
-- have shipped" (ADR-0031 §7). Not advertising: nothing else is ever sent from here.
--
-- Queued when the event happens (if the user has an address and has not turned e-mails off) and sent
-- after a short delay. Before sending it is checked again: the event must still hold (not refunded etc.)
-- and the push for the same event must not have gone out (push first; while the push is still waiting
-- the e-mail waits too, and it goes only when there is no push or the push failed). At most once (sending → unknown when a worker is lost), dropped after 72 hours. The
-- address is read from auth.users when sending; it is never copied into this queue.

create table public.email_prefs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  -- Order / gift notices by e-mail. On unless the user turns it off.
  updates boolean not null default true,
  updated_at timestamptz not null default now()
);

create table public.email_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('gift_claimed','gift_returned','shop_shipped')),
  -- orders.id for gift kinds, shop_orders.id for shop_shipped (no FK: two tables).
  ref_id uuid not null,
  state text not null default 'queued' check (state in ('queued','sending','sent','failed','cancelled','unknown')),
  reason text,
  scheduled_at timestamptz not null default now(),
  attempts int not null default 0,
  provider_id text check (provider_id is null or char_length(provider_id) <= 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (kind, ref_id)
);
create index email_notifications_due on public.email_notifications(scheduled_at) where state = 'queued';
create index email_notifications_user on public.email_notifications(user_id);

-- The user wants order e-mails and has an address to send them to.
create function public.email_updates_wanted(p_user uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from auth.users u where u.id = p_user and u.email is not null and u.email <> '')
     and coalesce((select p.updates from public.email_prefs p where p.user_id = p_user), true);
$$;

-- The event still holds for this user (a refund, a cancel or a new owner makes it moot).
create function public.email_event_holds(p_user uuid, p_kind text, p_ref uuid)
returns boolean language sql stable set search_path = public as $$
  select case p_kind
    when 'gift_claimed' then exists (select 1 from public.gifts g where g.order_id = p_ref and g.buyer_id = p_user and public.gift_state(p_ref) = 'claimed')
    when 'gift_returned' then exists (select 1 from public.gifts g where g.order_id = p_ref and g.buyer_id = p_user and public.gift_state(p_ref) = 'returned')
    when 'shop_shipped' then exists (select 1 from public.shop_orders o where o.id = p_ref and o.user_id = p_user
                                       and o.fulfilment = 'shipped' and o.state in ('paid','partially_refunded'))
    else false end;
$$;

-- The push for the same event: 'done' (sent, or maybe sent), 'pending' (queued or being sent) or
-- 'none' (no push, or it failed / was cancelled).
create function public.email_event_push(p_kind text, p_ref uuid)
returns text language sql stable set search_path = public as $$
  with s as (
    select n.state from public.gift_notifications n
     where p_kind in ('gift_claimed','gift_returned') and n.order_id = p_ref
       and n.kind = case p_kind when 'gift_claimed' then 'claimed' else 'returned' end
    union all
    select n.state from public.shop_notifications n
     where p_kind = 'shop_shipped' and n.order_id = p_ref and n.kind = 'shipped'
  )
  select case when exists (select 1 from s where state in ('sent','unknown')) then 'done'
              when exists (select 1 from s where state in ('queued','sending')) then 'pending'
              else 'none' end;
$$;

create function public.email_notice_enqueue(p_user uuid, p_kind text, p_ref uuid)
returns void language plpgsql set search_path = public as $$
begin
  if p_user is null or not public.email_updates_wanted(p_user) then return; end if;
  -- The delay lets the push go first (the push worker runs every 5 minutes).
  insert into public.email_notifications(user_id, kind, ref_id, scheduled_at)
  values (p_user, p_kind, p_ref, now() + interval '10 minutes')
  on conflict (kind, ref_id) do nothing;
end; $$;

create function public.gifts_email_notice() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.claimed_at is not null and old.claimed_at is null then
    perform public.email_notice_enqueue(new.buyer_id, 'gift_claimed', new.order_id);
  elsif new.returned_at is not null and old.returned_at is null then
    perform public.email_notice_enqueue(new.buyer_id, 'gift_returned', new.order_id);
  end if;
  return new;
end; $$;
create trigger gifts_email_notice after update of claimed_at, returned_at on public.gifts
  for each row execute function public.gifts_email_notice();

create function public.shop_orders_email_notice() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.fulfilment = 'shipped' and old.fulfilment is distinct from 'shipped' then
    perform public.email_notice_enqueue(new.user_id, 'shop_shipped', new.id);
  end if;
  return new;
end; $$;
create trigger shop_orders_email_notice after update of fulfilment on public.shop_orders
  for each row execute function public.shop_orders_email_notice();

-- Claims due e-mails (marks them 'sending') and returns what the worker needs to write them, including
-- the address. Before claiming: lost ones become 'unknown', stale ones and ones no longer wanted or
-- already pushed are cancelled, and ones whose push is still waiting (quiet hours) wait with it.
create function public.email_notices_claim(p_now timestamptz, p_limit int, p_window_hours int)
returns table(notice_id uuid, user_id uuid, email text, kind text, ref_id uuid, title text)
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
   where n.state = 'queued' and n.scheduled_at <= p_now and public.email_event_push(n.kind, n.ref_id) = 'done';
  update public.email_notifications n set scheduled_at = p_now + interval '10 minutes', updated_at = p_now
   where n.state = 'queued' and n.scheduled_at <= p_now and public.email_event_push(n.kind, n.ref_id) = 'pending';

  return query
  with claimed as (
    update public.email_notifications n
       set state = 'sending', attempts = n.attempts + 1, updated_at = p_now
     where n.id in (select x.id from public.email_notifications x
                     where x.state = 'queued' and x.scheduled_at <= p_now
                     order by x.scheduled_at limit p_limit
                     for update skip locked)
    returning n.id, n.user_id, n.kind, n.ref_id, n.created_at
  )
  select c.id, c.user_id, u.email::text, c.kind, c.ref_id,
         coalesce((select p.title from public.orders o join public.products p on p.id = o.product_id where o.id = c.ref_id and c.kind <> 'shop_shipped'),
                  (select i.title from public.shop_orders o join public.shop_items i on i.id = o.item_id where o.id = c.ref_id and c.kind = 'shop_shipped'),
                  '')
    from claimed c
    join auth.users u on u.id = c.user_id
   order by c.user_id, c.created_at;
end; $$;

-- Account deletion: pending and past e-mails and the setting go with it.
create function public.email_notifications_on_account_deletion() returns trigger
language plpgsql set search_path = public as $$
begin
  delete from public.email_notifications where user_id = new.user_id;
  delete from public.email_prefs where user_id = new.user_id;
  return new;
end; $$;
create trigger account_deletions_email_notifications after insert on public.account_deletions
  for each row execute function public.email_notifications_on_account_deletion();

alter table public.email_prefs enable row level security;
alter table public.email_prefs force row level security;
alter table public.email_notifications enable row level security;
alter table public.email_notifications force row level security;
revoke all on public.email_prefs from public, anon, authenticated;
revoke all on public.email_notifications from public, anon, authenticated;
revoke execute on function public.email_updates_wanted(uuid) from public, anon, authenticated;
revoke execute on function public.email_event_holds(uuid, text, uuid) from public, anon, authenticated;
revoke execute on function public.email_event_push(text, uuid) from public, anon, authenticated;
revoke execute on function public.email_notice_enqueue(uuid, text, uuid) from public, anon, authenticated;
revoke execute on function public.gifts_email_notice() from public, anon, authenticated;
revoke execute on function public.shop_orders_email_notice() from public, anon, authenticated;
revoke execute on function public.email_notices_claim(timestamptz, int, int) from public, anon, authenticated;
revoke execute on function public.email_notifications_on_account_deletion() from public, anon, authenticated;
