-- Phase2 P2-2: playlists (ADR-0016).
-- A playlist is the listener's own ordering of tracks they bought. It never grants anything: a track
-- needs an active entitlement (has_track_access) to be ADDED, and playback keeps asking the media API
-- per track. A track refunded later stays in the list (reordering must not fail because of it) and the
-- API reports it as not playable, the same way the library does.

create table public.playlists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (
    char_length(name) between 1 and 40 and name = btrim(name) and name !~ '[\x01-\x1f\x7f-\x9f]'
  ),
  version int not null default 1 check (version > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index playlists_user_idx on public.playlists(user_id, updated_at desc);

create table public.playlist_items (
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  track_id uuid not null references public.tracks(id),
  position int not null check (position between 0 and 199),
  added_at timestamptz not null default now(),
  primary key (playlist_id, track_id),
  -- Deferred so a reorder can rewrite every position in one transaction.
  constraint playlist_items_position_key unique (playlist_id, position) deferrable initially deferred
);

alter table public.playlists enable row level security;
alter table public.playlists force row level security;
alter table public.playlist_items enable row level security;
alter table public.playlist_items force row level security;

-- Create (p_playlist null) or replace name + order (rename, reorder, remove) under optimistic locking.
-- Limits: 20 playlists per user, 200 tracks per playlist, no duplicates.
create function public.playlist_save(
  p_user uuid, p_playlist uuid, p_name text, p_tracks uuid[], p_expected_version int, p_environment text
) returns table (saved_id uuid, saved_version int)
language plpgsql set search_path = public as $$
declare
  v_id uuid;
  v_version int;
  v_old uuid[] := '{}';
  v_bad uuid;
begin
  p_tracks := coalesce(p_tracks, '{}');
  if cardinality(p_tracks) > 200 then
    raise exception 'invalid_input: at most 200 tracks' using errcode = 'P0001';
  end if;
  if (select count(distinct x) from unnest(p_tracks) x) <> cardinality(p_tracks) then
    raise exception 'invalid_input: a track can be in a playlist only once' using errcode = 'P0001';
  end if;

  if p_playlist is null then
    -- Serialize creations per user so two concurrent requests cannot both pass the count check.
    perform pg_advisory_xact_lock(hashtextextended('playlists:' || p_user::text, 0));
    if (select count(*) from public.playlists where user_id = p_user) >= 20 then
      raise exception 'playlist_limit: at most 20 playlists' using errcode = 'P0001';
    end if;
  else
    select pl.version into v_version from public.playlists pl where pl.id = p_playlist and pl.user_id = p_user for update;
    if not found then
      raise exception 'not_found: playlist' using errcode = 'P0001';
    end if;
    if p_expected_version is distinct from v_version then
      raise exception 'version_conflict: the playlist was changed elsewhere' using errcode = 'P0001';
    end if;
    select coalesce(array_agg(i.track_id), '{}') into v_old from public.playlist_items i where i.playlist_id = p_playlist;
  end if;

  -- Tracks new to the list need an active entitlement now (not a client claim: grants come only from
  -- apply_verified_purchase). Tracks already in the list may stay after a refund.
  select x into v_bad from unnest(p_tracks) x where not (x = any(v_old)) and not public.has_track_access(p_user, x, p_environment) limit 1;
  if v_bad is not null then
    raise exception 'forbidden: track is not in the library' using errcode = 'P0001';
  end if;

  if p_playlist is null then
    insert into public.playlists(user_id, name) values (p_user, p_name) returning id, version into v_id, v_version;
  else
    v_id := p_playlist;
    update public.playlists set name = p_name, version = version + 1, updated_at = now()
     where id = v_id returning version into v_version;
    delete from public.playlist_items i where i.playlist_id = v_id and not (i.track_id = any(p_tracks));
  end if;

  insert into public.playlist_items(playlist_id, track_id, position)
  select v_id, x.track_id, (x.ord - 1)::int from unnest(p_tracks) with ordinality as x(track_id, ord)
  on conflict on constraint playlist_items_pkey do update set position = excluded.position;

  return query select v_id, v_version;
end; $$;

-- Append one track (the library's "add to playlist"). Idempotent: a track already in the list is a no-op.
create function public.playlist_add(p_user uuid, p_playlist uuid, p_track uuid, p_environment text)
returns table (saved_id uuid, saved_version int)
language plpgsql set search_path = public as $$
declare
  v_version int;
  v_count int;
begin
  select pl.version into v_version from public.playlists pl where pl.id = p_playlist and pl.user_id = p_user for update;
  if not found then
    raise exception 'not_found: playlist' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.playlist_items i where i.playlist_id = p_playlist and i.track_id = p_track) then
    return query select p_playlist, v_version;
    return;
  end if;
  select count(*) into v_count from public.playlist_items i where i.playlist_id = p_playlist;
  if v_count >= 200 then
    raise exception 'playlist_limit: at most 200 tracks' using errcode = 'P0001';
  end if;
  if not public.has_track_access(p_user, p_track, p_environment) then
    raise exception 'forbidden: track is not in the library' using errcode = 'P0001';
  end if;
  insert into public.playlist_items(playlist_id, track_id, position) values (p_playlist, p_track, v_count);
  update public.playlists set version = version + 1, updated_at = now() where id = p_playlist returning version into v_version;
  return query select p_playlist, v_version;
end; $$;

-- Account deletion (T26) also removes playlists: they are personal data with no retention need.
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
  update public.device_licenses set revoked_at = now() where user_id = p_user and revoked_at is null;
  delete from public.profiles where id = p_user;
  return v_id;
end; $$;

revoke all on public.playlists, public.playlist_items from public, anon, authenticated;
revoke execute on function public.playlist_save(uuid, uuid, text, uuid[], int, text) from public, anon, authenticated;
revoke execute on function public.playlist_add(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke execute on function public.begin_account_deletion(uuid) from public, anon, authenticated;
