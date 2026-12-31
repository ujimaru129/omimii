-- Artwork colour (2026-12-31, ADR-0048 §2). One colour per image, used by the apps and the Web store
-- as the ground of the product page, the player and the photobook page: the average colour of the
-- bottom quarter of the visible image (a square crop of the track artwork, a 2:3 crop of a photobook
-- photo), darkened with its hue kept until white text on it has a contrast of at least 4.5:1.
-- Computed by the media worker (jobs/transcode, sharp) and returned by the catalog API as `artColor`.
--
--   tracks.art_color  from the uploaded artwork (artwork/tracks/<track>/<uuid>.<ext> in the public
--                     bucket). The worker fills it shortly after the upload (idle sweep) and the
--                     backfill command fills older rows. Cleared whenever the artwork changes.
--   photos.art_color  from the photo's thumbnail, made by the photo_process job (reported in its result)
--                     or by the backfill for photos processed before this.
-- art_color_source is the image the colour was taken from (the artwork URL / the thumbnail key). It is
-- also set when the image could not be read, with art_color null, so a broken image is not retried
-- forever; a new image clears both.

alter table public.tracks add column art_color text check (art_color ~ '^#[0-9A-F]{6}$');
alter table public.tracks add column art_color_source text;
alter table public.photos add column art_color text check (art_color ~ '^#[0-9A-F]{6}$');
alter table public.photos add column art_color_source text;

-- A new (or removed) artwork: the old colour no longer describes it.
create function public.tracks_art_color_reset() returns trigger
language plpgsql set search_path = public as $$
begin
  if NEW.artwork_url is distinct from OLD.artwork_url then
    NEW.art_color := null;
    NEW.art_color_source := null;
  end if;
  return NEW;
end; $$;
create trigger tracks_art_color_reset before update of artwork_url on public.tracks
  for each row execute function public.tracks_art_color_reset();

-- The worker reports what it computed. It is stored only while the track still has that artwork
-- (an upload in the meantime wins). p_color null: the image could not be read (not retried).
create function public.set_track_art_color(p_track uuid, p_source text, p_color text)
returns boolean language plpgsql set search_path = public as $$
declare v_n int;
begin
  if p_color is not null and p_color !~ '^#[0-9A-F]{6}$' then
    raise exception 'invalid_input: art colour must be #RRGGBB' using errcode = 'P0001';
  end if;
  update public.tracks set art_color = p_color, art_color_source = p_source
   where id = p_track and artwork_url = p_source;
  get diagnostics v_n = row_count;
  return v_n = 1;
end; $$;

create function public.set_photo_art_color(p_photo uuid, p_source text, p_color text)
returns boolean language plpgsql set search_path = public as $$
declare v_n int;
begin
  if p_color is not null and p_color !~ '^#[0-9A-F]{6}$' then
    raise exception 'invalid_input: art colour must be #RRGGBB' using errcode = 'P0001';
  end if;
  update public.photos set art_color = p_color, art_color_source = p_source
   where id = p_photo and thumb_key = p_source;
  get diagnostics v_n = row_count;
  return v_n = 1;
end; $$;

-- ---------------------------------------------------------------- media worker results
-- Same as before for every kind. photo_process: the result may carry `artColor` (from the thumbnail
-- just made); it is stored with the photo once the photo itself was accepted.
alter function public.finish_media_job(uuid, int, boolean, text, jsonb) rename to finish_media_job_shop;

create function public.finish_media_job(p_job uuid, p_attempt int, p_ok boolean, p_error text, p_result jsonb)
returns void language plpgsql set search_path = public as $$
declare v_j public.media_jobs%rowtype; v_current boolean := false;
begin
  select * into v_j from public.media_jobs where id = p_job for update;
  if found and v_j.kind = 'photo_process' then
    v_current := v_j.state = 'processing' and v_j.attempts = p_attempt;
  end if;
  perform public.finish_media_job_shop(p_job, p_attempt, p_ok, p_error, p_result);
  if v_current and p_ok and coalesce(p_result->>'artColor', '') ~ '^#[0-9A-F]{6}$' then
    perform public.set_photo_art_color(v_j.photo_id, p_result->>'thumbKey', p_result->>'artColor');
  end if;
end; $$;

-- ---------------------------------------------------------------- privileges (service role only)
revoke execute on function public.tracks_art_color_reset() from public, anon, authenticated;
revoke execute on function public.set_track_art_color(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.set_photo_art_color(uuid, text, text) from public, anon, authenticated;
revoke execute on function public.finish_media_job_shop(uuid, int, boolean, text, jsonb) from public, anon, authenticated;
revoke execute on function public.finish_media_job(uuid, int, boolean, text, jsonb) from public, anon, authenticated;
