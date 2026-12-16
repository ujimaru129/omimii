-- Offline photobooks (ADR-0026, open-questions B28). The app may keep a photobook's watermarked
-- copies on the device, encrypted, while it holds a signed license that is renewed online like the
-- audio downloads (ADR-0007): 7 days, bound to user + device + photobook, at most 5 devices per
-- account counted across audio and photobooks. Refunds and cancellations revoke the licenses; the
-- next renewal fails and the app deletes the files.

create table public.photobook_licenses (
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
create index photobook_licenses_lookup on public.photobook_licenses(user_id, product_id, device_id);
alter table public.photobook_licenses enable row level security;
alter table public.photobook_licenses force row level security;

-- Devices holding a live license (audio or photobook), other than p_device.
create function public.other_licensed_devices(p_user uuid, p_device text)
returns int language sql stable set search_path = public as $$
  select count(*)::int from (
    select device_id from public.device_licenses
     where user_id = p_user and revoked_at is null and expires_at > now() and device_id <> p_device
    union
    select device_id from public.photobook_licenses
     where user_id = p_user and revoked_at is null and expires_at > now() and device_id <> p_device) d;
$$;

create function public.issue_photobook_license(
  p_user uuid, p_product uuid, p_device text, p_environment text, p_ttl interval)
returns table(license_id uuid, expires_at timestamptz, issued_at timestamptz)
language plpgsql set search_path = public as $$
declare v_order uuid; v_state text; v_id uuid; v_iat timestamptz := now(); v_exp timestamptz;
begin
  if not public.has_photobook_access(p_user, p_product, p_environment) then
    raise exception 'forbidden: no entitlement' using errcode = 'P0001';
  end if;
  -- Only the buyer's watermarked copies go to the device (ADR-0021), so they must exist first.
  select o.id into v_order from public.orders o
   where o.user_id = p_user and o.product_id = p_product and o.environment = p_environment
     and o.state in ('paid','partially_refunded') order by o.paid_at nulls last, o.created_at limit 1;
  select m.state into v_state from public.photobook_marks m where m.order_id = v_order;
  if v_state is distinct from 'ready' then
    raise exception 'not_ready: photobook copies are not ready' using errcode = 'P0001';
  end if;
  if public.other_licensed_devices(p_user, p_device) >= 5 then
    raise exception 'device_limit: too many devices' using errcode = 'P0001';
  end if;
  v_exp := v_iat + p_ttl;
  update public.photobook_licenses pl set revoked_at = now()
   where pl.user_id = p_user and pl.product_id = p_product and pl.device_id = p_device and pl.revoked_at is null;
  insert into public.photobook_licenses(user_id, product_id, device_id, environment, issued_at, expires_at)
  values (p_user, p_product, p_device, p_environment, v_iat, v_exp) returning id into v_id;
  return query select v_id, v_exp, v_iat;
end; $$;

-- Replaces the version in 20261210000200_commerce.sql: the device limit also counts devices that
-- only hold photobooks. Otherwise unchanged.
create or replace function public.issue_device_license(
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
  if public.other_licensed_devices(p_user, p_device) >= 5 then
    raise exception 'device_limit: too many devices' using errcode = 'P0001';
  end if;
  v_exp := v_iat + p_ttl;
  update public.device_licenses dl set revoked_at = now()
   where dl.user_id = p_user and dl.track_id = p_track and dl.device_id = p_device and dl.revoked_at is null;
  insert into public.device_licenses(user_id, track_id, device_id, asset_id, environment, issued_at, expires_at)
  values (p_user, p_track, p_device, v_asset.id, p_environment, v_iat, v_exp) returning id into v_id;
  return query select v_id, v_asset.id, v_asset.version, v_exp, v_iat;
end; $$;

-- A refunded / cancelled order closes the photobook's offline licenses unless another paid order of
-- the same photobook still gives access. (Renewal checks access anyway; this keeps the device count
-- and the audit honest.) Never re-opens anything.
create function public.revoke_photobook_licenses_on_refund()
returns trigger language plpgsql set search_path = public as $$
begin
  if NEW.state in ('refunded','revoked') and OLD.state is distinct from NEW.state and NEW.user_id is not null
     and not public.has_photobook_access(NEW.user_id, NEW.product_id, NEW.environment) then
    update public.photobook_licenses set revoked_at = now()
     where user_id = NEW.user_id and product_id = NEW.product_id and environment = NEW.environment and revoked_at is null;
  end if;
  return NEW;
end; $$;
create trigger orders_revoke_photobook_licenses after update of state on public.orders
  for each row execute function public.revoke_photobook_licenses_on_refund();

-- ---------------------------------------------------------------- account deletion
-- Replaces the version in 20261227000100_file_downloads.sql: also revokes photobook licenses.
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
  update public.file_downloads set user_id = null where user_id = p_user;
  delete from public.profiles where id = p_user;
  return v_id;
end; $$;

-- ---------------------------------------------------------------- privileges (service role only)
revoke all on table public.photobook_licenses from public, anon, authenticated;
revoke execute on function public.other_licensed_devices(uuid, text) from public, anon, authenticated;
revoke execute on function public.issue_photobook_license(uuid, uuid, text, text, interval) from public, anon, authenticated;
revoke execute on function public.issue_device_license(uuid, uuid, text, int, text, interval) from public, anon, authenticated;
revoke execute on function public.revoke_photobook_licenses_on_refund() from public, anon, authenticated;
revoke execute on function public.begin_account_deletion(uuid) from public, anon, authenticated;
