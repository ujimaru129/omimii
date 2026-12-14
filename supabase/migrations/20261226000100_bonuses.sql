-- Purchase bonuses (Phase2 P2-8, ADR-0022): wallpapers, voice and video that come with a product.
--
-- * Who: everyone who owns the product (has_bonus_access) — a paid or partially refunded order of
--   this product in this billing environment; for products with voice tracks the order must still
--   hold an unrevoked grant (grants come only from apply_verified_purchase()). Refunds and
--   revocations therefore close the bonuses with no extra step.
-- * What buyers keep: wallpapers can be saved to the device, as the buyer's own copy with the order's
--   purchase code marked into it (ADR-0021; the same code and copies as photobook photos). Voice and
--   video play inside the app / site only: short-lived media tickets, never a file to keep.
-- * Files live in the PRIVATE bucket only: masters under bonus-masters/, processed files under
--   bonuses/<product>/<item>/. Nothing is copied to the public bucket; the product page shows titles.
-- * Bonuses can be added to a product on sale (a later gift to every buyer). Once a reviewed bonus has
--   been visible to buyers it cannot be withdrawn by editing: only an admin can block it, with a
--   recorded basis (like photos and tracks). Reviewing needs a second staff member and a contract
--   reference: a bonus goes live without a product approval step.
-- New functions inherit the service_role-only default privileges (20261210000900_security.sql);
-- the revokes at the end only make that visible.

-- ---------------------------------------------------------------- items
create table public.bonus_items (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id),
  kind text not null check (kind in ('wallpaper','audio','video')),
  position int not null check (position between 1 and 30),
  title text check (title is null or char_length(title) between 1 and 60),
  -- Read aloud for a wallpaper (alt text); what the voice / video is about otherwise. Required to review.
  description text check (description is null or char_length(description) between 1 and 500),
  -- The agreement that allows handing this out (contract number / document reference, not the text).
  rights_ref text check (rights_ref is null or char_length(rights_ref) between 1 and 200),
  master_key text unique not null,
  master_bytes bigint not null check (master_bytes > 0),
  master_sha256 text not null check (master_sha256 ~ '^[0-9a-f]{64}$'),
  state text not null default 'uploading' check (state in ('uploading','queued','processing','ready','failed')),
  media_key text,
  thumb_key text,
  media_bytes bigint check (media_bytes > 0),
  width int check (width > 0),
  height int check (height > 0),
  duration_ms int check (duration_ms > 0),
  uploaded_by uuid not null,
  approved boolean not null default false,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text check (review_note is null or char_length(review_note) <= 500),
  -- Set the first time a reviewed bonus is visible to buyers of a product with orders: from then on
  -- it is part of what was sold and can only be blocked (admin, with basis), not deleted.
  released_at timestamptz,
  blocked boolean not null default false,
  blocked_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (product_id, position) deferrable initially deferred,
  check (master_key like 'bonus-masters/' || product_id || '/' || id || '.%'),
  check (media_key is null or media_key like 'bonuses/' || product_id || '/' || id || '/%'),
  check (thumb_key is null or thumb_key like 'bonuses/' || product_id || '/' || id || '/%'),
  check ((state = 'ready') = (media_key is not null and media_bytes is not null)),
  check (state <> 'ready' or kind = 'audio' or (thumb_key is not null and width is not null and height is not null)),
  check (state <> 'ready' or kind = 'wallpaper' or duration_ms is not null),
  check (not approved or (state = 'ready' and title is not null and description is not null and rights_ref is not null
                          and reviewed_by is not null and reviewed_by <> uploaded_by)),
  check (released_at is null or approved or blocked),
  check (not blocked or blocked_reason is not null)
);
create index bonus_items_product on public.bonus_items(product_id, position);

alter table public.bonus_items enable row level security;
alter table public.bonus_items force row level security;
revoke all on public.bonus_items from public, anon, authenticated;

-- Released: visible to buyers at least once (reviewed, product has an order). Used to refuse deletes.
create function public.bonus_release_if_sold(p_product uuid)
returns void language sql set search_path = public as $$
  update public.bonus_items b set released_at = now()
   where b.product_id = p_product and b.approved and not b.blocked and b.released_at is null
     and exists (select 1 from public.orders o where o.product_id = p_product and o.state in ('paid','partially_refunded'));
$$;

create function public.bonus_items_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if TG_OP = 'INSERT' then
    if not exists (select 1 from public.products where id = NEW.product_id) then
      raise exception 'not_found: product' using errcode = 'P0001';
    end if;
    return NEW;
  end if;
  if TG_OP = 'DELETE' then
    if OLD.released_at is not null then
      raise exception 'bonus_released: a bonus buyers have had cannot be deleted; an admin can block it' using errcode = 'P0001';
    end if;
    return OLD;
  end if;
  if NEW.product_id <> OLD.product_id or NEW.kind <> OLD.kind or NEW.master_key <> OLD.master_key
     or NEW.master_sha256 <> OLD.master_sha256 or NEW.uploaded_by <> OLD.uploaded_by then
    raise exception 'conflict: bonus identity is immutable' using errcode = 'P0001';
  end if;
  if OLD.released_at is not null and OLD.approved and not NEW.approved then
    raise exception 'bonus_released: a bonus buyers have had cannot be withdrawn; an admin can block it' using errcode = 'P0001';
  end if;
  NEW.updated_at := now();
  return NEW;
end; $$;
create trigger bonus_items_guard before insert or update or delete on public.bonus_items
  for each row execute function public.bonus_items_guard();

-- The first paid order of a product releases its reviewed bonuses (they were on the product page).
create function public.orders_release_bonuses()
returns trigger language plpgsql set search_path = public as $$
begin
  if NEW.state in ('paid','partially_refunded') and (TG_OP = 'INSERT' or OLD.state is distinct from NEW.state) then
    perform public.bonus_release_if_sold(NEW.product_id);
  end if;
  return null;
end; $$;
create trigger orders_release_bonuses after insert or update of state on public.orders
  for each row execute function public.orders_release_bonuses();

-- ---------------------------------------------------------------- access
-- Owning the product: same rule as has_photobook_access, for every product kind.
create function public.has_bonus_access(p_user uuid, p_product uuid, p_environment text)
returns boolean language sql stable set search_path = public as $$
  select exists (
    select 1 from public.orders o join public.products p on p.id = o.product_id
     where o.user_id = p_user and o.product_id = p_product and o.environment = p_environment
       and o.state in ('paid','partially_refunded')
       and (p.kind = 'photobook'
            or exists (select 1 from public.purchase_grants g where g.order_id = o.id and g.revoked_at is null)));
$$;

-- ---------------------------------------------------------------- media jobs for bonuses
alter table public.media_jobs add column bonus_id uuid references public.bonus_items(id) on delete cascade;
alter table public.media_jobs drop constraint media_jobs_kind_check;
alter table public.media_jobs add constraint media_jobs_kind_check
  check (kind in ('transcode_delivery','make_preview','probe','photo_process','photo_mark','photo_mark_purge','bonus_process'));
alter table public.media_jobs drop constraint media_jobs_one_source;
alter table public.media_jobs add constraint media_jobs_one_source
  check (num_nonnulls(source_asset_id, photo_id, order_id, bonus_id) = 1
         and ((kind = 'photo_process') = (photo_id is not null))
         and ((kind in ('photo_mark','photo_mark_purge')) = (order_id is not null))
         and ((kind = 'bonus_process') = (bonus_id is not null)));
create unique index media_jobs_bonus on public.media_jobs(bonus_id, kind) where bonus_id is not null;

-- ---------------------------------------------------------------- purchase-code copies of wallpapers
-- The order's purchase code (photobook_marks, ADR-0021) also marks the wallpapers; the copies table
-- holds a photo copy or a wallpaper copy. (The table names are historical: they now serve every
-- purchase-coded copy.)
alter table public.photobook_mark_copies drop constraint photobook_mark_copies_pkey;
alter table public.photobook_mark_copies alter column photo_id drop not null;
alter table public.photobook_mark_copies add column bonus_id uuid references public.bonus_items(id) on delete cascade;
alter table public.photobook_mark_copies add constraint photobook_mark_copies_one_item check (num_nonnulls(photo_id, bonus_id) = 1);
create unique index photobook_mark_copies_photo on public.photobook_mark_copies(order_id, photo_id) where photo_id is not null;
create unique index photobook_mark_copies_bonus on public.photobook_mark_copies(order_id, bonus_id) where bonus_id is not null;

-- Visible wallpapers of a product (what a mark job copies besides the photobook photos).
create function public.bonus_wallpapers_visible(p_product uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.bonus_items b where b.product_id = p_product and b.kind = 'wallpaper'
                    and b.state = 'ready' and b.approved and not b.blocked);
$$;

-- A paid order that still belongs to someone gets copies when its product is a photobook or has a
-- visible wallpaper (a wallpaper added later is picked up when the buyer opens the bonuses).
create or replace function public.photobook_order_markable(p_order uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.orders o join public.products p on p.id = o.product_id
                  where o.id = p_order and o.user_id is not null and o.state in ('paid','partially_refunded')
                    and (p.kind in ('premium','photobook') or public.bonus_wallpapers_visible(p.id)));
$$;

-- ---------------------------------------------------------------- CMS write paths
create function public.admin_begin_bonus_upload(p_actor uuid, p_product uuid, p_kind text, p_bytes bigint, p_sha256 text, p_ext text)
returns table (bonus_id uuid, bonus_key text, bonus_position int)
language plpgsql set search_path = public as $$
declare v_id uuid := gen_random_uuid(); v_pos int; v_key text;
begin
  perform public.assert_staff(p_actor, array['editor']);
  perform 1 from public.products where id = p_product for update;
  if not found then raise exception 'not_found: product' using errcode = 'P0001'; end if;
  if p_kind not in ('wallpaper','audio','video') then raise exception 'invalid_input: kind' using errcode = 'P0001'; end if;
  if p_bytes is null or p_bytes <= 0 then raise exception 'invalid_input: bytes' using errcode = 'P0001'; end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'invalid_input: sha256' using errcode = 'P0001'; end if;
  if not ((p_kind = 'wallpaper' and p_ext in ('jpg','png','webp'))
          or (p_kind = 'audio' and p_ext in ('wav','flac'))
          or (p_kind = 'video' and p_ext in ('mp4','mov'))) then
    raise exception 'invalid_input: format % for %', p_ext, p_kind using errcode = 'P0001';
  end if;
  select coalesce(max(position), 0) + 1 into v_pos from public.bonus_items where product_id = p_product;
  if v_pos > 30 then raise exception 'conflict: bonus_limit (30 per product)' using errcode = 'P0001'; end if;
  v_key := 'bonus-masters/' || p_product || '/' || v_id || '.' || p_ext;
  insert into public.bonus_items(id, product_id, kind, position, master_key, master_bytes, master_sha256, uploaded_by)
  values (v_id, p_product, p_kind, v_pos, v_key, p_bytes, p_sha256, p_actor);
  perform public.audit(p_actor, 'bonus.upload_begin', v_id::text, jsonb_build_object('product_id', p_product, 'kind', p_kind, 'bytes', p_bytes));
  return query select v_id, v_key, v_pos;
end; $$;

-- Called after the API checked the stored object's size and signature. Idempotent.
create function public.admin_complete_bonus_upload(p_actor uuid, p_bonus uuid, p_stored_bytes bigint)
returns uuid language plpgsql set search_path = public as $$
declare v_b public.bonus_items%rowtype; v_job uuid;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_b from public.bonus_items where id = p_bonus for update;
  if not found then raise exception 'not_found: bonus' using errcode = 'P0001'; end if;
  if v_b.state <> 'uploading' then
    select id into v_job from public.media_jobs where bonus_id = p_bonus and kind = 'bonus_process';
    if v_job is null then raise exception 'conflict: bonus is %', v_b.state using errcode = 'P0001'; end if;
    return v_job;
  end if;
  if p_stored_bytes is distinct from v_b.master_bytes then
    raise exception 'invalid_input: stored object size % does not match declared %', p_stored_bytes, v_b.master_bytes using errcode = 'P0001';
  end if;
  update public.bonus_items set state = 'queued' where id = p_bonus;
  insert into public.media_jobs(bonus_id, kind) values (p_bonus, 'bonus_process') returning id into v_job;
  perform public.audit(p_actor, 'bonus.upload_complete', p_bonus::text, jsonb_build_object('job_id', v_job));
  return v_job;
end; $$;

create function public.admin_retry_bonus(p_actor uuid, p_bonus uuid)
returns void language plpgsql set search_path = public as $$
declare v_state text;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select state into v_state from public.bonus_items where id = p_bonus for update;
  if not found then raise exception 'not_found: bonus' using errcode = 'P0001'; end if;
  if v_state <> 'failed' then raise exception 'conflict: bonus is %', v_state using errcode = 'P0001'; end if;
  update public.bonus_items set state = 'queued' where id = p_bonus;
  update public.media_jobs set state = 'queued', last_error = null, locked_at = null, updated_at = now()
   where bonus_id = p_bonus and kind = 'bonus_process';
  perform public.audit(p_actor, 'bonus.retry', p_bonus::text, '{}'::jsonb);
end; $$;

-- Title, description and contract reference. A change to a reviewed bonus needs a new review unless it
-- was released (then the text is fixed except by an admin block and a new item).
create function public.admin_set_bonus_text(p_actor uuid, p_bonus uuid, p_title text, p_description text, p_rights_ref text)
returns void language plpgsql set search_path = public as $$
declare v_b public.bonus_items%rowtype;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_b from public.bonus_items where id = p_bonus for update;
  if not found then raise exception 'not_found: bonus' using errcode = 'P0001'; end if;
  if v_b.released_at is not null and (nullif(btrim(p_title), '') is distinct from v_b.title
                                      or nullif(btrim(p_description), '') is distinct from v_b.description
                                      or nullif(btrim(p_rights_ref), '') is distinct from v_b.rights_ref) then
    raise exception 'bonus_released: the text of a bonus buyers have had is fixed' using errcode = 'P0001';
  end if;
  update public.bonus_items
     set title = nullif(btrim(p_title), ''), description = nullif(btrim(p_description), ''), rights_ref = nullif(btrim(p_rights_ref), ''),
         approved = case when v_b.released_at is null then false else approved end,
         reviewed_by = case when v_b.released_at is null then null else reviewed_by end,
         reviewed_at = case when v_b.released_at is null then null else reviewed_at end
   where id = p_bonus;
  perform public.audit(p_actor, 'bonus.text', p_bonus::text, jsonb_build_object('approval_reset', v_b.approved and v_b.released_at is null));
end; $$;

-- Review: a second staff member (not the uploader) checks the file, the text and the contract reference.
-- Approving makes it visible to buyers (while FEATURE_BONUS_CONTENT is on).
create function public.admin_review_bonus(p_actor uuid, p_bonus uuid, p_approved boolean, p_note text)
returns void language plpgsql set search_path = public as $$
declare v_b public.bonus_items%rowtype;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_b from public.bonus_items where id = p_bonus for update;
  if not found then raise exception 'not_found: bonus' using errcode = 'P0001'; end if;
  if v_b.state <> 'ready' then raise exception 'not_ready: bonus is %', v_b.state using errcode = 'P0001'; end if;
  if p_approved then
    if v_b.uploaded_by = p_actor then
      raise exception 'forbidden: the uploader cannot review their own bonus' using errcode = 'P0001';
    end if;
    if v_b.title is null or v_b.description is null or v_b.rights_ref is null then
      raise exception 'invalid_input: title, description and contract reference are required' using errcode = 'P0001';
    end if;
  elsif p_note is null or char_length(btrim(p_note)) = 0 then
    raise exception 'invalid_input: a reason is required to reject' using errcode = 'P0001';
  end if;
  update public.bonus_items set approved = p_approved, reviewed_by = p_actor, reviewed_at = now(), review_note = nullif(btrim(p_note), '')
   where id = p_bonus;
  if p_approved then perform public.bonus_release_if_sold(v_b.product_id); end if;
  perform public.audit(p_actor, 'bonus.review', p_bonus::text, jsonb_build_object('approved', p_approved));
end; $$;

-- Deletes a bonus buyers never had. Returns the private object keys for the API to delete.
create function public.admin_delete_bonus(p_actor uuid, p_bonus uuid)
returns table (object_key text) language plpgsql set search_path = public as $$
declare v_b public.bonus_items%rowtype;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_b from public.bonus_items where id = p_bonus for update;
  if not found then raise exception 'not_found: bonus' using errcode = 'P0001'; end if;
  delete from public.bonus_items where id = p_bonus; -- the guard refuses released bonuses
  update public.bonus_items set position = position - 1 where product_id = v_b.product_id and position > v_b.position;
  perform public.audit(p_actor, 'bonus.delete', p_bonus::text, jsonb_build_object('product_id', v_b.product_id, 'kind', v_b.kind));
  return query select k from unnest(array[v_b.master_key, v_b.media_key, v_b.thumb_key]) k where k is not null;
end; $$;

create function public.admin_reorder_bonuses(p_actor uuid, p_product uuid, p_ids uuid[])
returns void language plpgsql set search_path = public as $$
declare i int;
begin
  perform public.assert_staff(p_actor, array['editor']);
  perform 1 from public.products where id = p_product for update;
  if not found then raise exception 'not_found: product' using errcode = 'P0001'; end if;
  if (select count(*) from public.bonus_items where product_id = p_product) <> coalesce(array_length(p_ids, 1), 0)
     or (select count(distinct x) from unnest(p_ids) x) <> coalesce(array_length(p_ids, 1), 0)
     or exists (select 1 from unnest(p_ids) x where not exists (select 1 from public.bonus_items b where b.id = x and b.product_id = p_product)) then
    raise exception 'invalid_input: the new order must list every bonus of the product once' using errcode = 'P0001';
  end if;
  for i in 1..coalesce(array_length(p_ids, 1), 0) loop
    update public.bonus_items set position = i where id = p_ids[i];
  end loop;
  perform public.audit(p_actor, 'bonus.reorder', p_product::text, jsonb_build_object('count', coalesce(array_length(p_ids, 1), 0)));
end; $$;

-- Stopping a bonus for existing buyers: admin + recorded basis (rights holder request, legal reason).
create function public.admin_block_bonus(p_actor uuid, p_bonus uuid, p_basis text)
returns void language plpgsql set search_path = public as $$
begin
  perform public.assert_staff(p_actor, array['admin']);
  if p_basis is null or char_length(btrim(p_basis)) < 10 then
    raise exception 'invalid_input: legal/contract basis required' using errcode = 'P0001';
  end if;
  update public.bonus_items set blocked = true, blocked_reason = btrim(p_basis) where id = p_bonus;
  if not found then raise exception 'not_found: bonus' using errcode = 'P0001'; end if;
  perform public.audit(p_actor, 'bonus.block', p_bonus::text, jsonb_build_object('basis', btrim(p_basis)));
end; $$;

create function public.admin_unblock_bonus(p_actor uuid, p_bonus uuid, p_note text)
returns void language plpgsql set search_path = public as $$
begin
  perform public.assert_staff(p_actor, array['admin']);
  if p_note is null or char_length(btrim(p_note)) < 3 then
    raise exception 'invalid_input: note required' using errcode = 'P0001';
  end if;
  update public.bonus_items set blocked = false, blocked_reason = null where id = p_bonus and blocked;
  if not found then raise exception 'not_found: blocked bonus' using errcode = 'P0001'; end if;
  perform public.audit(p_actor, 'bonus.unblock', p_bonus::text, jsonb_build_object('note', btrim(p_note)));
end; $$;

-- ---------------------------------------------------------------- media worker results
-- Replaces the version in 20261225000100_photobook_marks.sql: adds 'bonus_process' and wallpaper
-- copies in 'photo_mark'. Everything else is delegated as before.
create or replace function public.finish_media_job(p_job uuid, p_attempt int, p_ok boolean, p_error text, p_result jsonb)
returns void language plpgsql set search_path = public as $$
declare v_j public.media_jobs%rowtype; v_m public.photobook_marks%rowtype; v_b public.bonus_items%rowtype;
        v_c jsonb; v_photo uuid; v_bonus uuid; v_key text; v_prefix text;
begin
  select * into v_j from public.media_jobs where id = p_job;
  if not found then return; end if;
  if v_j.kind not in ('photo_mark','photo_mark_purge','bonus_process') then
    perform public.finish_media_job_photo(p_job, p_attempt, p_ok, p_error, p_result);
    return;
  end if;
  select * into v_j from public.media_jobs where id = p_job for update;
  if v_j.state <> 'processing' or v_j.attempts <> p_attempt then return; end if;

  if v_j.kind = 'bonus_process' then
    select * into v_b from public.bonus_items where id = v_j.bonus_id for update;
    if not found or v_b.state not in ('queued','processing') then
      update public.media_jobs set state = case when p_ok then 'ready' else 'failed' end, result = p_result,
             last_error = case when p_ok then null else left(coalesce(p_error, 'unknown error'), 2000) end,
             locked_at = null, updated_at = now() where id = p_job;
      return;
    end if;
    if not p_ok then
      update public.media_jobs set state = 'failed', last_error = left(coalesce(p_error, 'unknown error'), 2000),
             result = p_result, locked_at = null, updated_at = now() where id = p_job;
      update public.bonus_items set state = 'failed' where id = v_b.id;
      return;
    end if;
    v_prefix := 'bonuses/' || v_b.product_id || '/' || v_b.id || '/';
    if p_result->>'mediaKey' is null or p_result->>'mediaKey' not like v_prefix || '%'
       or (p_result->>'thumbKey' is not null and p_result->>'thumbKey' not like v_prefix || '%')
       or (v_b.kind <> 'audio' and p_result->>'thumbKey' is null) then
      raise exception 'invalid_input: unexpected object key' using errcode = 'P0001';
    end if;
    update public.bonus_items
       set state = 'ready', media_key = p_result->>'mediaKey', thumb_key = p_result->>'thumbKey',
           media_bytes = (p_result->>'mediaBytes')::bigint,
           width = (p_result->>'width')::int, height = (p_result->>'height')::int,
           duration_ms = (p_result->>'durationMs')::int
     where id = v_b.id;
    update public.media_jobs set state = 'ready', result = p_result, last_error = null, locked_at = null, updated_at = now()
     where id = p_job;
    return;
  end if;

  select * into v_m from public.photobook_marks where order_id = v_j.order_id for update;
  if not found then
    update public.media_jobs set state = 'ready', result = p_result, locked_at = null, updated_at = now() where id = p_job;
    return;
  end if;

  if not p_ok then
    update public.media_jobs set state = 'failed', last_error = left(coalesce(p_error, 'unknown error'), 2000),
           result = p_result, locked_at = null, updated_at = now() where id = p_job;
    if v_j.kind = 'photo_mark' and v_m.state = 'queued' then
      update public.photobook_marks set state = 'failed', updated_at = now() where order_id = v_m.order_id;
    end if;
    return;
  end if;

  if v_j.kind = 'photo_mark' then
    if p_result->>'code' is distinct from v_m.code then
      raise exception 'invalid_input: purchase code mismatch' using errcode = 'P0001';
    end if;
    for v_c in select * from jsonb_array_elements(coalesce(p_result->'copies', '[]'::jsonb)) loop
      v_key := v_c->>'viewKey';
      if v_c ? 'bonusId' then
        v_bonus := (v_c->>'bonusId')::uuid;
        if not exists (select 1 from public.bonus_items where id = v_bonus and product_id = v_m.product_id and kind = 'wallpaper')
           or v_key is distinct from 'bonuses/' || v_m.product_id || '/' || v_bonus || '/m/' || v_m.order_id || '.jpg' then
          raise exception 'invalid_input: unexpected copy' using errcode = 'P0001';
        end if;
        insert into public.photobook_mark_copies(order_id, bonus_id, view_key) values (v_m.order_id, v_bonus, v_key)
        on conflict (order_id, bonus_id) where bonus_id is not null do update set view_key = excluded.view_key;
      else
        v_photo := (v_c->>'photoId')::uuid;
        if not exists (select 1 from public.photos where id = v_photo and product_id = v_m.product_id)
           or v_key is distinct from 'photos/' || v_m.product_id || '/' || v_photo || '/m/' || v_m.order_id || '.jpg' then
          raise exception 'invalid_input: unexpected copy' using errcode = 'P0001';
        end if;
        insert into public.photobook_mark_copies(order_id, photo_id, view_key) values (v_m.order_id, v_photo, v_key)
        on conflict (order_id, photo_id) where photo_id is not null do update set view_key = excluded.view_key;
      end if;
    end loop;
    update public.photobook_marks set state = 'ready', ready_at = now(), updated_at = now(), purged_at = null
     where order_id = v_m.order_id;
    update public.media_jobs set state = 'ready', result = p_result, last_error = null, locked_at = null, updated_at = now()
     where id = p_job;
    -- Refunded (or the account deleted) while the copies were being made: remove them again.
    if not public.photobook_order_markable(v_m.order_id) then perform public.queue_photobook_purge(v_m.order_id); end if;
    return;
  end if;

  -- photo_mark_purge: the worker reports the keys it deleted.
  delete from public.photobook_mark_copies
   where order_id = v_m.order_id
     and view_key in (select jsonb_array_elements_text(coalesce(p_result->'deleted', '[]'::jsonb)));
  update public.media_jobs set state = 'ready', result = p_result, last_error = null, locked_at = null, updated_at = now()
   where id = p_job;
  if exists (select 1 from public.photobook_mark_copies where order_id = v_m.order_id) then
    update public.media_jobs set state = 'queued', updated_at = now() where id = p_job; -- copies added meanwhile
  else
    update public.photobook_marks set state = 'purged', purged_at = now(), updated_at = now() where order_id = v_m.order_id;
  end if;
end; $$;

revoke execute on function public.bonus_release_if_sold(uuid) from public, anon, authenticated;
revoke execute on function public.bonus_items_guard() from public, anon, authenticated;
revoke execute on function public.orders_release_bonuses() from public, anon, authenticated;
revoke execute on function public.has_bonus_access(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.bonus_wallpapers_visible(uuid) from public, anon, authenticated;
revoke execute on function public.photobook_order_markable(uuid) from public, anon, authenticated;
revoke execute on function public.admin_begin_bonus_upload(uuid, uuid, text, bigint, text, text) from public, anon, authenticated;
revoke execute on function public.admin_complete_bonus_upload(uuid, uuid, bigint) from public, anon, authenticated;
revoke execute on function public.admin_retry_bonus(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.admin_set_bonus_text(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke execute on function public.admin_review_bonus(uuid, uuid, boolean, text) from public, anon, authenticated;
revoke execute on function public.admin_delete_bonus(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.admin_reorder_bonuses(uuid, uuid, uuid[]) from public, anon, authenticated;
revoke execute on function public.admin_block_bonus(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.admin_unblock_bonus(uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.finish_media_job(uuid, int, boolean, text, jsonb) from public, anon, authenticated;
