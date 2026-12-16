-- Offline purchase bonuses (ADR-0027, open-questions B30). The app may keep the voice and video
-- bonuses of a product it owns on the device, in its private storage, while it holds a signed
-- license renewed online like audio downloads (ADR-0007) and photobooks (ADR-0026): 7 days, bound to
-- user + device + product, at most 5 devices per account counted across audio, photobooks and
-- bonuses. Refunds and cancellations revoke the licenses; the next renewal fails (403) and the app
-- deletes the files. One license covers every bonus of the product; a bonus that is blocked later is
-- removed by the app when it next reads the list online (at least once a day).

create table public.bonus_licenses (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  product_id uuid not null references public.products(id),
  device_id text not null check (char_length(device_id) between 8 and 128),
  environment text not null check (environment in ('sandbox','production')),
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  check (expires_at > issued_at)
);
create index bonus_licenses_lookup on public.bonus_licenses(user_id, product_id, device_id);
alter table public.bonus_licenses enable row level security;
alter table public.bonus_licenses force row level security;

-- Replaces the version in 20261229000100_photobook_offline.sql: devices holding a live license of
-- any kind (audio, photobook, bonus), other than p_device.
create or replace function public.other_licensed_devices(p_user uuid, p_device text)
returns int language sql stable set search_path = public as $$
  select count(*)::int from (
    select device_id from public.device_licenses
     where user_id = p_user and revoked_at is null and expires_at > now() and device_id <> p_device
    union
    select device_id from public.photobook_licenses
     where user_id = p_user and revoked_at is null and expires_at > now() and device_id <> p_device
    union
    select device_id from public.bonus_licenses
     where user_id = p_user and revoked_at is null and expires_at > now() and device_id <> p_device) d;
$$;

create function public.issue_bonus_license(
  p_user uuid, p_product uuid, p_device text, p_environment text, p_ttl interval)
returns table(license_id uuid, expires_at timestamptz, issued_at timestamptz)
language plpgsql set search_path = public as $$
declare v_id uuid; v_iat timestamptz := now(); v_exp timestamptz;
begin
  if not public.has_bonus_access(p_user, p_product, p_environment) then
    raise exception 'forbidden: no entitlement' using errcode = 'P0001';
  end if;
  -- Only voice and video are kept offline; a product without any has nothing to license.
  if not exists (select 1 from public.bonus_items b
                  where b.product_id = p_product and b.kind in ('audio','video')
                    and b.state = 'ready' and b.approved and not b.blocked) then
    raise exception 'not_ready: no bonus to keep offline' using errcode = 'P0001';
  end if;
  if public.other_licensed_devices(p_user, p_device) >= 5 then
    raise exception 'device_limit: too many devices' using errcode = 'P0001';
  end if;
  v_exp := v_iat + p_ttl;
  update public.bonus_licenses bl set revoked_at = now()
   where bl.user_id = p_user and bl.product_id = p_product and bl.device_id = p_device and bl.revoked_at is null;
  insert into public.bonus_licenses(user_id, product_id, device_id, environment, issued_at, expires_at)
  values (p_user, p_product, p_device, p_environment, v_iat, v_exp) returning id into v_id;
  return query select v_id, v_exp, v_iat;
end; $$;

-- A refunded / cancelled order closes the product's bonus licenses unless another paid order of the
-- same product still gives access (the refunded order no longer counts: has_bonus_access only looks
-- at paid / partially refunded orders). Renewal checks access anyway; this keeps the device count
-- and the audit honest. Never re-opens anything.
create function public.revoke_bonus_licenses_on_refund()
returns trigger language plpgsql set search_path = public as $$
begin
  if NEW.state in ('refunded','revoked') and OLD.state is distinct from NEW.state and NEW.user_id is not null
     and not public.has_bonus_access(NEW.user_id, NEW.product_id, NEW.environment) then
    update public.bonus_licenses set revoked_at = now()
     where user_id = NEW.user_id and product_id = NEW.product_id and environment = NEW.environment and revoked_at is null;
  end if;
  return NEW;
end; $$;
create trigger orders_revoke_bonus_licenses after update of state on public.orders
  for each row execute function public.revoke_bonus_licenses_on_refund();

-- ---------------------------------------------------------------- account deletion
-- Replaces the version in 20261229000100_photobook_offline.sql: also revokes bonus licenses.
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
  update public.photobook_licenses set revoked_at = now() where user_id = p_user and revoked_at is null;
  update public.bonus_licenses set revoked_at = now() where user_id = p_user and revoked_at is null;
  update public.file_downloads set user_id = null where user_id = p_user;
  delete from public.profiles where id = p_user;
  return v_id;
end; $$;

-- ---------------------------------------------------------------- privileges (service role only)
revoke all on table public.bonus_licenses from public, anon, authenticated;
revoke execute on function public.other_licensed_devices(uuid, text) from public, anon, authenticated;
revoke execute on function public.issue_bonus_license(uuid, uuid, text, text, interval) from public, anon, authenticated;
revoke execute on function public.revoke_bonus_licenses_on_refund() from public, anon, authenticated;
revoke execute on function public.begin_account_deletion(uuid) from public, anon, authenticated;
