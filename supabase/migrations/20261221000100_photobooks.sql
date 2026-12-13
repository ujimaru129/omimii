-- Phase2 P2-5: PREMIUM = digital photobook + voice, sold as one product (ADR-0018).
--
-- * Photos belong to a premium product. Masters, viewing copies and thumbnails live in the PRIVATE
--   bucket only; buyers get them through the media Worker with a short-lived ticket. Only photos an
--   editor approved and chose as samples are copied to the public bucket (like audio previews).
-- * Viewing rights are never a new grant: a buyer may view while the premium order is paid (or only
--   partially refunded) and still has an unrevoked grant from apply_verified_purchase(). Refunds and
--   revocations therefore close the photobook with no extra step.
-- * Photo rights are a separate agreement from the cast contract (SPEC 2: 別途写真権利): selling needs
--   an active photo_rights row; stopping existing buyers is a separate admin action (block).
-- New functions inherit the service_role-only default privileges (20261210000900_security.sql);
-- the revokes at the end only make that visible.

-- ---------------------------------------------------------------- photo rights
create table public.photo_rights (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id),
  holder text not null check (char_length(holder) between 1 and 100),
  terms_ref text not null check (char_length(terms_ref) between 1 and 200),
  starts_at timestamptz not null,
  ends_at timestamptz,
  -- Whether buyers keep viewing after the rights end (informs the admin's block decision).
  continuing_access boolean not null default false,
  ai_training_prohibited boolean not null default true check (ai_training_prohibited),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (ends_at is null or ends_at > starts_at)
);
create index photo_rights_product on public.photo_rights(product_id);

create function public.photo_rights_active(p_product uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.photo_rights r
                  where r.product_id = p_product and r.starts_at <= now() and (r.ends_at is null or r.ends_at > now()));
$$;

-- ---------------------------------------------------------------- photos
create table public.photos (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id),
  position int not null check (position between 1 and 120),
  -- Read aloud by screen readers and shown as the caption. Required before publishing.
  alt_text text check (alt_text is null or char_length(alt_text) between 1 and 200),
  master_key text unique not null,
  master_bytes bigint not null check (master_bytes > 0),
  master_sha256 text not null check (master_sha256 ~ '^[0-9a-f]{64}$'),
  state text not null default 'uploading' check (state in ('uploading','queued','processing','ready','failed')),
  width int check (width > 0),
  height int check (height > 0),
  view_key text,
  thumb_key text,
  sample_staging_key text,
  view_bytes bigint check (view_bytes > 0),
  approved boolean not null default false,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text check (review_note is null or char_length(review_note) <= 500),
  -- Public copy (artwork/photobooks/...) shown on the product page. Approved, unblocked photos only.
  sample_key text unique,
  blocked boolean not null default false,
  blocked_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (product_id, position) deferrable initially deferred,
  check (master_key like 'photo-masters/' || product_id || '/' || id || '.%'),
  check ((state = 'ready') = (view_key is not null and thumb_key is not null and sample_staging_key is not null
                              and width is not null and height is not null)),
  check (view_key is null or view_key like 'photos/' || product_id || '/' || id || '/%'),
  check (thumb_key is null or thumb_key like 'photos/' || product_id || '/' || id || '/%'),
  check (sample_staging_key is null or sample_staging_key like 'photos/' || product_id || '/' || id || '/%'),
  check (sample_key is null or sample_key = 'artwork/photobooks/' || product_id || '/' || id || '.jpg'),
  check (not approved or state = 'ready'),
  check (sample_key is null or (approved and not blocked)),
  check (not blocked or blocked_reason is not null)
);
create index photos_product on public.photos(product_id, position);

alter table public.photo_rights enable row level security;
alter table public.photo_rights force row level security;
alter table public.photos enable row level security;
alter table public.photos force row level security;
revoke all on public.photo_rights, public.photos from public, anon, authenticated;

-- What a buyer sees must not change after the sale (SPEC 2: 構成スナップショット固定). The set of photos
-- (which files, in which order) is fixed once the product leaves draft or has any order; to change
-- it the product goes back to draft, which needs no order. Blocking a photo for existing buyers is a
-- separate admin action with a recorded basis (admin_block_photo), like block_track_playback.
create function public.photos_locked(p_product uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.products p where p.id = p_product and p.status <> 'draft')
      or exists (select 1 from public.orders o where o.product_id = p_product);
$$;

create function public.photos_guard() returns trigger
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
  if TG_OP = 'INSERT' and not exists (select 1 from public.products where id = NEW.product_id and kind = 'premium') then
    raise exception 'invalid_input: photos belong to premium products only' using errcode = 'P0001';
  end if;
  return coalesce(NEW, OLD);
end; $$;
create trigger photos_guard before insert or update or delete on public.photos
  for each row execute function public.photos_guard();

-- A product with photos stays premium (otherwise its photos would be sold as nothing).
create function public.products_photos_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if NEW.kind <> OLD.kind and OLD.kind = 'premium'
     and (exists (select 1 from public.photos where product_id = OLD.id)
          or exists (select 1 from public.photo_rights where product_id = OLD.id)) then
    raise exception 'conflict: a premium product with photos or photo rights cannot change kind' using errcode = 'P0001';
  end if;
  return NEW;
end; $$;
create trigger products_photos_guard before update of kind on public.products
  for each row execute function public.products_photos_guard();

-- ---------------------------------------------------------------- media jobs for photos
-- The media worker queue also processes photos: one 'photo_process' job per photo (EXIF stripped,
-- orientation applied, viewing copy / thumbnail / sample sizes). A job has exactly one source.
alter table public.media_jobs alter column source_asset_id drop not null;
alter table public.media_jobs add column photo_id uuid references public.photos(id) on delete cascade;
alter table public.media_jobs drop constraint media_jobs_kind_check;
alter table public.media_jobs add constraint media_jobs_kind_check
  check (kind in ('transcode_delivery','make_preview','probe','photo_process'));
alter table public.media_jobs add constraint media_jobs_one_source
  check ((source_asset_id is null) <> (photo_id is null) and ((kind = 'photo_process') = (photo_id is not null)));
create unique index media_jobs_photo on public.media_jobs(photo_id, kind) where photo_id is not null;

-- ---------------------------------------------------------------- access
-- Viewing a photobook: a paid (or partially refunded, under review) premium order of this user in this
-- billing environment that still has an unrevoked grant. Grants come only from apply_verified_purchase().
create function public.has_photobook_access(p_user uuid, p_product uuid, p_environment text)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.orders o join public.products p on p.id = o.product_id
     where o.user_id = p_user and o.product_id = p_product and o.environment = p_environment
       and p.kind = 'premium' and o.state in ('paid','partially_refunded')
       and exists (select 1 from public.purchase_grants g where g.order_id = o.id and g.revoked_at is null));
$$;

-- On sale additionally needs active photo rights for a premium product.
create or replace function public.product_on_sale(p_product uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.products p join public.casts c on c.id = p.cast_id
     where p.id = p_product and p.status = 'published' and c.published
       and (p.sale_starts_at is null or p.sale_starts_at <= now())
       and (p.sale_end_at is null or p.sale_end_at > now())
       and public.cast_sales_permitted(p.cast_id)
       and (p.kind <> 'premium' or public.photo_rights_active(p.id)));
$$;

-- Same as 20261213000200_access_rules.sql, except "already owned" for a premium product means owning
-- the photobook: owning every voice track as singles does not own the photos.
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

  if v_product.kind = 'premium' then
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

-- ---------------------------------------------------------------- publish gate
alter function public.publish_blockers(uuid, text) rename to publish_blockers_sleep;

create function public.publish_blockers(p_product uuid, p_environment text)
returns setof text language plpgsql stable set search_path = public as $$
declare v_kind text;
begin
  return query select b from public.publish_blockers_sleep(p_product, p_environment) b;
  select kind into v_kind from public.products where id = p_product;
  if v_kind is distinct from 'premium' then return; end if;
  if not exists (select 1 from public.photos where product_id = p_product) then
    return next 'photobook_no_photos';
    return;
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

-- ---------------------------------------------------------------- CMS write paths
-- Every change to the photo set or a photo's content invalidates approvals (bound to the version) and
-- sends a product in review back to draft, like PUT /admin/products/:id/tracks.
create function public.bump_product_for_photos(p_product uuid)
returns int language sql set search_path = public as $$
  update public.products set version = version + 1, status = case when status = 'review' then 'draft' else status end
   where id = p_product returning version;
$$;

create function public.photo_product_editable(p_product uuid)
returns void language plpgsql set search_path = public as $$
declare v_status text;
begin
  select status into v_status from public.products where id = p_product;
  if v_status in ('published','delisted') then
    raise exception 'conflict: published products are read-only; use block for existing buyers' using errcode = 'P0001';
  end if;
end; $$;

create function public.admin_begin_photo_upload(p_actor uuid, p_product uuid, p_bytes bigint, p_sha256 text, p_ext text)
returns table (photo_id uuid, photo_key text, photo_position int)
language plpgsql set search_path = public as $$
declare v_id uuid := gen_random_uuid(); v_pos int; v_key text;
begin
  perform public.assert_staff(p_actor, array['editor']);
  perform 1 from public.products where id = p_product for update;
  if not found then raise exception 'not_found: product' using errcode = 'P0001'; end if;
  if p_bytes is null or p_bytes <= 0 then raise exception 'invalid_input: bytes' using errcode = 'P0001'; end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'invalid_input: sha256' using errcode = 'P0001'; end if;
  if p_ext not in ('jpg','png','webp') then raise exception 'invalid_input: format' using errcode = 'P0001'; end if;
  select coalesce(max(position), 0) + 1 into v_pos from public.photos where product_id = p_product;
  if v_pos > 120 then raise exception 'conflict: photo_limit (120 per photobook)' using errcode = 'P0001'; end if;
  v_key := 'photo-masters/' || p_product || '/' || v_id || '.' || p_ext;
  perform public.bump_product_for_photos(p_product);  -- review -> draft first; the guard then decides
  insert into public.photos(id, product_id, position, master_key, master_bytes, master_sha256)
  values (v_id, p_product, v_pos, v_key, p_bytes, p_sha256);
  perform public.audit(p_actor, 'photo.upload_begin', v_id::text, jsonb_build_object('product_id', p_product, 'bytes', p_bytes));
  return query select v_id, v_key, v_pos;
end; $$;

-- Called after the API checked the stored object's size. Idempotent.
create function public.admin_complete_photo_upload(p_actor uuid, p_photo uuid, p_stored_bytes bigint)
returns uuid language plpgsql set search_path = public as $$
declare v_p public.photos%rowtype; v_job uuid;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_p from public.photos where id = p_photo for update;
  if not found then raise exception 'not_found: photo' using errcode = 'P0001'; end if;
  if v_p.state <> 'uploading' then
    select id into v_job from public.media_jobs where photo_id = p_photo and kind = 'photo_process';
    if v_job is null then raise exception 'conflict: photo is %', v_p.state using errcode = 'P0001'; end if;
    return v_job;
  end if;
  if p_stored_bytes is distinct from v_p.master_bytes then
    raise exception 'invalid_input: stored object size % does not match declared %', p_stored_bytes, v_p.master_bytes using errcode = 'P0001';
  end if;
  update public.photos set state = 'queued' where id = p_photo;
  insert into public.media_jobs(photo_id, kind) values (p_photo, 'photo_process') returning id into v_job;
  perform public.audit(p_actor, 'photo.upload_complete', p_photo::text, jsonb_build_object('job_id', v_job));
  return v_job;
end; $$;

-- Re-run a failed photo job.
create function public.admin_retry_photo(p_actor uuid, p_photo uuid)
returns void language plpgsql set search_path = public as $$
declare v_state text;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select state into v_state from public.photos where id = p_photo for update;
  if not found then raise exception 'not_found: photo' using errcode = 'P0001'; end if;
  if v_state <> 'failed' then raise exception 'conflict: photo is %', v_state using errcode = 'P0001'; end if;
  update public.photos set state = 'queued' where id = p_photo;
  update public.media_jobs set state = 'queued', last_error = null, locked_at = null, updated_at = now()
   where photo_id = p_photo and kind = 'photo_process';
  perform public.audit(p_actor, 'photo.retry', p_photo::text, '{}'::jsonb);
end; $$;

-- Deletes a photo of a draft product. Returns the object keys for the API to delete from storage
-- (bucket 'public' for the sample copy, 'private' for the rest). Positions are renumbered.
create function public.admin_delete_photo(p_actor uuid, p_photo uuid)
returns table (bucket text, object_key text)
language plpgsql set search_path = public as $$
declare v_p public.photos%rowtype;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_p from public.photos where id = p_photo for update;
  if not found then raise exception 'not_found: photo' using errcode = 'P0001'; end if;
  perform 1 from public.products where id = v_p.product_id for update;
  perform public.bump_product_for_photos(v_p.product_id);
  delete from public.media_jobs where photo_id = p_photo;
  delete from public.photos where id = p_photo;
  update public.photos set position = position - 1 where product_id = v_p.product_id and position > v_p.position;
  perform public.audit(p_actor, 'photo.delete', p_photo::text, jsonb_build_object('product_id', v_p.product_id, 'position', v_p.position));
  return query
    select 'private'::text, k from unnest(array[v_p.master_key, v_p.view_key, v_p.thumb_key, v_p.sample_staging_key]) k where k is not null
    union all
    select 'public'::text, v_p.sample_key where v_p.sample_key is not null;
end; $$;

-- New order of every photo of a draft product (a permutation of its photo ids).
create function public.admin_reorder_photos(p_actor uuid, p_product uuid, p_expected_version int, p_ids uuid[])
returns int language plpgsql set search_path = public as $$
declare v_version int; v_n int;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select version into v_version from public.products where id = p_product for update;
  if not found then raise exception 'not_found: product' using errcode = 'P0001'; end if;
  if v_version <> p_expected_version then raise exception 'version_conflict: current %', v_version using errcode = 'P0001'; end if;
  select count(*) into v_n from public.photos where product_id = p_product;
  if p_ids is null or cardinality(p_ids) <> v_n or (select count(distinct x) from unnest(p_ids) x) <> v_n
     or exists (select 1 from unnest(p_ids) x where not exists (select 1 from public.photos where id = x and product_id = p_product)) then
    raise exception 'invalid_input: the new order must list every photo of the product once' using errcode = 'P0001';
  end if;
  v_version := public.bump_product_for_photos(p_product);
  update public.photos ph set position = x.o
    from unnest(p_ids) with ordinality as x(id, o)
   where ph.id = x.id and ph.position <> x.o;
  perform public.audit(p_actor, 'photo.reorder', p_product::text, jsonb_build_object('from_version', p_expected_version));
  return v_version;
end; $$;

create function public.admin_set_photo_alt(p_actor uuid, p_photo uuid, p_alt text)
returns void language plpgsql set search_path = public as $$
declare v_p public.photos%rowtype; v_alt text := btrim(p_alt);
begin
  perform public.assert_staff(p_actor, array['editor']);
  if v_alt is null or char_length(v_alt) not between 1 and 200 or v_alt ~ '[[:cntrl:]]' then
    raise exception 'invalid_input: alt text must be 1-200 characters' using errcode = 'P0001';
  end if;
  select * into v_p from public.photos where id = p_photo for update;
  if not found then raise exception 'not_found: photo' using errcode = 'P0001'; end if;
  if v_p.alt_text is not distinct from v_alt then return; end if;
  update public.photos set alt_text = v_alt where id = p_photo;
  -- A published book stays published: the description is improved for screen readers without
  -- touching what buyers bought. Before publication it is part of what approvers approve.
  if (select status from public.products where id = v_p.product_id) in ('draft','review') then
    perform public.bump_product_for_photos(v_p.product_id);
  end if;
  perform public.audit(p_actor, 'photo.alt', p_photo::text, jsonb_build_object('product_id', v_p.product_id));
end; $$;

-- Image review (SPEC 7: 画像審査). Unapproving a sample withdraws it: returns the public key to delete.
create function public.admin_review_photo(p_actor uuid, p_photo uuid, p_approved boolean, p_note text)
returns text language plpgsql set search_path = public as $$
declare v_p public.photos%rowtype; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_p from public.photos where id = p_photo for update;
  if not found then raise exception 'not_found: photo' using errcode = 'P0001'; end if;
  perform public.photo_product_editable(v_p.product_id);
  if v_p.state <> 'ready' then raise exception 'not_ready: photo is %', v_p.state using errcode = 'P0001'; end if;
  if not p_approved and (v_note is null or char_length(v_note) < 3) then
    raise exception 'invalid_input: a reason is required to reject' using errcode = 'P0001';
  end if;
  update public.photos set approved = p_approved, reviewed_by = p_actor, reviewed_at = now(), review_note = v_note,
         sample_key = case when p_approved then sample_key end
   where id = p_photo;
  perform public.bump_product_for_photos(v_p.product_id);
  perform public.audit(p_actor, 'photo.review', p_photo::text,
    jsonb_build_object('product_id', v_p.product_id, 'approved', p_approved, 'note', v_note));
  return case when not p_approved then v_p.sample_key end;
end; $$;

-- Choose / unchoose a public sample (at most 3 per book). The API copies the private sample size to
-- p_public_key BEFORE calling with p_sample = true (and deletes it if this fails); with false the
-- returned key is deleted by the API.
create function public.admin_set_photo_sample(p_actor uuid, p_photo uuid, p_sample boolean, p_public_key text)
returns text language plpgsql set search_path = public as $$
declare v_p public.photos%rowtype;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_p from public.photos where id = p_photo for update;
  if not found then raise exception 'not_found: photo' using errcode = 'P0001'; end if;
  perform 1 from public.products where id = v_p.product_id for update;
  perform public.photo_product_editable(v_p.product_id);
  if p_sample then
    if v_p.sample_key is not null then return null; end if;
    if not v_p.approved or v_p.blocked then
      raise exception 'conflict: only approved photos can be samples' using errcode = 'P0001';
    end if;
    if (select count(*) from public.photos where product_id = v_p.product_id and sample_key is not null) >= 3 then
      raise exception 'conflict: sample_limit (3 per photobook)' using errcode = 'P0001';
    end if;
    if p_public_key is distinct from 'artwork/photobooks/' || v_p.product_id || '/' || v_p.id || '.jpg' then
      raise exception 'invalid_input: public sample key' using errcode = 'P0001';
    end if;
    update public.photos set sample_key = p_public_key where id = p_photo;
  else
    if v_p.sample_key is null then return null; end if;
    update public.photos set sample_key = null where id = p_photo;
  end if;
  perform public.bump_product_for_photos(v_p.product_id);
  perform public.audit(p_actor, 'photo.sample', p_photo::text, jsonb_build_object('product_id', v_p.product_id, 'sample', p_sample));
  return case when not p_sample then v_p.sample_key end;
end; $$;

-- Stopping a photo for existing buyers (SPEC 7: 既購入者の再生禁止は別操作): admin + recorded basis.
-- Returns the public sample key to delete, if it was a sample.
create function public.admin_block_photo(p_actor uuid, p_photo uuid, p_basis text)
returns text language plpgsql set search_path = public as $$
declare v_p public.photos%rowtype;
begin
  perform public.assert_staff(p_actor, array['admin']);
  if p_basis is null or char_length(btrim(p_basis)) < 10 then
    raise exception 'invalid_input: legal/contract basis required' using errcode = 'P0001';
  end if;
  select * into v_p from public.photos where id = p_photo for update;
  if not found then raise exception 'not_found: photo' using errcode = 'P0001'; end if;
  update public.photos set blocked = true, blocked_reason = btrim(p_basis), sample_key = null where id = p_photo;
  perform public.audit(p_actor, 'photo.block', p_photo::text, jsonb_build_object('product_id', v_p.product_id, 'basis', btrim(p_basis)));
  return v_p.sample_key;
end; $$;

create function public.admin_unblock_photo(p_actor uuid, p_photo uuid, p_note text)
returns void language plpgsql set search_path = public as $$
declare v_product uuid;
begin
  perform public.assert_staff(p_actor, array['admin']);
  if p_note is null or char_length(btrim(p_note)) < 3 then
    raise exception 'invalid_input: note required' using errcode = 'P0001';
  end if;
  update public.photos set blocked = false, blocked_reason = null where id = p_photo and blocked returning product_id into v_product;
  if not found then raise exception 'not_found: blocked photo' using errcode = 'P0001'; end if;
  perform public.audit(p_actor, 'photo.unblock', p_photo::text, jsonb_build_object('product_id', v_product, 'note', btrim(p_note)));
end; $$;

-- Photo rights are agreements, like cast contracts: admin only, never through generic PATCH.
create function public.admin_upsert_photo_rights(
  p_actor uuid, p_id uuid, p_product uuid, p_holder text, p_terms_ref text, p_starts timestamptz, p_ends timestamptz, p_continuing boolean)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  perform public.assert_staff(p_actor, array['admin']);
  if not exists (select 1 from public.products where id = p_product and kind = 'premium') then
    raise exception 'not_found: premium product' using errcode = 'P0001';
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

-- ---------------------------------------------------------------- media worker results
-- Same as 20261212000100_cms.sql, plus 'photo_process'. The worker reports the keys it wrote; they
-- must sit under photos/<product>/<photo>/ (private bucket).
alter function public.finish_media_job(uuid, int, boolean, text, jsonb) rename to finish_media_job_audio;

create function public.finish_media_job(p_job uuid, p_attempt int, p_ok boolean, p_error text, p_result jsonb)
returns void language plpgsql set search_path = public as $$
declare v_j public.media_jobs%rowtype; v_p public.photos%rowtype; v_prefix text;
begin
  select * into v_j from public.media_jobs where id = p_job;
  if not found then return; end if;
  if v_j.kind <> 'photo_process' then
    perform public.finish_media_job_audio(p_job, p_attempt, p_ok, p_error, p_result);
    return;
  end if;
  select * into v_j from public.media_jobs where id = p_job for update;
  if v_j.state <> 'processing' or v_j.attempts <> p_attempt then return; end if;
  select * into v_p from public.photos where id = v_j.photo_id for update;
  if not found then return; end if;

  if not p_ok then
    update public.media_jobs set state = 'failed', last_error = left(coalesce(p_error, 'unknown error'), 2000),
           result = p_result, locked_at = null, updated_at = now() where id = p_job;
    update public.photos set state = 'failed' where id = v_p.id;
    return;
  end if;

  v_prefix := 'photos/' || v_p.product_id || '/' || v_p.id || '/';
  if coalesce(p_result->>'viewKey', '') not like v_prefix || '%' or coalesce(p_result->>'thumbKey', '') not like v_prefix || '%'
     or coalesce(p_result->>'sampleKey', '') not like v_prefix || '%' then
    raise exception 'invalid_input: unexpected object key' using errcode = 'P0001';
  end if;
  if (p_result->>'width')::int is null or (p_result->>'height')::int is null or (p_result->>'viewBytes')::bigint is null then
    raise exception 'invalid_input: width/height/viewBytes' using errcode = 'P0001';
  end if;
  update public.photos set state = 'ready', view_key = p_result->>'viewKey', thumb_key = p_result->>'thumbKey',
         sample_staging_key = p_result->>'sampleKey', width = (p_result->>'width')::int, height = (p_result->>'height')::int,
         view_bytes = (p_result->>'viewBytes')::bigint, approved = false, reviewed_by = null, reviewed_at = null
   where id = v_p.id;
  update public.media_jobs set state = 'ready', result = p_result, last_error = null, locked_at = null, updated_at = now()
   where id = p_job;
end; $$;

-- The photo_process job of a photo that is not 'queued' any more (deleted mid-flight) is skipped by
-- the worker: claim_media_job is unchanged and returns the row; the worker checks the photo first.

revoke execute on function public.photo_rights_active(uuid) from public, anon, authenticated;
revoke execute on function public.photos_locked(uuid) from public, anon, authenticated;
revoke execute on function public.photos_guard() from public, anon, authenticated;
revoke execute on function public.products_photos_guard() from public, anon, authenticated;
revoke execute on function public.has_photobook_access(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.product_on_sale(uuid) from public, anon, authenticated;
revoke execute on function public.create_checkout_order(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.publish_blockers_sleep(uuid, text) from public, anon, authenticated;
revoke execute on function public.publish_blockers(uuid, text) from public, anon, authenticated;
revoke execute on function public.bump_product_for_photos(uuid) from public, anon, authenticated;
revoke execute on function public.photo_product_editable(uuid) from public, anon, authenticated;
revoke execute on function public.admin_begin_photo_upload(uuid, uuid, bigint, text, text) from public, anon, authenticated;
revoke execute on function public.admin_complete_photo_upload(uuid, uuid, bigint) from public, anon, authenticated;
revoke execute on function public.admin_retry_photo(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.admin_delete_photo(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.admin_reorder_photos(uuid, uuid, int, uuid[]) from public, anon, authenticated;
revoke execute on function public.admin_set_photo_alt(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.admin_review_photo(uuid, uuid, boolean, text) from public, anon, authenticated;
revoke execute on function public.admin_set_photo_sample(uuid, uuid, boolean, text) from public, anon, authenticated;
revoke execute on function public.admin_block_photo(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.admin_unblock_photo(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.admin_upsert_photo_rights(uuid, uuid, uuid, text, text, timestamptz, timestamptz, boolean) from public, anon, authenticated;
revoke execute on function public.finish_media_job_audio(uuid, int, boolean, text, jsonb) from public, anon, authenticated;
revoke execute on function public.finish_media_job(uuid, int, boolean, text, jsonb) from public, anon, authenticated;
