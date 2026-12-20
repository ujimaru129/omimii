-- Scene photos in 写真集＋ボイス works (2026-12-20, operator, ADR-0045).
-- From a time in a voice track, the player shows one photo of the same work's photobook, so the
-- buyer sees the photos while listening. Set per track in the CMS by time ("0:00 写真1, 2:30 写真2").
-- How the photos are shown, not what is sold (the photos and the audio stay fixed once sold), so the
-- scenes can be changed after release too; every change is audited. Buyers get them only with the
-- photobook (getPhotobook), and only for photos that passed review and are not blocked.

create table public.photo_scenes (
  product_id uuid not null,
  track_id uuid not null,
  start_ms integer not null check (start_ms >= 0),
  photo_id uuid not null references public.photos(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (product_id, track_id, start_ms),
  foreign key (product_id, track_id) references public.product_tracks(product_id, track_id) on delete cascade
);
create index photo_scenes_photo on public.photo_scenes(photo_id);
alter table public.photo_scenes enable row level security;
alter table public.photo_scenes force row level security;
revoke all on public.photo_scenes from public, anon, authenticated;

-- The photo must be one of the work's own photos (a direct INSERT cannot point elsewhere either).
create function public.photo_scenes_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if not exists (select 1 from public.photos where id = NEW.photo_id and product_id = NEW.product_id) then
    raise exception 'invalid_input: a scene photo must belong to the same work' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.products where id = NEW.product_id and kind = 'premium') then
    raise exception 'invalid_input: scene photos are for 写真集＋ボイス works only' using errcode = 'P0001';
  end if;
  return NEW;
end; $$;
create trigger photo_scenes_guard before insert or update on public.photo_scenes
  for each row execute function public.photo_scenes_guard();

-- Replaces the scenes of one track of one work. p_scenes: [{"startMs": int, "photoId": uuid}, ...].
create function public.admin_set_track_scenes(p_actor uuid, p_product uuid, p_track uuid, p_scenes jsonb)
returns int language plpgsql set search_path = public as $$
declare v_kind text; v_duration int; v_count int; v_bad int;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select kind into v_kind from public.products where id = p_product for update;
  if not found then raise exception 'not_found: product' using errcode = 'P0001'; end if;
  if v_kind <> 'premium' then
    raise exception 'invalid_input: scene photos are for 写真集＋ボイス works only' using errcode = 'P0001';
  end if;
  select t.duration_ms into v_duration from public.product_tracks pt join public.tracks t on t.id = pt.track_id
   where pt.product_id = p_product and pt.track_id = p_track;
  if not found then raise exception 'not_found: track in this work' using errcode = 'P0001'; end if;
  if p_scenes is null or jsonb_typeof(p_scenes) <> 'array' then
    raise exception 'invalid_input: scenes must be a list' using errcode = 'P0001';
  end if;
  v_count := jsonb_array_length(p_scenes);
  if v_count > 100 then raise exception 'invalid_input: at most 100 scenes per track' using errcode = 'P0001'; end if;
  select count(*) into v_bad from jsonb_array_elements(p_scenes) e
   where jsonb_typeof(e->'startMs') <> 'number' or jsonb_typeof(e->'photoId') <> 'string'
      or (e->>'startMs')::numeric <> floor((e->>'startMs')::numeric)
      or (e->>'startMs')::numeric < 0 or (e->>'startMs')::numeric >= v_duration;
  if v_bad > 0 then
    raise exception 'invalid_input: a scene starts outside the track' using errcode = 'P0001';
  end if;
  if (select count(distinct (e->>'startMs')::int) from jsonb_array_elements(p_scenes) e) <> v_count then
    raise exception 'invalid_input: scenes must start at different times' using errcode = 'P0001';
  end if;
  if exists (select 1 from jsonb_array_elements(p_scenes) e
              where not exists (select 1 from public.photos ph where ph.id::text = lower(e->>'photoId') and ph.product_id = p_product and ph.state = 'ready')) then
    raise exception 'invalid_input: a scene photo must be a processed photo of this work' using errcode = 'P0001';
  end if;
  delete from public.photo_scenes where product_id = p_product and track_id = p_track;
  insert into public.photo_scenes(product_id, track_id, start_ms, photo_id)
    select p_product, p_track, (e->>'startMs')::int, (e->>'photoId')::uuid from jsonb_array_elements(p_scenes) e;
  perform public.audit(p_actor, 'photo.scenes', p_product::text, jsonb_build_object('track_id', p_track, 'count', v_count));
  return v_count;
end; $$;

revoke execute on function public.admin_set_track_scenes(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.photo_scenes_guard() from public, anon, authenticated;
