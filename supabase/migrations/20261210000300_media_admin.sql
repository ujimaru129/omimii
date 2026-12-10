-- Media processing jobs, staff authorization helpers, publish gate, account deletion.

-- ---------------------------------------------------------------- media jobs
create table public.media_jobs (
  id uuid primary key default gen_random_uuid(),
  source_asset_id uuid not null references public.assets(id),
  kind text not null check (kind in ('transcode_delivery','make_preview','probe')),
  state text not null default 'queued' check (state in ('queued','processing','ready','failed')),
  params jsonb not null default '{}',
  attempts int not null default 0,
  locked_at timestamptz,
  output_asset_id uuid references public.assets(id),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (source_asset_id, kind)
);

create function public.claim_media_job(p_lease interval default interval '30 minutes')
returns setof public.media_jobs language plpgsql set search_path = public as $$
begin
  return query
  update public.media_jobs j set state = 'processing', attempts = j.attempts + 1, locked_at = now(), updated_at = now()
   where j.id = (select id from public.media_jobs
                  where (state = 'queued') or (state = 'processing' and locked_at < now() - p_lease)
                  order by created_at limit 1 for update skip locked)
  returning j.*;
end; $$;

-- ---------------------------------------------------------------- staff authorization
create function public.staff_has_role(p_user uuid, p_roles text[])
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from public.staff_roles where user_id = p_user and (role = any(p_roles) or role = 'admin'));
$$;

-- Raises and leaves an audit trail decision to the caller (the API logs denials in its own tx).
create function public.assert_staff(p_user uuid, p_roles text[])
returns void language plpgsql stable set search_path = public as $$
begin
  if p_user is null or not public.staff_has_role(p_user, p_roles) then
    raise exception 'forbidden: requires role %', array_to_string(p_roles, '|') using errcode = 'P0001';
  end if;
end; $$;

create function public.audit(p_actor uuid, p_action text, p_entity text, p_detail jsonb, p_outcome text default 'ok')
returns void language sql set search_path = public as $$
  insert into public.audit_logs(actor, action, entity_id, detail, outcome) values (p_actor, p_action, p_entity, p_detail, p_outcome);
$$;

-- Contract changes are finance/admin only and never through generic PATCH (API.md).
create function public.admin_upsert_contract(
  p_actor uuid, p_id uuid, p_cast uuid, p_agency uuid, p_adult_verified boolean,
  p_starts timestamptz, p_ends timestamptz, p_continuing boolean, p_terms_ref text, p_royalty_bps int)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  perform public.assert_staff(p_actor, array['admin']);
  insert into public.cast_contracts(id, cast_id, agency_id, adult_verified, starts_at, ends_at, continuing_access, terms_ref, royalty_bps)
  values (coalesce(p_id, gen_random_uuid()), p_cast, p_agency, p_adult_verified, p_starts, p_ends, p_continuing, p_terms_ref, p_royalty_bps)
  on conflict (id) do update set agency_id = excluded.agency_id, adult_verified = excluded.adult_verified,
     starts_at = excluded.starts_at, ends_at = excluded.ends_at, continuing_access = excluded.continuing_access,
     terms_ref = excluded.terms_ref, royalty_bps = excluded.royalty_bps
  returning id into v_id;
  perform public.audit(p_actor, 'contract.upsert', v_id::text, jsonb_build_object('cast_id', p_cast));
  return v_id;
end; $$;

-- ---------------------------------------------------------------- publish gate
create table public.product_approvals (
  product_id uuid not null references public.products(id),
  product_version int not null,
  approver uuid not null,
  approved_at timestamptz not null default now(),
  primary key (product_id, product_version, approver)
);

-- Returns the list of unmet publish conditions (empty = publishable). SPEC 7 公開必須条件.
create function public.publish_blockers(p_product uuid, p_environment text)
returns setof text language plpgsql stable set search_path = public as $$
declare v_p public.products%rowtype; v_provider text;
begin
  select * into v_p from public.products where id = p_product;
  if not found then return next 'product_not_found'; return; end if;
  if v_p.composition_frozen_at is null then return next 'composition_not_frozen'; end if;
  if not exists (select 1 from public.product_tracks where product_id = p_product) then return next 'no_tracks'; end if;
  if not exists (select 1 from public.cast_contracts c where c.cast_id = v_p.cast_id and c.adult_verified) then
    return next 'cast_not_adult_verified';
  end if;
  if not exists (select 1 from public.cast_contracts c where c.cast_id = v_p.cast_id
                  and c.starts_at <= now() and (c.ends_at is null or c.ends_at > now())) then
    return next 'contract_not_active';
  end if;
  if exists (select 1 from public.casts c where c.id = v_p.cast_id and not (c.published and c.image_approved)) then
    return next 'cast_not_published_or_image_unapproved';
  end if;
  if exists (select 1 from public.product_tracks pt join public.tracks t on t.id = pt.track_id
              where pt.product_id = p_product and (t.cast_id <> v_p.cast_id)) then
    return next 'multi_cast_not_supported_in_phase1';
  end if;
  if exists (select 1 from public.product_tracks pt join public.tracks t on t.id = pt.track_id
              where pt.product_id = p_product and not t.artwork_approved) then
    return next 'artwork_unapproved';
  end if;
  if exists (select 1 from public.product_tracks pt
              where pt.product_id = p_product
                and not exists (select 1 from public.assets a where a.track_id = pt.track_id
                                  and a.kind = 'delivery' and a.state = 'ready' and a.qc_passed)) then
    return next 'delivery_asset_not_ready';
  end if;
  if exists (select 1 from public.product_tracks pt
              where pt.product_id = p_product
                and not exists (select 1 from public.assets a where a.track_id = pt.track_id
                                  and a.kind = 'preview' and a.state = 'ready' and a.qc_passed)) then
    return next 'preview_asset_not_ready';
  end if;
  foreach v_provider in array array['apple','google','stripe'] loop
    if not exists (select 1 from public.skus s where s.product_id = p_product and s.provider = v_provider
                    and s.active and s.environment in ('any', p_environment)) then
      return next 'sku_inactive_' || v_provider;
    end if;
  end loop;
end; $$;

create function public.approve_product(p_actor uuid, p_product uuid, p_expected_version int)
returns void language plpgsql set search_path = public as $$
declare v_version int;
begin
  perform public.assert_staff(p_actor, array['editor']);
  select version into v_version from public.products where id = p_product for update;
  if v_version is distinct from p_expected_version then
    raise exception 'version_conflict: current %', v_version using errcode = 'P0001';
  end if;
  insert into public.product_approvals(product_id, product_version, approver) values (p_product, v_version, p_actor)
  on conflict do nothing;
  update public.products set status = 'review' where id = p_product and status = 'draft';
  perform public.audit(p_actor, 'product.approve', p_product::text, jsonb_build_object('version', v_version));
end; $$;

create function public.publish_product(
  p_actor uuid, p_product uuid, p_expected_version int, p_environment text, p_require_dual_approval boolean default true)
returns int language plpgsql set search_path = public as $$
declare v_p public.products%rowtype; v_blockers text[];
begin
  perform public.assert_staff(p_actor, array['editor']);
  select * into v_p from public.products where id = p_product for update;
  if not found then raise exception 'not_found: product' using errcode = 'P0001'; end if;
  if v_p.version <> p_expected_version then
    raise exception 'version_conflict: current %', v_p.version using errcode = 'P0001';
  end if;
  if v_p.status = 'published' then return v_p.version; end if;
  select array_agg(b) into v_blockers from public.publish_blockers(p_product, p_environment) b;
  if p_require_dual_approval and not exists (
       select 1 from public.product_approvals a
        where a.product_id = p_product and a.product_version = v_p.version and a.approver <> p_actor) then
    v_blockers := array_append(coalesce(v_blockers, '{}'::text[]), 'second_approval_missing');
  end if;
  if v_blockers is not null and cardinality(v_blockers) > 0 then
    raise exception 'publish_blocked: %', array_to_string(v_blockers, ',') using errcode = 'P0001';
  end if;
  update public.products set status = 'published', published_at = coalesce(published_at, now()), version = version + 1
   where id = p_product;
  update public.tracks t set status = 'published'
    from public.product_tracks pt where pt.product_id = p_product and pt.track_id = t.id and t.status <> 'published';
  perform public.audit(p_actor, 'product.publish', p_product::text, jsonb_build_object('version', v_p.version));
  return v_p.version + 1;
end; $$;

-- Delisting stops NEW sales only. Existing buyers keep playback (playback_blocked is separate).
create function public.delist_product(p_actor uuid, p_product uuid, p_reason text)
returns void language plpgsql set search_path = public as $$
begin
  perform public.assert_staff(p_actor, array['editor']);
  if p_reason is null or char_length(p_reason) < 3 then
    raise exception 'invalid_input: reason required' using errcode = 'P0001';
  end if;
  update public.products set status = 'delisted', version = version + 1 where id = p_product;
  if not found then raise exception 'not_found: product' using errcode = 'P0001'; end if;
  perform public.audit(p_actor, 'product.delist', p_product::text, jsonb_build_object('reason', p_reason));
end; $$;

-- Blocking playback for existing buyers needs admin + a recorded legal/contract basis.
create function public.block_track_playback(p_actor uuid, p_track uuid, p_basis text)
returns void language plpgsql set search_path = public as $$
begin
  perform public.assert_staff(p_actor, array['admin']);
  if p_basis is null or char_length(p_basis) < 10 then
    raise exception 'invalid_input: legal/contract basis required' using errcode = 'P0001';
  end if;
  update public.tracks set playback_blocked = true, playback_blocked_reason = p_basis, updated_at = now() where id = p_track;
  perform public.audit(p_actor, 'track.block_playback', p_track::text, jsonb_build_object('basis', p_basis));
end; $$;

-- ---------------------------------------------------------------- account deletion
create table public.account_deletions (
  id uuid primary key default gen_random_uuid(),
  -- Cleared on completion; the request id is what support/legal reference afterwards.
  user_id uuid references auth.users(id) on delete set null,
  state text not null default 'requested' check (state in ('requested','completed','failed')),
  requested_at timestamptz not null default now(),
  completed_at timestamptz,
  orders_retained int
);

-- Step 1 (DB): remove personal data we do not need to keep; orders/grants are kept but
-- de-identified when auth.users row is deleted (FK on delete set null). Step 2 (API): delete the
-- auth user via the Supabase Admin API, then mark completed. Store-side customers (RevenueCat,
-- Stripe) are handled by the API per ADR-0008.
create function public.begin_account_deletion(p_user uuid)
returns uuid language plpgsql set search_path = public as $$
declare v_id uuid;
begin
  insert into public.account_deletions(user_id, orders_retained)
  values (p_user, (select count(*) from public.orders where user_id = p_user))
  returning id into v_id;
  delete from public.follows where user_id = p_user;
  delete from public.playback_progress where user_id = p_user;
  update public.device_licenses set revoked_at = now() where user_id = p_user and revoked_at is null;
  delete from public.profiles where id = p_user;
  return v_id;
end; $$;

create function public.complete_account_deletion(p_request uuid)
returns void language sql set search_path = public as $$
  update public.account_deletions set state = 'completed', completed_at = now(), user_id = null where id = p_request;
$$;
