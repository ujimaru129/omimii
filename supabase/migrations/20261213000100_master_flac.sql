-- Accept FLAC masters as well as WAV (both lossless 24-bit; FLAC is roughly half the size, so
-- uploads finish faster). The declared format decides the object key's extension; the media
-- worker checks that the stored file really is that container before QC passes.
-- Replaces the 4-argument function from 20261212000100_cms.sql (same body plus p_format).

drop function public.admin_begin_master_upload(uuid, uuid, bigint, text);

create function public.admin_begin_master_upload(p_actor uuid, p_track uuid, p_bytes bigint, p_sha256 text, p_format text)
returns table (asset_id uuid, asset_version int, asset_key text)
language plpgsql set search_path = public as $$
declare v_ver int; v_id uuid := gen_random_uuid(); v_key text;
begin
  perform public.assert_staff(p_actor, array['editor']);
  perform 1 from public.tracks t where t.id = p_track for update;
  if not found then raise exception 'not_found: track' using errcode = 'P0001'; end if;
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

revoke execute on function public.admin_begin_master_upload(uuid, uuid, bigint, text, text) from public, anon, authenticated;
