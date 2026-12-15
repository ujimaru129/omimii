-- Long-form (SLEEP) products: 60–120 minutes (was 60–180). Operator decision 2026-12-28, ADR-0015 addendum.
-- Only the two places that carry the upper bound change; everything else in the publish chain
-- (publish_blockers → publish_blockers_premium → publish_blockers_sleep → publish_blockers_base) stays.
-- Rows already stored are not re-checked: a product published before this change keeps selling, and
-- a stored chapter list past 120 minutes is refused only when it is written again.

create or replace function public.chapters_shape_ok(p jsonb) returns boolean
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
    if v_start <> trunc(v_start) or v_start < 0 or v_start > 7200000 then return false; end if;
    if v_prev is null then
      if v_start <> 0 then return false; end if;
    elsif v_start - v_prev < 10000 then
      return false;
    end if;
    v_prev := v_start;
  end loop;
  return true;
end; $$;

create or replace function public.publish_blockers_sleep(p_product uuid, p_environment text)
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
                and (t.duration_ms is null or t.duration_ms not between 3600000 and 7200000)) then
    return next 'sleep_duration_out_of_range';
  end if;
  if exists (select 1 from public.product_tracks pt join public.tracks t on t.id = pt.track_id
              where pt.product_id = p_product and not public.chapters_fit(t.chapters, t.duration_ms)) then
    return next 'sleep_chapters_missing';
  end if;
end; $$;

revoke execute on function public.chapters_shape_ok(jsonb) from public, anon, authenticated;
revoke execute on function public.publish_blockers_sleep(uuid, text) from public, anon, authenticated;
