-- Phase1 sprint 3: access rules around sales permission, playback blocks and sold audio.
-- New functions inherit the service_role-only default privileges (20261210000900_security.sql);
-- the explicit revokes at the end only make that visible.

-- ------------------------------------------------------------------ sales permission
-- Selling needs an active contract (SPEC 7: 販売/配信/宣伝許諾期間). When it ends, new sales stop
-- by themselves (catalog, product page, checkout). Existing buyers keep playback: stopping that is a
-- separate admin decision (block_track_playback), informed by the contract's continuing_access.
create function public.cast_sales_permitted(p_cast uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.cast_contracts c
                  where c.cast_id = p_cast and c.starts_at <= now() and (c.ends_at is null or c.ends_at > now()));
$$;

create function public.product_on_sale(p_product uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.products p join public.casts c on c.id = p.cast_id
     where p.id = p_product and p.status = 'published' and c.published
       and (p.sale_starts_at is null or p.sale_starts_at <= now())
       and (p.sale_end_at is null or p.sale_end_at > now())
       and public.cast_sales_permitted(p.cast_id));
$$;

-- Same as 20261210000200_commerce.sql, with the on-sale check moved to product_on_sale().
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

  select count(*) into v_unowned from public.product_tracks pt
   where pt.product_id = p_product and not public.has_track_access(p_user, pt.track_id, p_environment);
  if v_unowned = 0 then
    raise exception 'already_owned: product %', p_product using errcode = 'P0001';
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

-- ------------------------------------------------------------------ sold audio is fixed
-- A track in a product under review / approved / on sale / delisted (anything but draft) must not
-- get a new master: once QC-passed, buyers would hear it without a new review. Edit the product
-- (it returns to draft) first. Same rule as PATCH /admin/tracks/:id.
create function public.track_content_locked(p_track uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.product_tracks pt join public.products p on p.id = pt.product_id
                  where pt.track_id = p_track and p.status <> 'draft');
$$;

create or replace function public.admin_begin_master_upload(p_actor uuid, p_track uuid, p_bytes bigint, p_sha256 text, p_format text)
returns table (asset_id uuid, asset_version int, asset_key text)
language plpgsql set search_path = public as $$
declare v_ver int; v_id uuid := gen_random_uuid(); v_key text;
begin
  perform public.assert_staff(p_actor, array['editor']);
  perform 1 from public.tracks t where t.id = p_track for update;
  if not found then raise exception 'not_found: track' using errcode = 'P0001'; end if;
  if public.track_content_locked(p_track) then
    raise exception 'conflict: track is in a product under review or on sale' using errcode = 'P0001';
  end if;
  if p_bytes is null or p_bytes <= 0 then raise exception 'invalid_input: bytes' using errcode = 'P0001'; end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'invalid_input: sha256' using errcode = 'P0001'; end if;
  if p_format is null or p_format not in ('wav', 'flac') then raise exception 'invalid_input: format' using errcode = 'P0001'; end if;
  select coalesce(max(a.version), 0) + 1 into v_ver from public.assets a where a.track_id = p_track and a.kind = 'master';
  v_key := 'masters/' || p_track || '/v' || v_ver || '/' || v_id || '.' || p_format;
  insert into public.assets(id, track_id, kind, bucket, object_key, version, bytes, sha256, state)
  values (v_id, p_track, 'master', 'private', v_key, v_ver, p_bytes, p_sha256, 'uploading');
  perform public.audit(p_actor, 'asset.upload_begin', v_id::text,
    jsonb_build_object('track_id', p_track, 'bytes', p_bytes, 'version', v_ver, 'format', p_format));
  return query select v_id, v_ver, v_key;
end; $$;

-- ------------------------------------------------------------------ playback block / unblock
-- Blocking existing buyers is separate from delisting and needs admin + a recorded basis (SPEC 7).
-- Re-blocking an already blocked track is a no-op (no second audit entry). Unblocking needs admin
-- and a note; the basis text is kept in the audit log.
create or replace function public.block_track_playback(p_actor uuid, p_track uuid, p_basis text)
returns void language plpgsql set search_path = public as $$
begin
  perform public.assert_staff(p_actor, array['admin']);
  if p_basis is null or char_length(btrim(p_basis)) < 10 then
    raise exception 'invalid_input: legal/contract basis required' using errcode = 'P0001';
  end if;
  perform 1 from public.tracks where id = p_track for update;
  if not found then raise exception 'not_found: track' using errcode = 'P0001'; end if;
  update public.tracks set playback_blocked = true, playback_blocked_reason = btrim(p_basis), updated_at = now()
   where id = p_track and not playback_blocked;
  if found then
    perform public.audit(p_actor, 'track.block_playback', p_track::text, jsonb_build_object('basis', btrim(p_basis)));
  end if;
end; $$;

create function public.unblock_track_playback(p_actor uuid, p_track uuid, p_note text)
returns void language plpgsql set search_path = public as $$
declare v_prev text;
begin
  perform public.assert_staff(p_actor, array['admin']);
  if p_note is null or char_length(btrim(p_note)) < 3 then
    raise exception 'invalid_input: note required' using errcode = 'P0001';
  end if;
  select playback_blocked_reason into v_prev from public.tracks where id = p_track for update;
  if not found then raise exception 'not_found: track' using errcode = 'P0001'; end if;
  update public.tracks set playback_blocked = false, playback_blocked_reason = null, updated_at = now()
   where id = p_track and playback_blocked;
  if found then
    perform public.audit(p_actor, 'track.unblock_playback', p_track::text,
      jsonb_build_object('note', btrim(p_note), 'previous_basis', v_prev));
  end if;
end; $$;

revoke execute on function public.cast_sales_permitted(uuid) from public, anon, authenticated;
revoke execute on function public.product_on_sale(uuid) from public, anon, authenticated;
revoke execute on function public.track_content_locked(uuid) from public, anon, authenticated;
revoke execute on function public.unblock_track_playback(uuid, uuid, text) from public, anon, authenticated;
