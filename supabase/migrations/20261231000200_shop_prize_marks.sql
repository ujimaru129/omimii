-- Purchase-code copies of lottery wallpaper prizes (ADR-0031 §6, open-questions B39).
--
-- A digital lottery's wallpaper prize was served as the one reviewed file, so a leaked copy could not
-- be traced. Now every paid shop order that won a wallpaper gets its own purchase code (8 characters,
-- Crockford base32, the same alphabet and code space as photobook_marks — a code names exactly one
-- order of either kind) and the media worker writes one marked copy per wallpaper it won under
--   bonuses/<product>/<bonus>/s/<shop order>.jpg   (private bucket).
-- Winners are only ever served their own copy. Refunds, revocations and account deletion remove the
-- copies (a file already saved on a device cannot be taken back).

-- ---------------------------------------------------------------- tables
create table public.shop_marks (
  order_id uuid primary key references public.shop_orders(id) on delete cascade,
  code text not null unique check (code ~ '^[0-9A-HJKMNP-TV-Z]{8}$'),
  state text not null default 'queued' check (state in ('queued','ready','failed','purged')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  ready_at timestamptz,
  purged_at timestamptz
);
create table public.shop_mark_copies (
  order_id uuid not null references public.shop_marks(order_id) on delete cascade,
  bonus_id uuid not null references public.bonus_items(id) on delete cascade,
  view_key text not null unique,
  primary key (order_id, bonus_id)
);
alter table public.shop_marks enable row level security;
alter table public.shop_mark_copies enable row level security;
alter table public.shop_marks force row level security;
alter table public.shop_mark_copies force row level security;
revoke all on public.shop_marks from public, anon, authenticated;
revoke all on public.shop_mark_copies from public, anon, authenticated;

-- One code space for both kinds of order: staff look a leaked code up without knowing its kind.
create function public.purchase_code_unique() returns trigger
language plpgsql set search_path = public as $$
begin
  -- Serialise code inserts of both tables so two orders cannot take the same code at once.
  perform pg_advisory_xact_lock(hashtextextended('purchasecode:' || NEW.code, 0));
  if TG_TABLE_NAME = 'shop_marks' and exists (select 1 from public.photobook_marks where code = NEW.code)
     or TG_TABLE_NAME = 'photobook_marks' and exists (select 1 from public.shop_marks where code = NEW.code) then
    raise exception 'purchase code taken' using errcode = '23505'; -- unique_violation: callers retry
  end if;
  return NEW;
end; $$;
create trigger purchase_code_unique before insert or update of code on public.shop_marks
  for each row execute function public.purchase_code_unique();
create trigger purchase_code_unique before insert or update of code on public.photobook_marks
  for each row execute function public.purchase_code_unique();

-- ---------------------------------------------------------------- media jobs per shop order
alter table public.media_jobs add column shop_order_id uuid references public.shop_orders(id) on delete cascade;
alter table public.media_jobs drop constraint media_jobs_kind_check;
alter table public.media_jobs add constraint media_jobs_kind_check
  check (kind in ('transcode_delivery','make_preview','probe','photo_process','photo_mark','photo_mark_purge','bonus_process',
                  'shop_mark','shop_mark_purge'));
alter table public.media_jobs drop constraint media_jobs_one_source;
alter table public.media_jobs add constraint media_jobs_one_source
  check (num_nonnulls(source_asset_id, photo_id, order_id, bonus_id, shop_order_id) = 1
         and ((kind = 'photo_process') = (photo_id is not null))
         and ((kind in ('photo_mark','photo_mark_purge')) = (order_id is not null))
         and ((kind = 'bonus_process') = (bonus_id is not null))
         and ((kind in ('shop_mark','shop_mark_purge')) = (shop_order_id is not null)));
create unique index media_jobs_shop_order on public.media_jobs(shop_order_id, kind) where shop_order_id is not null;

-- ---------------------------------------------------------------- helpers
-- Wallpapers this order won and still holds (the copies a mark job makes / keeps).
create function public.shop_order_wallpapers(p_order uuid)
returns table(bonus_id uuid, product_id uuid, media_key text)
language sql stable set search_path = public as $$
  select distinct b.id, b.product_id, b.media_key
    from public.lottery_draws d
    join public.lottery_prizes lp on lp.id = d.prize_id
    join public.bonus_items b on b.id = lp.bonus_id
   where d.order_id = p_order and d.revoked_at is null
     and b.kind = 'wallpaper' and b.state = 'ready' and b.approved and not b.blocked;
$$;

-- A copy is made (and kept) only for a paid order that still belongs to someone and won a wallpaper.
create function public.shop_order_markable(p_order uuid)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.shop_orders o
                  where o.id = p_order and o.user_id is not null and o.state in ('paid','partially_refunded'))
     and exists (select 1 from public.shop_order_wallpapers(p_order));
$$;

-- Creates the order's code and queues its copies; idempotent. Returns the mark state, or null when
-- the order is not markable. p_force re-queues a ready mark (a copy is missing).
create function public.queue_shop_mark(p_order uuid, p_force boolean default false)
returns text language plpgsql set search_path = public as $$
declare v_m public.shop_marks%rowtype; v_job public.media_jobs%rowtype;
begin
  if not public.shop_order_markable(p_order) then return null; end if;
  select * into v_m from public.shop_marks where order_id = p_order for update;
  while not found loop
    begin
      insert into public.shop_marks(order_id, code) values (p_order, public.new_photobook_mark_code()) returning * into v_m;
    exception when unique_violation then
      null; -- a code collision (either table), or the same order inserted concurrently: look again / retry
    end;
    select * into v_m from public.shop_marks where order_id = p_order for update;
  end loop;
  -- Purged but markable again: a blocked wallpaper was unblocked. Make the copies again.
  if v_m.state = 'purged' then p_force := true; end if;
  if v_m.state = 'ready' and not p_force then return 'ready'; end if;

  select * into v_job from public.media_jobs where shop_order_id = p_order and kind = 'shop_mark' for update;
  if not found then
    insert into public.media_jobs(shop_order_id, kind) values (p_order, 'shop_mark');
    update public.shop_marks set state = 'queued', updated_at = now() where order_id = p_order;
    return 'queued';
  end if;
  if v_job.state in ('failed','ready') and (p_force or (v_m.state = 'failed' and v_job.updated_at < now() - interval '5 minutes')) then
    update public.media_jobs set state = 'queued', last_error = null, locked_at = null, updated_at = now() where id = v_job.id;
    update public.shop_marks set state = 'queued', updated_at = now() where order_id = p_order;
    return 'queued';
  end if;
  return v_m.state;
end; $$;

-- Queues the removal of an order's copies (refund, revocation, account deletion).
create function public.queue_shop_mark_purge(p_order uuid)
returns void language plpgsql set search_path = public as $$
begin
  perform 1 from public.shop_marks where order_id = p_order and state <> 'purged' for update;
  if not found then return; end if;
  insert into public.media_jobs(shop_order_id, kind) values (p_order, 'shop_mark_purge')
  on conflict (shop_order_id, kind) where shop_order_id is not null
  do update set state = 'queued', last_error = null, locked_at = null, updated_at = now()
     where public.media_jobs.state <> 'processing';
end; $$;

-- Draws are written inside apply_verified_shop_payment() after the order is paid: a wallpaper won
-- starts its copy at once (the winner usually opens the prize right away).
create function public.lottery_draws_queue_mark()
returns trigger language plpgsql set search_path = public as $$
begin
  if exists (select 1 from public.lottery_prizes lp join public.bonus_items b on b.id = lp.bonus_id
              where lp.id = NEW.prize_id and b.kind = 'wallpaper') then
    perform public.queue_shop_mark(NEW.order_id);
  end if;
  return null;
end; $$;
create trigger lottery_draws_queue_mark after insert on public.lottery_draws
  for each row execute function public.lottery_draws_queue_mark();

-- No longer paid (full refund, revocation) or no owner (account deleted) → remove the copies.
create function public.shop_orders_purge_marks()
returns trigger language plpgsql set search_path = public as $$
begin
  if OLD.user_id is not null and OLD.state in ('paid','partially_refunded')
     and not (NEW.user_id is not null and NEW.state in ('paid','partially_refunded')) then
    perform public.queue_shop_mark_purge(NEW.id);
  end if;
  return null;
end; $$;
create trigger shop_orders_purge_marks after update of state, user_id on public.shop_orders
  for each row execute function public.shop_orders_purge_marks();

-- A wallpaper blocked by an admin: its copies go too (the winners see a placeholder).
create function public.bonus_block_purge_shop_marks()
returns trigger language plpgsql set search_path = public as $$
declare v_order uuid;
begin
  if NEW.blocked and not OLD.blocked and NEW.kind = 'wallpaper' then
    for v_order in select distinct c.order_id from public.shop_mark_copies c where c.bonus_id = NEW.id loop
      perform public.queue_shop_mark_purge(v_order);
    end loop;
  end if;
  return null;
end; $$;
create trigger bonus_block_purge_shop_marks after update of blocked on public.bonus_items
  for each row execute function public.bonus_block_purge_shop_marks();

-- ---------------------------------------------------------------- media worker results
-- Same as before for the other kinds. shop_mark: each copy must be exactly
-- bonuses/<product>/<bonus>/s/<order>.jpg for a wallpaper the order won and still holds.
-- shop_mark_purge: the worker reports the keys it deleted; copies the order still holds stay
-- (a purge after a block removes only the blocked wallpaper's copy).
alter function public.finish_media_job(uuid, int, boolean, text, jsonb) rename to finish_media_job_bonus;

create function public.finish_media_job(p_job uuid, p_attempt int, p_ok boolean, p_error text, p_result jsonb)
returns void language plpgsql set search_path = public as $$
declare v_j public.media_jobs%rowtype; v_m public.shop_marks%rowtype; v_c jsonb; v_bonus uuid; v_key text; v_product uuid;
begin
  select * into v_j from public.media_jobs where id = p_job;
  if not found then return; end if;
  if v_j.kind not in ('shop_mark','shop_mark_purge') then
    perform public.finish_media_job_bonus(p_job, p_attempt, p_ok, p_error, p_result);
    return;
  end if;
  select * into v_j from public.media_jobs where id = p_job for update;
  if v_j.state <> 'processing' or v_j.attempts <> p_attempt then return; end if;
  select * into v_m from public.shop_marks where order_id = v_j.shop_order_id for update;
  if not found then
    update public.media_jobs set state = 'ready', result = p_result, locked_at = null, updated_at = now() where id = p_job;
    return;
  end if;

  if not p_ok then
    update public.media_jobs set state = 'failed', last_error = left(coalesce(p_error, 'unknown error'), 2000),
           result = p_result, locked_at = null, updated_at = now() where id = p_job;
    if v_j.kind = 'shop_mark' and v_m.state = 'queued' then
      update public.shop_marks set state = 'failed', updated_at = now() where order_id = v_m.order_id;
    end if;
    return;
  end if;

  if v_j.kind = 'shop_mark' then
    if p_result->>'code' is distinct from v_m.code then
      raise exception 'invalid_input: purchase code mismatch' using errcode = 'P0001';
    end if;
    for v_c in select * from jsonb_array_elements(coalesce(p_result->'copies', '[]'::jsonb)) loop
      v_bonus := (v_c->>'bonusId')::uuid;
      v_key := v_c->>'viewKey';
      select w.product_id into v_product from public.shop_order_wallpapers(v_m.order_id) w where w.bonus_id = v_bonus;
      if v_product is null
         or v_key is distinct from 'bonuses/' || v_product || '/' || v_bonus || '/s/' || v_m.order_id || '.jpg' then
        raise exception 'invalid_input: unexpected copy' using errcode = 'P0001';
      end if;
      insert into public.shop_mark_copies(order_id, bonus_id, view_key) values (v_m.order_id, v_bonus, v_key)
      on conflict (order_id, bonus_id) do update set view_key = excluded.view_key;
      v_product := null;
    end loop;
    update public.shop_marks set state = 'ready', ready_at = now(), updated_at = now(), purged_at = null
     where order_id = v_m.order_id;
    update public.media_jobs set state = 'ready', result = p_result, last_error = null, locked_at = null, updated_at = now()
     where id = p_job;
    -- Refunded (or the account deleted) while the copies were being made: remove them again.
    if not public.shop_order_markable(v_m.order_id) then perform public.queue_shop_mark_purge(v_m.order_id); end if;
    return;
  end if;

  -- shop_mark_purge
  delete from public.shop_mark_copies
   where order_id = v_m.order_id
     and view_key in (select jsonb_array_elements_text(coalesce(p_result->'deleted', '[]'::jsonb)));
  update public.media_jobs set state = 'ready', result = p_result, last_error = null, locked_at = null, updated_at = now()
   where id = p_job;
  if exists (select 1 from public.shop_mark_copies c where c.order_id = v_m.order_id
                and (not public.shop_order_markable(v_m.order_id)
                     or c.bonus_id not in (select w.bonus_id from public.shop_order_wallpapers(v_m.order_id) w))) then
    update public.media_jobs set state = 'queued', updated_at = now() where id = p_job; -- copies added meanwhile
  elsif not exists (select 1 from public.shop_mark_copies where order_id = v_m.order_id) then
    update public.shop_marks set state = 'purged', purged_at = now(), updated_at = now() where order_id = v_m.order_id;
  end if;
end; $$;

-- ---------------------------------------------------------------- privileges (service role only)
revoke execute on function public.purchase_code_unique() from public, anon, authenticated;
revoke execute on function public.shop_order_wallpapers(uuid) from public, anon, authenticated;
revoke execute on function public.shop_order_markable(uuid) from public, anon, authenticated;
revoke execute on function public.queue_shop_mark(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.queue_shop_mark_purge(uuid) from public, anon, authenticated;
revoke execute on function public.lottery_draws_queue_mark() from public, anon, authenticated;
revoke execute on function public.shop_orders_purge_marks() from public, anon, authenticated;
revoke execute on function public.bonus_block_purge_shop_marks() from public, anon, authenticated;
revoke execute on function public.finish_media_job_bonus(uuid, int, boolean, text, jsonb) from public, anon, authenticated;
revoke execute on function public.finish_media_job(uuid, int, boolean, text, jsonb) from public, anon, authenticated;
