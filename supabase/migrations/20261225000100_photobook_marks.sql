-- Per-buyer watermarked photobook copies (Phase2 P2-7, ADR-0021).
--
-- Every paid photobook order (premium or photobook-only) gets a random purchase code (8 characters,
-- Crockford base32; it says nothing about the buyer). The media worker writes the code, not meant to be seen,
-- into two corners of each viewing copy and stores one copy per order under
-- photos/<product>/<photo>/m/<order>.jpg (private bucket). Buyers are only ever served their own
-- copies; the unmarked viewing copy stays for the CMS reviewers. Staff can find the order from a code
-- found in a leaked photo (order search). Refunds, revocations and account deletion remove the copies.

-- ---------------------------------------------------------------- tables
create table public.photobook_marks (
  order_id uuid primary key references public.orders(id) on delete cascade,
  product_id uuid not null references public.products(id),
  code text not null unique check (code ~ '^[0-9A-HJKMNP-TV-Z]{8}$'),
  state text not null default 'queued' check (state in ('queued','ready','failed','purged')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ready_at timestamptz,
  purged_at timestamptz
);
create table public.photobook_mark_copies (
  order_id uuid not null references public.photobook_marks(order_id) on delete cascade,
  photo_id uuid not null references public.photos(id) on delete cascade,
  view_key text not null unique,
  primary key (order_id, photo_id)
);
alter table public.photobook_marks enable row level security;
alter table public.photobook_mark_copies enable row level security;
alter table public.photobook_marks force row level security;
alter table public.photobook_mark_copies force row level security;

-- ---------------------------------------------------------------- media jobs per order
alter table public.media_jobs add column order_id uuid references public.orders(id) on delete cascade;
alter table public.media_jobs drop constraint media_jobs_kind_check;
alter table public.media_jobs add constraint media_jobs_kind_check
  check (kind in ('transcode_delivery','make_preview','probe','photo_process','photo_mark','photo_mark_purge'));
alter table public.media_jobs drop constraint media_jobs_one_source;
alter table public.media_jobs add constraint media_jobs_one_source
  check (num_nonnulls(source_asset_id, photo_id, order_id) = 1
         and ((kind = 'photo_process') = (photo_id is not null))
         and ((kind in ('photo_mark','photo_mark_purge')) = (order_id is not null)));
create unique index media_jobs_order on public.media_jobs(order_id, kind) where order_id is not null;

-- ---------------------------------------------------------------- helpers
-- 40 random bits of a v4 UUID (core Postgres, no extension schema needed) as 8 base32 symbols.
create function public.new_photobook_mark_code()
returns text language plpgsql volatile set search_path = public as $$
declare a constant text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; b bytea := uuid_send(gen_random_uuid()); n bigint := 0; s text := ''; i int;
begin
  for i in 0..4 loop n := n * 256 + get_byte(b, i); end loop;
  for i in 1..8 loop s := substr(a, (n % 32)::int + 1, 1) || s; n := n / 32; end loop;
  return s;
end; $$;

-- A copy is made (and kept) only for a paid photobook order that still belongs to someone.
create function public.photobook_order_markable(p_order uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.orders o join public.products p on p.id = o.product_id
                  where o.id = p_order and o.user_id is not null and o.state in ('paid','partially_refunded')
                    and p.kind in ('premium','photobook'));
$$;

-- Creates the order's code and queues its copies; idempotent. Returns the mark state, or null when
-- the order is not markable. p_force re-queues a ready mark (a copy is missing).
create function public.queue_photobook_mark(p_order uuid, p_force boolean default false)
returns text language plpgsql set search_path = public as $$
declare v_m public.photobook_marks%rowtype; v_job public.media_jobs%rowtype; v_product uuid;
begin
  if not public.photobook_order_markable(p_order) then return null; end if;
  select product_id into v_product from public.orders where id = p_order;
  select * into v_m from public.photobook_marks where order_id = p_order for update;
  while not found loop
    begin
      insert into public.photobook_marks(order_id, product_id, code)
      values (p_order, v_product, public.new_photobook_mark_code()) returning * into v_m;
    exception when unique_violation then
      null; -- a code collision, or the same order inserted concurrently: look again / retry
    end;
    select * into v_m from public.photobook_marks where order_id = p_order for update;
  end loop;
  if v_m.state = 'purged' then return 'purged'; end if;
  if v_m.state = 'ready' and not p_force then return 'ready'; end if;

  select * into v_job from public.media_jobs where order_id = p_order and kind = 'photo_mark' for update;
  if not found then
    insert into public.media_jobs(order_id, kind) values (p_order, 'photo_mark');
    update public.photobook_marks set state = 'queued', updated_at = now() where order_id = p_order;
    return 'queued';
  end if;
  -- A failed job is retried after a pause; a forced one as soon as it is not running.
  if v_job.state in ('failed','ready') and (p_force or (v_m.state = 'failed' and v_job.updated_at < now() - interval '5 minutes')) then
    update public.media_jobs set state = 'queued', last_error = null, locked_at = null, updated_at = now() where id = v_job.id;
    update public.photobook_marks set state = 'queued', updated_at = now() where order_id = p_order;
    return 'queued';
  end if;
  return v_m.state;
end; $$;

-- Queues the removal of an order's copies (refund, revocation, account deletion).
create function public.queue_photobook_purge(p_order uuid)
returns void language plpgsql set search_path = public as $$
begin
  perform 1 from public.photobook_marks where order_id = p_order and state <> 'purged' for update;
  if not found then return; end if;
  insert into public.media_jobs(order_id, kind) values (p_order, 'photo_mark_purge')
  on conflict (order_id, kind) where order_id is not null
  do update set state = 'queued', last_error = null, locked_at = null, updated_at = now()
     where public.media_jobs.state <> 'processing';
end; $$;

-- Paid → make the copies; no longer paid (full refund, revocation) or no owner (account deleted:
-- orders.user_id is set to null) → remove them.
create function public.orders_photobook_marks()
returns trigger language plpgsql set search_path = public as $$
declare v_was boolean; v_now boolean;
begin
  v_now := NEW.user_id is not null and NEW.state in ('paid','partially_refunded');
  v_was := TG_OP = 'UPDATE' and OLD.user_id is not null and OLD.state in ('paid','partially_refunded');
  if v_now and not v_was then
    perform public.queue_photobook_mark(NEW.id);
  elsif v_was and not v_now then
    perform public.queue_photobook_purge(NEW.id);
  end if;
  return null;
end; $$;
create trigger orders_photobook_marks after insert or update of state, user_id on public.orders
  for each row execute function public.orders_photobook_marks();

-- ---------------------------------------------------------------- media worker results
-- Same as before for the other kinds. The worker reports the copies it wrote; each key must be
-- exactly photos/<product>/<photo>/m/<order>.jpg for a photo of the order's product.
alter function public.finish_media_job(uuid, int, boolean, text, jsonb) rename to finish_media_job_photo;

create function public.finish_media_job(p_job uuid, p_attempt int, p_ok boolean, p_error text, p_result jsonb)
returns void language plpgsql set search_path = public as $$
declare v_j public.media_jobs%rowtype; v_m public.photobook_marks%rowtype; v_c jsonb; v_photo uuid; v_key text;
begin
  select * into v_j from public.media_jobs where id = p_job;
  if not found then return; end if;
  if v_j.kind not in ('photo_mark','photo_mark_purge') then
    perform public.finish_media_job_photo(p_job, p_attempt, p_ok, p_error, p_result);
    return;
  end if;
  select * into v_j from public.media_jobs where id = p_job for update;
  if v_j.state <> 'processing' or v_j.attempts <> p_attempt then return; end if;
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
      v_photo := (v_c->>'photoId')::uuid;
      v_key := v_c->>'viewKey';
      if not exists (select 1 from public.photos where id = v_photo and product_id = v_m.product_id)
         or v_key is distinct from 'photos/' || v_m.product_id || '/' || v_photo || '/m/' || v_m.order_id || '.jpg' then
        raise exception 'invalid_input: unexpected copy' using errcode = 'P0001';
      end if;
      insert into public.photobook_mark_copies(order_id, photo_id, view_key) values (v_m.order_id, v_photo, v_key)
      on conflict (order_id, photo_id) do update set view_key = excluded.view_key;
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

revoke execute on function public.new_photobook_mark_code() from public, anon, authenticated;
revoke execute on function public.photobook_order_markable(uuid) from public, anon, authenticated;
revoke execute on function public.queue_photobook_mark(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.queue_photobook_purge(uuid) from public, anon, authenticated;
revoke execute on function public.orders_photobook_marks() from public, anon, authenticated;
revoke execute on function public.finish_media_job_photo(uuid, int, boolean, text, jsonb) from public, anon, authenticated;
revoke execute on function public.finish_media_job(uuid, int, boolean, text, jsonb) from public, anon, authenticated;
