-- Phase2 P2-6: photobook-only products (ADR-0020).
--
-- A new product kind 'photobook' sells a digital photobook with NO voice tracks; 'premium' stays
-- "photobook + voice". Everything about photos is shared with premium (private storage, tickets,
-- review, samples, photo rights, blocking, FEATURE_PHOTOBOOK_VIEWER).
--
-- Viewing rights. A photobook-only order has no tracks, so apply_verified_purchase() creates no
-- purchase_grants rows. The right to view is therefore the order itself: only apply_verified_purchase()
-- sets an order to 'paid' (signed webhook + provider check, or the authenticated billing/sync), and
-- apply_refund() is the only path that ends it ('refunded' / 'revoked'). A client claim never creates
-- or keeps one. Premium keeps its existing rule (paid order AND an unrevoked grant).
-- New functions inherit the service_role-only default privileges (20261210000900_security.sql);
-- the revokes at the end only make that visible.

alter table public.products drop constraint products_kind_check;
alter table public.products add constraint products_kind_check check (kind in ('short','story','sleep','premium','photobook'));

-- A photobook-only product never has tracks: refuse them, and refuse switching a product that has
-- tracks to 'photobook'.
create function public.product_tracks_kind_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if exists (select 1 from public.products where id = NEW.product_id and kind = 'photobook') then
    raise exception 'invalid_input: a photobook-only product has no tracks' using errcode = 'P0001';
  end if;
  return NEW;
end; $$;
create trigger product_tracks_kind_guard before insert or update on public.product_tracks
  for each row execute function public.product_tracks_kind_guard();

-- Photos and photo rights keep a product a photobook kind (premium <-> photobook is allowed while the
-- kind can still change, i.e. before the first SKU freezes the product).
create or replace function public.products_photos_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if NEW.kind <> OLD.kind and NEW.kind = 'photobook'
     and exists (select 1 from public.product_tracks where product_id = OLD.id) then
    raise exception 'invalid_input: remove the tracks before making the product photobook-only' using errcode = 'P0001';
  end if;
  if NEW.kind <> OLD.kind and OLD.kind in ('premium','photobook') and NEW.kind not in ('premium','photobook')
     and (exists (select 1 from public.photos where product_id = OLD.id)
          or exists (select 1 from public.photo_rights where product_id = OLD.id)) then
    raise exception 'conflict: a product with photos or photo rights cannot stop being a photobook' using errcode = 'P0001';
  end if;
  return NEW;
end; $$;

create or replace function public.photos_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if TG_OP = 'UPDATE' then
    if NEW.product_id <> OLD.product_id or NEW.master_key <> OLD.master_key or NEW.master_sha256 <> OLD.master_sha256 then
      raise exception 'conflict: photo identity is immutable' using errcode = 'P0001';
    end if;
    if NEW.position <> OLD.position and public.photos_locked(NEW.product_id) then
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

-- An order of a photobook-only product has no tracks to snapshot (the photo set is fixed by
-- photos_locked instead). Every other kind still needs at least one track.
create or replace function public.snapshot_order_items(p_order uuid)
returns void language plpgsql set search_path = public as $$
begin
  insert into public.order_items(order_id, track_id, position)
  select o.id, pt.track_id, pt.position
    from public.orders o join public.product_tracks pt on pt.product_id = o.product_id
   where o.id = p_order
  on conflict do nothing;
  if not found and not exists (select 1 from public.order_items where order_id = p_order)
     and not exists (select 1 from public.orders o join public.products p on p.id = o.product_id
                      where o.id = p_order and p.kind = 'photobook') then
    raise exception 'empty_composition: order %', p_order using errcode = 'P0001';
  end if;
end; $$;

-- The first SKU freezes the product. A photobook-only product needs no tracks for that.
create or replace function public.skus_freeze_composition() returns trigger
language plpgsql set search_path = public as $$
begin
  if not exists (select 1 from public.product_tracks where product_id = NEW.product_id)
     and not exists (select 1 from public.products where id = NEW.product_id and kind = 'photobook') then
    raise exception 'Cannot create SKU for a product without tracks' using errcode = 'P0001';
  end if;
  update public.products set composition_frozen_at = coalesce(composition_frozen_at, now())
   where id = NEW.product_id;
  return NEW;
end; $$;

-- See the header: premium needs a paid order with an unrevoked grant; photobook-only needs the paid
-- order (no tracks, so no grants exist). Both only in this billing environment.
create or replace function public.has_photobook_access(p_user uuid, p_product uuid, p_environment text)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.orders o join public.products p on p.id = o.product_id
     where o.user_id = p_user and o.product_id = p_product and o.environment = p_environment
       and p.kind in ('premium','photobook') and o.state in ('paid','partially_refunded')
       and (p.kind = 'photobook'
            or exists (select 1 from public.purchase_grants g where g.order_id = o.id and g.revoked_at is null)));
$$;

create or replace function public.product_on_sale(p_product uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.products p join public.casts c on c.id = p.cast_id
     where p.id = p_product and p.status = 'published' and c.published
       and (p.sale_starts_at is null or p.sale_starts_at <= now())
       and (p.sale_end_at is null or p.sale_end_at > now())
       and public.cast_sales_permitted(p.cast_id)
       and (p.kind not in ('premium','photobook') or public.photo_rights_active(p.id)));
$$;

create or replace function public.create_checkout_order(
  p_user uuid, p_product uuid, p_idempotency_key text, p_environment text)
returns table(order_id uuid, reused boolean, sku_external_id text, amount_minor bigint)
language plpgsql set search_path = public as $$
declare
  v_product public.products%rowtype;
  v_sku public.skus%rowtype;
  v_existing public.orders%rowtype;
  v_unowned int;
begin
  if p_idempotency_key is null or char_length(p_idempotency_key) not between 8 and 128 then
    raise exception 'invalid_input: idempotency key' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('checkout:' || p_user || ':' || p_product, 0));

  select * into v_existing from public.orders
   where user_id = p_user and idempotency_key = p_idempotency_key;
  if found then
    if v_existing.product_id <> p_product then
      raise exception 'conflict: idempotency key reused for another product' using errcode = 'P0001';
    end if;
    return query select v_existing.id, true, (select external_id from public.skus where id = v_existing.sku_id), v_existing.amount_minor;
    return;
  end if;

  select * into v_product from public.products where id = p_product;
  if not found or not public.product_on_sale(p_product) then
    raise exception 'not_for_sale: product %', p_product using errcode = 'P0001';
  end if;

  if v_product.kind in ('premium','photobook') then
    if public.has_photobook_access(p_user, p_product, p_environment) then
      raise exception 'already_owned: product %', p_product using errcode = 'P0001';
    end if;
  else
    select count(*) into v_unowned from public.product_tracks pt
     where pt.product_id = p_product and not public.has_track_access(p_user, pt.track_id, p_environment);
    if v_unowned = 0 then
      raise exception 'already_owned: product %', p_product using errcode = 'P0001';
    end if;
  end if;

  select * into v_sku from public.skus
   where product_id = p_product and provider = 'stripe' and active
     and environment in ('any', p_environment)
   order by environment desc limit 1;
  if not found then
    raise exception 'not_for_sale: no active web price' using errcode = 'P0001';
  end if;

  -- Reuse a still-open order for the same product instead of creating a second one.
  select * into v_existing from public.orders
   where user_id = p_user and product_id = p_product and provider = 'stripe'
     and environment = p_environment and state in ('created','pending')
     and created_at > now() - interval '23 hours'
   order by created_at desc limit 1;
  if found then
    return query select v_existing.id, true, v_sku.external_id, v_existing.amount_minor;
    return;
  end if;

  insert into public.orders(user_id, product_id, sku_id, provider, state, amount_minor, currency, environment, idempotency_key)
  values (p_user, p_product, v_sku.id, 'stripe', 'created', v_product.price_jpy, 'JPY', p_environment, p_idempotency_key)
  returning id into order_id;
  perform public.snapshot_order_items(order_id);
  return query select order_id, false, v_sku.external_id, v_product.price_jpy::bigint;
end; $$;

-- Publish gate. Photobook-only: the audio conditions do not apply (no tracks), and the artwork the
-- audio rules check is replaced by the reviewed photo samples; every photo condition of premium applies.
alter function public.publish_blockers(uuid, text) rename to publish_blockers_premium;

create function public.publish_blockers(p_product uuid, p_environment text)
returns setof text language plpgsql stable set search_path = public as $$
declare v_kind text;
begin
  select kind into v_kind from public.products where id = p_product;
  if v_kind is null or v_kind not in ('premium','photobook') then
    return query select b from public.publish_blockers_premium(p_product, p_environment) b;
    return;
  end if;
  if v_kind = 'premium' then
    return query select b from public.publish_blockers_premium(p_product, p_environment) b;
    -- publish_blockers_premium stops at photobook_no_photos; the CMS checklist would then show the
    -- sample and the photo rights as met. Report them here too.
    if not exists (select 1 from public.photos where product_id = p_product) then
      return next 'photobook_no_sample';
      if not exists (select 1 from public.photo_rights where product_id = p_product) then
        return next 'photo_rights_missing';
      elsif not public.photo_rights_active(p_product) then
        return next 'photo_rights_not_active';
      end if;
    end if;
    return;
  end if;
  -- photobook: the base rules without no_tracks (publish_blockers_premium applies the photo rules
  -- only to kind 'premium'), then the same photo rules as premium.
  return query select b from public.publish_blockers_premium(p_product, p_environment) b
                where b <> 'no_tracks';
  if not exists (select 1 from public.photos where product_id = p_product) then
    return next 'photobook_no_photos';
  end if;
  if exists (select 1 from public.photos where product_id = p_product and state <> 'ready') then
    return next 'photobook_photo_not_ready';
  end if;
  if exists (select 1 from public.photos where product_id = p_product and not approved) then
    return next 'photobook_photo_unapproved';
  end if;
  if exists (select 1 from public.photos where product_id = p_product and alt_text is null) then
    return next 'photobook_alt_missing';
  end if;
  if exists (select 1 from public.photos where product_id = p_product and blocked) then
    return next 'photobook_photo_blocked';
  end if;
  if not exists (select 1 from public.photos where product_id = p_product and sample_key is not null) then
    return next 'photobook_no_sample';
  end if;
  if not exists (select 1 from public.photo_rights where product_id = p_product) then
    return next 'photo_rights_missing';
  elsif not public.photo_rights_active(p_product) then
    return next 'photo_rights_not_active';
  end if;
end; $$;

create or replace function public.admin_upsert_photo_rights(
  p_actor uuid, p_id uuid, p_product uuid, p_holder text, p_terms_ref text, p_starts timestamptz, p_ends timestamptz, p_continuing boolean)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  perform public.assert_staff(p_actor, array['admin']);
  if not exists (select 1 from public.products where id = p_product and kind in ('premium','photobook')) then
    raise exception 'not_found: photobook product' using errcode = 'P0001';
  end if;
  if p_id is not null and not exists (select 1 from public.photo_rights where id = p_id and product_id = p_product) then
    raise exception 'not_found: photo rights' using errcode = 'P0001';
  end if;
  insert into public.photo_rights(id, product_id, holder, terms_ref, starts_at, ends_at, continuing_access, created_by)
  values (coalesce(p_id, gen_random_uuid()), p_product, btrim(p_holder), btrim(p_terms_ref), p_starts, p_ends, p_continuing, p_actor)
  on conflict (id) do update set holder = excluded.holder, terms_ref = excluded.terms_ref, starts_at = excluded.starts_at,
     ends_at = excluded.ends_at, continuing_access = excluded.continuing_access, updated_at = now()
  returning id into v_id;
  perform public.audit(p_actor, 'photo_rights.upsert', v_id::text, jsonb_build_object('product_id', p_product, 'ends_at', p_ends));
  return v_id;
end; $$;

revoke execute on function public.product_tracks_kind_guard() from public, anon, authenticated;
revoke execute on function public.products_photos_guard() from public, anon, authenticated;
revoke execute on function public.photos_guard() from public, anon, authenticated;
revoke execute on function public.snapshot_order_items(uuid) from public, anon, authenticated;
revoke execute on function public.skus_freeze_composition() from public, anon, authenticated;
revoke execute on function public.has_photobook_access(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.product_on_sale(uuid) from public, anon, authenticated;
revoke execute on function public.create_checkout_order(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.publish_blockers_premium(uuid, text) from public, anon, authenticated;
revoke execute on function public.publish_blockers(uuid, text) from public, anon, authenticated;
revoke execute on function public.admin_upsert_photo_rights(uuid, uuid, uuid, text, text, timestamptz, timestamptz, boolean) from public, anon, authenticated;
