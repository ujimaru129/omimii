-- Phase2 sprint 1: long-form (SLEEP) products (ADR-0015).
-- SPEC 2: SLEEP = one track of 60–180 minutes, and a long track must explain its breakdown
-- (voice / ambient / loop). Chapters carry that breakdown and double as player jump points.
-- The API validates chapters with the domain schema; the DB re-checks the shape (constraint) and the
-- fit against the audio length (publish gate), so a bad write path cannot publish a wrong breakdown.

alter table public.tracks add column chapters jsonb;

-- Shape only (needs no audio length): array of 1..50 {startMs, kind, label}, first at 0, ascending,
-- at least 10 s apart, label 1..40 characters. Written defensively: no cast runs on a non-number.
create function public.chapters_shape_ok(p jsonb) returns boolean
language plpgsql immutable set search_path = public as $$
declare v jsonb; v_prev numeric := null; v_start numeric; v_n int;
begin
  if p is null then return true; end if;
  if jsonb_typeof(p) <> 'array' then return false; end if;
  v_n := jsonb_array_length(p);
  if v_n < 1 or v_n > 50 then return false; end if;
  for v in select e from jsonb_array_elements(p) e loop
    if jsonb_typeof(v) <> 'object' then return false; end if;
    if (select count(*) from jsonb_object_keys(v)) <> 3 then return false; end if;
    if jsonb_typeof(v->'startMs') is distinct from 'number' or jsonb_typeof(v->'label') is distinct from 'string'
       or jsonb_typeof(v->'kind') is distinct from 'string' then
      return false;
    end if;
    if (v->>'kind') not in ('voice','asmr','ambient','loop') then return false; end if;
    if char_length(btrim(v->>'label')) < 1 or char_length(v->>'label') > 40 then return false; end if;
    v_start := (v->>'startMs')::numeric;
    if v_start <> trunc(v_start) or v_start < 0 or v_start > 10800000 then return false; end if;
    if v_prev is null then
      if v_start <> 0 then return false; end if;
    elsif v_start - v_prev < 10000 then
      return false;
    end if;
    v_prev := v_start;
  end loop;
  return true;
end; $$;

alter table public.tracks add constraint tracks_chapters_shape check (public.chapters_shape_ok(chapters));

-- Fit against the audio: present, and the last chapter starts at least 10 s before the end.
create function public.chapters_fit(p jsonb, p_duration_ms int) returns boolean
language sql immutable set search_path = public as $$
  select p is not null and p_duration_ms is not null and public.chapters_shape_ok(p)
     and p_duration_ms - ((p->(jsonb_array_length(p) - 1))->>'startMs')::numeric >= 10000
$$;

-- Publish gate: the Phase1 conditions unchanged, plus the long-form rules for kind = 'sleep'.
-- publish_product() calls publish_blockers() by name, so it picks up the new rules.
alter function public.publish_blockers(uuid, text) rename to publish_blockers_base;

create function public.publish_blockers(p_product uuid, p_environment text)
returns setof text language plpgsql stable set search_path = public as $$
declare v_kind text; v_tracks int;
begin
  return query select b from public.publish_blockers_base(p_product, p_environment) b;
  select kind into v_kind from public.products where id = p_product;
  if v_kind is distinct from 'sleep' then return; end if;
  select count(*) into v_tracks from public.product_tracks where product_id = p_product;
  if v_tracks <> 1 then return next 'sleep_needs_one_track'; end if;
  if exists (select 1 from public.product_tracks pt join public.tracks t on t.id = pt.track_id
              where pt.product_id = p_product
                and (t.duration_ms is null or t.duration_ms not between 3600000 and 10800000)) then
    return next 'sleep_duration_out_of_range';
  end if;
  if exists (select 1 from public.product_tracks pt join public.tracks t on t.id = pt.track_id
              where pt.product_id = p_product and not public.chapters_fit(t.chapters, t.duration_ms)) then
    return next 'sleep_chapters_missing';
  end if;
end; $$;

revoke execute on function public.chapters_shape_ok(jsonb) from public, anon, authenticated;
revoke execute on function public.chapters_fit(jsonb, int) from public, anon, authenticated;
revoke execute on function public.publish_blockers_base(uuid, text) from public, anon, authenticated;
revoke execute on function public.publish_blockers(uuid, text) from public, anon, authenticated;
