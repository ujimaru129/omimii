-- Phase1 sprint 2: CMS write paths. Master upload lifecycle, media job results, QC review.
-- No new tables. New functions inherit the service_role-only default privileges of
-- 20261210000900_security.sql (anon/authenticated cannot execute them).

-- A master starts as 'uploading' (signed PUT issued) and becomes 'queued' only after the API has
-- verified the stored object. Delivery/preview assets are created by the media worker.
alter table public.assets drop constraint assets_state_check;
alter table public.assets add constraint assets_state_check
  check (state in ('uploading','queued','processing','ready','failed'));

-- Duration is unknown until the uploaded master has been probed. Publishing still requires a
-- ready delivery asset, which only exists after a successful probe set the duration.
alter table public.tracks alter column duration_ms drop not null;

-- Measurements and warnings from the worker (loudness, QC warnings), shown to reviewers.
alter table public.media_jobs add column result jsonb;

-- Reviewer's note for the latest QC decision.
alter table public.assets add column qc_note text;

-- ---------------------------------------------------------------- master upload
create function public.admin_begin_master_upload(p_actor uuid, p_track uuid, p_bytes bigint, p_sha256 text)
returns table (asset_id uuid, asset_version int, asset_key text)
language plpgsql set search_path = public as $$
declare v_ver int; v_id uuid := gen_random_uuid(); v_key text;
begin
  perform public.assert_staff(p_actor, array['editor']);
  perform 1 from public.tracks t where t.id = p_track for update;
  if not found then raise exception 'not_found: track' using errcode = 'P0001'; end if;
  if p_bytes is null or p_bytes <= 0 then raise exception 'invalid_input: bytes' using errcode = 'P0001'; end if;
  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'invalid_input: sha256' using errcode = 'P0001'; end if;
  select coalesce(max(a.version), 0) + 1 into v_ver from public.assets a where a.track_id = p_track and a.kind = 'master';
  v_key := 'masters/' || p_track || '/v' || v_ver || '/' || v_id || '.wav';
  insert into public.assets(id, track_id, kind, bucket, object_key, version, bytes, sha256, state)
  values (v_id, p_track, 'master', 'private', v_key, v_ver, p_bytes, p_sha256, 'uploading');
  perform public.audit(p_actor, 'asset.upload_begin', v_id::text,
    jsonb_build_object('track_id', p_track, 'bytes', p_bytes, 'version', v_ver));
  return query select v_id, v_ver, v_key;
end; $$;

-- Called after the API checked the stored object's size. Queues the probe (master QC) job.
-- Idempotent: completing twice returns the same job.
create function public.admin_complete_master_upload(
  p_actor uuid, p_asset uuid, p_stored_bytes bigint, p_preview_start_sec int default 0, p_preview_seconds int default 60)
returns uuid language plpgsql set search_path = public as $$
declare v_a public.assets%rowtype; v_job uuid;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_a from public.assets where id = p_asset for update;
  if not found or v_a.kind <> 'master' then raise exception 'not_found: asset' using errcode = 'P0001'; end if;
  if v_a.state <> 'uploading' then
    select id into v_job from public.media_jobs where source_asset_id = p_asset and kind = 'probe';
    if v_job is null then raise exception 'conflict: asset is %', v_a.state using errcode = 'P0001'; end if;
    return v_job;
  end if;
  if p_stored_bytes is distinct from v_a.bytes then
    raise exception 'invalid_input: stored object size % does not match declared %', p_stored_bytes, v_a.bytes using errcode = 'P0001';
  end if;
  if p_preview_start_sec < 0 or p_preview_seconds not between 30 and 90 then
    raise exception 'invalid_input: preview must be 30-90 s' using errcode = 'P0001';
  end if;
  update public.assets set state = 'queued' where id = p_asset;
  insert into public.media_jobs(source_asset_id, kind, params)
  values (p_asset, 'probe', jsonb_build_object('previewStartSec', p_preview_start_sec, 'previewSeconds', p_preview_seconds))
  returning id into v_job;
  perform public.audit(p_actor, 'asset.upload_complete', p_asset::text, jsonb_build_object('job_id', v_job));
  return v_job;
end; $$;

-- ---------------------------------------------------------------- media worker results
-- The worker never writes tables directly: it reports through this function. `attempts` from the
-- claim is the lease token: if the lease expired and another worker re-claimed the job (attempts
-- incremented) or the job is no longer 'processing', the stale report is ignored.
create function public.finish_media_job(p_job uuid, p_attempt int, p_ok boolean, p_error text, p_result jsonb)
returns void language plpgsql set search_path = public as $$
declare v_j public.media_jobs%rowtype; v_m public.assets%rowtype; v_kind text; v_out uuid;
begin
  select * into v_j from public.media_jobs where id = p_job for update;
  if not found or v_j.state <> 'processing' or v_j.attempts <> p_attempt then return; end if;
  select * into v_m from public.assets where id = v_j.source_asset_id for update;

  if not p_ok then
    update public.media_jobs set state = 'failed', last_error = left(coalesce(p_error, 'unknown error'), 2000),
           result = p_result, locked_at = null, updated_at = now() where id = p_job;
    if v_j.kind = 'probe' then update public.assets set state = 'failed' where id = v_m.id; end if;
    return;
  end if;

  if v_j.kind = 'probe' then
    if (p_result->>'durationMs')::int is null then raise exception 'invalid_input: durationMs' using errcode = 'P0001'; end if;
    update public.assets set state = 'ready', duration_ms = (p_result->>'durationMs')::int,
           codec = p_result->>'codec', channels = (p_result->>'channels')::smallint, sample_rate = (p_result->>'sampleRate')::int
     where id = v_m.id;
    update public.tracks set duration_ms = (p_result->>'durationMs')::int, updated_at = now() where id = v_m.track_id;
    insert into public.media_jobs(source_asset_id, kind, params)
    values (v_m.id, 'transcode_delivery', '{}'::jsonb),
           (v_m.id, 'make_preview', jsonb_build_object('startSec', coalesce((v_j.params->>'previewStartSec')::int, 0),
                                                       'seconds', coalesce((v_j.params->>'previewSeconds')::int, 60)))
    on conflict (source_asset_id, kind) do nothing;
  else
    v_kind := case v_j.kind when 'transcode_delivery' then 'delivery' when 'make_preview' then 'preview' end;
    if v_kind is null then raise exception 'invalid_input: job kind %', v_j.kind using errcode = 'P0001'; end if;
    if (v_kind = 'preview' and p_result->>'objectKey' is distinct from public.preview_staging_key(v_m.track_id, v_m.version))
       or (v_kind = 'delivery' and coalesce(p_result->>'objectKey', '') not like 'delivery/' || v_m.track_id || '/v' || v_m.version || '/%') then
      raise exception 'invalid_input: unexpected object key' using errcode = 'P0001';
    end if;
    -- Outputs are always written to the private bucket first. A preview reaches the public bucket
    -- only through admin_review_asset after a person listened to it (SPEC 6: previews/public は審査済みだけ).
    insert into public.assets(track_id, kind, bucket, object_key, version, source_asset_id, duration_ms, bytes, sha256,
                              codec, channels, sample_rate, state, qc_passed)
    values (v_m.track_id, v_kind, 'private', p_result->>'objectKey', v_m.version, v_m.id, (p_result->>'durationMs')::int,
            (p_result->>'bytes')::bigint, p_result->>'sha256', p_result->>'codec', (p_result->>'channels')::smallint,
            (p_result->>'sampleRate')::int, 'ready', false)
    on conflict (track_id, kind, version) do update
       set bucket = 'private', object_key = excluded.object_key, source_asset_id = excluded.source_asset_id,
           duration_ms = excluded.duration_ms, bytes = excluded.bytes, sha256 = excluded.sha256, codec = excluded.codec,
           channels = excluded.channels, sample_rate = excluded.sample_rate, state = 'ready',
           qc_passed = false, qc_by = null, qc_at = null, qc_note = null
    returning id into v_out;
  end if;

  update public.media_jobs set state = 'ready', result = p_result, output_asset_id = coalesce(v_out, output_asset_id),
         last_error = null, locked_at = null, updated_at = now()
   where id = p_job;
end; $$;

-- Re-run a failed job, or re-cut a preview with new start/length (p_params). Re-cutting withdraws
-- the current preview from review immediately; the API then deletes its public copy (returned key).
create function public.admin_retry_media_job(p_actor uuid, p_job uuid, p_params jsonb default null)
returns text language plpgsql set search_path = public as $$
declare v_j public.media_jobs%rowtype; v_public_key text;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_j from public.media_jobs where id = p_job for update;
  if not found then raise exception 'not_found: job' using errcode = 'P0001'; end if;
  if p_params is not null then
    if v_j.kind <> 'make_preview' then raise exception 'invalid_input: only previews can be re-cut' using errcode = 'P0001'; end if;
    if (p_params->>'startSec')::int is null or (p_params->>'startSec')::int < 0
       or (p_params->>'seconds')::int is null or (p_params->>'seconds')::int not between 30 and 90 then
      raise exception 'invalid_input: preview must be 30-90 s' using errcode = 'P0001';
    end if;
    if v_j.state not in ('ready', 'failed') then raise exception 'conflict: job is %', v_j.state using errcode = 'P0001'; end if;
  elsif v_j.state <> 'failed' then
    raise exception 'conflict: job is %', v_j.state using errcode = 'P0001';
  end if;
  if v_j.output_asset_id is not null then
    select case when a.bucket = 'public' then a.object_key end into v_public_key from public.assets a where a.id = v_j.output_asset_id;
    update public.assets a set qc_passed = false, qc_by = null, qc_at = null,
           bucket = case when a.kind = 'preview' then 'private' else a.bucket end,
           object_key = case when a.kind = 'preview' then public.preview_staging_key(a.track_id, a.version) else a.object_key end
     where a.id = v_j.output_asset_id;
  end if;
  update public.media_jobs set state = 'queued', params = coalesce(p_params, params), last_error = null,
         locked_at = null, updated_at = now()
   where id = p_job;
  if v_j.kind = 'probe' then update public.assets set state = 'queued' where id = v_j.source_asset_id; end if;
  perform public.audit(p_actor, 'media_job.retry', p_job::text, jsonb_build_object('kind', v_j.kind, 'params', p_params));
  return v_public_key;
end; $$;

-- ---------------------------------------------------------------- QC review
-- Preview objects: the worker writes previews-staging/<track>/v<n>/preview.m4a (private bucket).
-- Passing review copies it to previews/<track>/v<n>/<asset>.m4a in the public bucket; the API makes
-- that copy just before calling this (and deletes it again if this call fails). Rejecting a preview
-- that was public points the asset back at the staging copy and returns the public key, which the
-- API then deletes.
create function public.preview_staging_key(p_track uuid, p_version int)
returns text language sql immutable as $$
  select 'previews-staging/' || p_track || '/v' || p_version || '/preview.m4a';
$$;

create function public.admin_review_asset(p_actor uuid, p_asset uuid, p_passed boolean, p_note text, p_public_key text default null)
returns text language plpgsql set search_path = public as $$
declare v_a public.assets%rowtype; v_withdrawn text;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_a from public.assets where id = p_asset for update;
  if not found or v_a.kind not in ('delivery', 'preview') then raise exception 'not_found: asset' using errcode = 'P0001'; end if;
  if v_a.state <> 'ready' then raise exception 'not_ready: asset is %', v_a.state using errcode = 'P0001'; end if;
  if v_a.kind = 'preview' then
    if p_passed then
      if p_public_key is null or p_public_key <> 'previews/' || v_a.track_id || '/v' || v_a.version || '/' || v_a.id || '.m4a' then
        raise exception 'invalid_input: public preview key' using errcode = 'P0001';
      end if;
      update public.assets set bucket = 'public', object_key = p_public_key where id = p_asset;
    elsif v_a.bucket = 'public' then
      v_withdrawn := v_a.object_key;
      update public.assets set bucket = 'private', object_key = public.preview_staging_key(v_a.track_id, v_a.version) where id = p_asset;
    end if;
  end if;
  update public.assets set qc_passed = p_passed, qc_by = p_actor, qc_at = now(), qc_note = nullif(p_note, '') where id = p_asset;
  perform public.audit(p_actor, 'asset.review', p_asset::text,
    jsonb_build_object('kind', v_a.kind, 'passed', p_passed, 'note', nullif(p_note, '')));
  return v_withdrawn;
end; $$;

-- Explicit grants are not needed (default privileges), but make the posture visible to reviewers.
revoke execute on function public.admin_begin_master_upload(uuid, uuid, bigint, text) from public, anon, authenticated;
revoke execute on function public.admin_complete_master_upload(uuid, uuid, bigint, int, int) from public, anon, authenticated;
revoke execute on function public.finish_media_job(uuid, int, boolean, text, jsonb) from public, anon, authenticated;
revoke execute on function public.admin_retry_media_job(uuid, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.admin_review_asset(uuid, uuid, boolean, text, text) from public, anon, authenticated;
revoke execute on function public.preview_staging_key(uuid, int) from public, anon, authenticated;
