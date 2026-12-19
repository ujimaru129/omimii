-- Two-page spreads in photobooks (2026-12-19, operator).
-- A landscape photo can be marked as a spread: viewers split it into its left and right halves when
-- the screen is upright, and show it whole when the device is turned sideways. Part of what is
-- approved and sold, so it can change only while the photo set can (photos_locked), and the change
-- bumps the product version like reordering does.

alter table public.photos add column spread boolean not null default false;
alter table public.photos add constraint photos_spread_landscape
  check (not spread or (width is not null and height is not null and width > height));

-- Same as 20261224000100_photobook_only.sql, plus: the spread mark is frozen with the photo set, so a
-- direct UPDATE cannot change how sold pages are shown either.
create or replace function public.photos_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if TG_OP = 'UPDATE' then
    if NEW.product_id <> OLD.product_id or NEW.master_key <> OLD.master_key or NEW.master_sha256 <> OLD.master_sha256 then
      raise exception 'conflict: photo identity is immutable' using errcode = 'P0001';
    end if;
    if (NEW.position <> OLD.position or NEW.spread <> OLD.spread) and public.photos_locked(NEW.product_id) then
      raise exception 'photos_frozen: the photo set of a product in review, on sale or with orders cannot change' using errcode = 'P0001';
    end if;
    NEW.updated_at := now();
    return NEW;
  end if;
  if public.photos_locked(coalesce(NEW.product_id, OLD.product_id)) then
    raise exception 'photos_frozen: the photo set of a product in review, on sale or with orders cannot change' using errcode = 'P0001';
  end if;
  if TG_OP = 'INSERT' and not exists (select 1 from public.products where id = NEW.product_id and kind in ('premium','photobook')) then
    raise exception 'invalid_input: photos belong to photobook products only' using errcode = 'P0001';
  end if;
  return coalesce(NEW, OLD);
end; $$;

create function public.admin_set_photo_spread(p_actor uuid, p_photo uuid, p_spread boolean)
returns int language plpgsql set search_path = public as $$
declare v_p public.photos%rowtype; v_version int;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_p from public.photos where id = p_photo for update;
  if not found then raise exception 'not_found: photo' using errcode = 'P0001'; end if;
  perform 1 from public.products where id = v_p.product_id for update;
  if public.photos_locked(v_p.product_id) then
    raise exception 'photos_frozen: the photo set of a product in review, on sale or with orders cannot change' using errcode = 'P0001';
  end if;
  if p_spread and (v_p.state <> 'ready' or v_p.width is null or v_p.height is null or v_p.width <= v_p.height) then
    raise exception 'invalid_input: only a processed landscape photo can be a spread' using errcode = 'P0001';
  end if;
  if v_p.spread = p_spread then
    return (select version from public.products where id = v_p.product_id);
  end if;
  update public.photos set spread = p_spread where id = p_photo;
  select public.bump_product_for_photos(v_p.product_id) into v_version;
  perform public.audit(p_actor, 'photo.spread', p_photo::text, jsonb_build_object('product_id', v_p.product_id, 'spread', p_spread));
  return v_version;
end; $$;

revoke execute on function public.admin_set_photo_spread(uuid, uuid, boolean) from public, anon, authenticated;
revoke execute on function public.photos_guard() from public, anon, authenticated;
