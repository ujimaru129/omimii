-- Offline voice / video lottery prizes in the app (ADR-0031 §6, open-questions B43).
--
-- Same rules as offline purchase bonuses (ADR-0027): the app keeps a prize file in its private
-- storage while it holds a signed license renewed online — 7 days, bound to user + device + lottery,
-- at most 5 devices per account counted across audio, photobooks, bonuses and prizes. The license
-- covers the voice / video prizes of one lottery that the user won and still holds. A refund or
-- revocation that leaves the user without any such prize revokes the licenses; the next renewal
-- fails (403) and the app deletes the files. Account deletion revokes every bonus_licenses row
-- already (begin_account_deletion).

-- A bonus license is for a product's purchase bonuses or for a lottery's prizes.
alter table public.bonus_licenses alter column product_id drop not null;
alter table public.bonus_licenses add column item_id uuid references public.shop_items(id);
alter table public.bonus_licenses add constraint bonus_licenses_one_scope check (num_nonnulls(product_id, item_id) = 1);
create index bonus_licenses_item on public.bonus_licenses(user_id, item_id, device_id) where item_id is not null;

-- Voice / video prizes of the lottery that the user won and still holds (what a license covers).
create function public.has_offline_prize(p_user uuid, p_item uuid, p_environment text)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.lottery_draws d
      join public.lottery_prizes lp on lp.id = d.prize_id
      join public.bonus_items b on b.id = lp.bonus_id
      join public.shop_orders o on o.id = d.order_id
     where d.user_id = p_user and lp.item_id = p_item and d.revoked_at is null
       and o.environment = p_environment and o.state in ('paid','partially_refunded')
       and b.kind in ('audio','video') and b.state = 'ready' and b.approved and not b.blocked);
$$;

-- Whether the user won (and still holds) any prize of the lottery: 403 versus 409 not_ready.
create function public.has_any_prize(p_user uuid, p_item uuid, p_environment text)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.lottery_draws d
      join public.lottery_prizes lp on lp.id = d.prize_id
      join public.shop_orders o on o.id = d.order_id
     where d.user_id = p_user and lp.item_id = p_item and d.revoked_at is null and lp.bonus_id is not null
       and o.environment = p_environment and o.state in ('paid','partially_refunded'));
$$;

create function public.issue_prize_license(
  p_user uuid, p_item uuid, p_device text, p_environment text, p_ttl interval)
returns table(license_id uuid, expires_at timestamptz, issued_at timestamptz)
language plpgsql set search_path = public as $$
declare v_id uuid; v_iat timestamptz := now(); v_exp timestamptz;
begin
  if not public.has_any_prize(p_user, p_item, p_environment) then
    raise exception 'forbidden: no prize' using errcode = 'P0001';
  end if;
  if not public.has_offline_prize(p_user, p_item, p_environment) then
    raise exception 'not_ready: no prize to keep offline' using errcode = 'P0001';
  end if;
  if public.other_licensed_devices(p_user, p_device) >= 5 then
    raise exception 'device_limit: too many devices' using errcode = 'P0001';
  end if;
  v_exp := v_iat + p_ttl;
  update public.bonus_licenses bl set revoked_at = now()
   where bl.user_id = p_user and bl.item_id = p_item and bl.device_id = p_device and bl.revoked_at is null;
  insert into public.bonus_licenses(user_id, item_id, device_id, environment, issued_at, expires_at)
  values (p_user, p_item, p_device, p_environment, v_iat, v_exp) returning id into v_id;
  return query select v_id, v_exp, v_iat;
end; $$;

-- A refunded / revoked shop order closes the lottery's licenses unless the user still holds another
-- voice / video prize of it (from another paid order). Never re-opens anything.
create function public.revoke_prize_licenses_on_refund()
returns trigger language plpgsql set search_path = public as $$
begin
  if NEW.state in ('refunded','revoked') and OLD.state is distinct from NEW.state and NEW.user_id is not null
     and not public.has_offline_prize(NEW.user_id, NEW.item_id, NEW.environment) then
    update public.bonus_licenses set revoked_at = now()
     where user_id = NEW.user_id and item_id = NEW.item_id and environment = NEW.environment and revoked_at is null;
  end if;
  return NEW;
end; $$;
create trigger shop_orders_revoke_prize_licenses after update of state on public.shop_orders
  for each row execute function public.revoke_prize_licenses_on_refund();

-- ---------------------------------------------------------------- privileges (service role only)
revoke execute on function public.has_offline_prize(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.has_any_prize(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.issue_prize_license(uuid, uuid, text, text, interval) from public, anon, authenticated;
revoke execute on function public.revoke_prize_licenses_on_refund() from public, anon, authenticated;
