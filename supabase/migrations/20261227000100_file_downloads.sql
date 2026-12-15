-- File downloads for buyers (Phase2 P2-9, ADR-0023): per product, the rights holder may allow
-- buyers to keep the files.
--
-- * What: the voice tracks as the delivery AAC (the same file the app streams), and the photobook
--   photos as the buyer's own copies with the purchase code marked in (ADR-0021). Never a master,
--   never an unmarked photo.
-- * Who: everyone who owns the product (any store or the Web), with the same access rules as
--   playback / viewing (has_track_access per track, has_photobook_access). Refunds and revocations
--   stop further downloads; files already downloaded cannot be taken back (ADR-0023).
-- * Where: the Web library only. The app keeps its in-app offline download (ADR-0007).
-- * Turning a download on needs a contract reference and a second staff member's approval; turning
--   it off (narrowing) applies at once. Behind FEATURE_FILE_DOWNLOAD (default off).
-- * Every download is logged (file_downloads) to help investigate leaks; account deletion removes the
--   user id from the log and keeps the order link (orders are retained, ADR-0008).
-- New functions inherit the service_role-only default privileges (20261210000900_security.sql);
-- the revokes at the end only make that visible.

-- ---------------------------------------------------------------- per-product setting
create table public.product_file_downloads (
  product_id uuid primary key references public.products(id),
  -- In effect (approved).
  audio boolean not null default false,
  photos boolean not null default false,
  -- The agreement that allows handing the files out (contract number / document reference).
  rights_ref text check (rights_ref is null or char_length(rights_ref) between 1 and 200),
  approved_by uuid,
  approved_at timestamptz,
  -- A request to widen the setting, waiting for a second staff member.
  pending_audio boolean,
  pending_photos boolean,
  pending_rights_ref text check (pending_rights_ref is null or char_length(pending_rights_ref) between 1 and 200),
  pending_by uuid,
  pending_at timestamptz,
  review_note text check (review_note is null or char_length(review_note) <= 500),
  updated_at timestamptz not null default now(),
  check (not (audio or photos) or (rights_ref is not null and approved_by is not null and approved_at is not null)),
  check ((pending_by is null) = (pending_at is null)
         and (pending_by is null) = (pending_audio is null)
         and (pending_by is null) = (pending_photos is null)
         and (pending_by is null) = (pending_rights_ref is null))
);
alter table public.product_file_downloads enable row level security;
alter table public.product_file_downloads force row level security;

-- What a product allows right now (false/false when never set).
create function public.product_file_download(p_product uuid)
returns table (audio boolean, photos boolean) language sql stable set search_path = public as $$
  select coalesce(d.audio, false), coalesce(d.photos, false)
    from (select 1) one left join public.product_file_downloads d on d.product_id = p_product;
$$;

-- ---------------------------------------------------------------- download log
create table public.file_downloads (
  id bigint generated always as identity primary key,
  user_id uuid,
  product_id uuid not null references public.products(id),
  order_id uuid references public.orders(id),
  kind text not null check (kind in ('audio','photo','photos')),
  -- The track (audio) or photo (photo); null for "all photos".
  item_id uuid,
  environment text not null check (environment in ('sandbox','production')),
  created_at timestamptz not null default now(),
  check ((kind = 'photos') = (item_id is null))
);
alter table public.file_downloads enable row level security;
alter table public.file_downloads force row level security;
create index file_downloads_product on public.file_downloads(product_id, created_at desc);
create index file_downloads_order on public.file_downloads(order_id) where order_id is not null;
create index file_downloads_user on public.file_downloads(user_id, created_at desc) where user_id is not null;

-- ---------------------------------------------------------------- CMS
-- Set what buyers of a product may download. Narrowing (turning something off) applies at once;
-- widening becomes a request that another staff member approves. Returns 'applied' or 'pending'.
create function public.admin_request_file_download(p_actor uuid, p_product uuid, p_audio boolean, p_photos boolean, p_rights_ref text)
returns text language plpgsql set search_path = public as $$
declare v_kind text; v_d public.product_file_downloads%rowtype; v_ref text := nullif(btrim(coalesce(p_rights_ref, '')), '');
begin
  perform public.assert_staff(p_actor, array['editor']);
  select kind into v_kind from public.products where id = p_product for update;
  if not found then raise exception 'not_found: product' using errcode = 'P0001'; end if;
  if p_audio is null or p_photos is null then raise exception 'invalid_input: audio and photos are required' using errcode = 'P0001'; end if;
  if p_audio and v_kind = 'photobook' then
    raise exception 'invalid_input: this product has no voice tracks' using errcode = 'P0001';
  end if;
  if p_photos and v_kind not in ('premium','photobook') then
    raise exception 'invalid_input: this product has no photobook' using errcode = 'P0001';
  end if;
  insert into public.product_file_downloads(product_id) values (p_product) on conflict (product_id) do nothing;
  select * into v_d from public.product_file_downloads where product_id = p_product for update;

  if (not p_audio or v_d.audio) and (not p_photos or v_d.photos) then
    -- Narrowing or unchanged: no second person needed. A pending request is dropped.
    update public.product_file_downloads
       set audio = p_audio, photos = p_photos,
           pending_audio = null, pending_photos = null, pending_rights_ref = null, pending_by = null, pending_at = null,
           updated_at = now()
     where product_id = p_product;
    perform public.audit(p_actor, 'file_download.narrow', p_product::text,
      jsonb_build_object('audio', p_audio, 'photos', p_photos, 'was_audio', v_d.audio, 'was_photos', v_d.photos,
                         'dropped_request', v_d.pending_by is not null));
    return 'applied';
  end if;

  if v_ref is null then
    raise exception 'invalid_input: a contract reference is required to allow downloads' using errcode = 'P0001';
  end if;
  if char_length(v_ref) > 200 then raise exception 'invalid_input: contract reference too long' using errcode = 'P0001'; end if;
  update public.product_file_downloads
     set pending_audio = p_audio, pending_photos = p_photos, pending_rights_ref = v_ref, pending_by = p_actor, pending_at = now(),
         review_note = null, updated_at = now()
   where product_id = p_product;
  perform public.audit(p_actor, 'file_download.request', p_product::text, jsonb_build_object('audio', p_audio, 'photos', p_photos));
  return 'pending';
end; $$;

-- A second staff member approves or rejects a pending request.
create function public.admin_review_file_download(p_actor uuid, p_product uuid, p_approved boolean, p_note text)
returns void language plpgsql set search_path = public as $$
declare v_d public.product_file_downloads%rowtype;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_d from public.product_file_downloads where product_id = p_product for update;
  if not found or v_d.pending_by is null then
    raise exception 'conflict: nothing to review' using errcode = 'P0001';
  end if;
  if p_approved then
    if v_d.pending_by = p_actor then
      raise exception 'forbidden: the requester cannot approve their own request' using errcode = 'P0001';
    end if;
    update public.product_file_downloads
       set audio = v_d.pending_audio, photos = v_d.pending_photos, rights_ref = v_d.pending_rights_ref,
           approved_by = p_actor, approved_at = now(), review_note = nullif(btrim(coalesce(p_note, '')), ''),
           pending_audio = null, pending_photos = null, pending_rights_ref = null, pending_by = null, pending_at = null,
           updated_at = now()
     where product_id = p_product;
  else
    if p_note is null or char_length(btrim(p_note)) < 3 then
      raise exception 'invalid_input: a reason is required to reject' using errcode = 'P0001';
    end if;
    update public.product_file_downloads
       set review_note = btrim(p_note),
           pending_audio = null, pending_photos = null, pending_rights_ref = null, pending_by = null, pending_at = null,
           updated_at = now()
     where product_id = p_product;
  end if;
  perform public.audit(p_actor, 'file_download.review', p_product::text,
    jsonb_build_object('approved', p_approved, 'audio', v_d.pending_audio, 'photos', v_d.pending_photos));
end; $$;

-- ---------------------------------------------------------------- account deletion
-- Replaces the version in 20261222000100_notifications.sql: also drops the user id from the
-- download log (the order link stays, like the anonymised orders).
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
  update public.file_downloads set user_id = null where user_id = p_user;
  delete from public.profiles where id = p_user;
  return v_id;
end; $$;

-- ---------------------------------------------------------------- privileges (service role only)
revoke all on table public.product_file_downloads, public.file_downloads from public, anon, authenticated;
revoke execute on function public.product_file_download(uuid) from public, anon, authenticated;
revoke execute on function public.admin_request_file_download(uuid, uuid, boolean, boolean, text) from public, anon, authenticated;
revoke execute on function public.admin_review_file_download(uuid, uuid, boolean, text) from public, anon, authenticated;
revoke execute on function public.begin_account_deletion(uuid) from public, anon, authenticated;
