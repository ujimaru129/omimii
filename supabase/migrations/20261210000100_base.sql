-- mimii. base schema (reviewed version of docs/spec/schema.sql).
-- Review changes vs. the kit draft are listed in docs/adr/0003-database-and-authorization.md.
-- Brand names are never stored here; they are runtime configuration.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- people
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text check (char_length(display_name) <= 50),
  created_at timestamptz not null default now()
);

create table public.staff_roles (
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('admin','editor','finance','support')),
  granted_by uuid,
  granted_at timestamptz not null default now(),
  primary key (user_id, role)
);

create table public.agencies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table public.casts (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  name text not null,
  bio text,
  image_url text,
  image_approved boolean not null default false,
  published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.cast_contracts (
  id uuid primary key default gen_random_uuid(),
  cast_id uuid not null references public.casts(id),
  agency_id uuid references public.agencies(id),
  adult_verified boolean not null default false,
  starts_at timestamptz not null,
  ends_at timestamptz,
  -- Whether existing buyers keep playback after the contract ends.
  continuing_access boolean not null default false,
  ai_training_prohibited boolean not null default true check (ai_training_prohibited),
  terms_ref text not null,
  royalty_bps integer check (royalty_bps between 0 and 10000),
  created_at timestamptz not null default now(),
  check (ends_at is null or ends_at > starts_at)
);
create index cast_contracts_cast on public.cast_contracts(cast_id);

-- ---------------------------------------------------------------- catalog
create table public.tracks (
  id uuid primary key default gen_random_uuid(),
  cast_id uuid not null references public.casts(id),
  title text not null,
  description text,
  duration_ms integer not null check (duration_ms > 0),
  tags text[] not null default '{}',
  artwork_url text,
  artwork_approved boolean not null default false,
  status text not null default 'draft' check (status in ('draft','review','published','delisted')),
  -- Blocking playback for existing buyers is a separate, legally-justified action (SPEC 7).
  playback_blocked boolean not null default false,
  playback_blocked_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not playback_blocked or playback_blocked_reason is not null)
);
create index tracks_cast on public.tracks(cast_id);

create table public.assets (
  id uuid primary key default gen_random_uuid(),
  track_id uuid not null references public.tracks(id),
  kind text not null check (kind in ('master','delivery','preview')),
  -- Full audio must never live in a public bucket.
  bucket text not null check (bucket in ('private','public')),
  object_key text unique not null,
  version integer not null check (version > 0),
  source_asset_id uuid references public.assets(id),
  duration_ms integer check (duration_ms > 0),
  bytes bigint check (bytes > 0),
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  codec text,
  channels smallint check (channels between 1 and 8),
  sample_rate integer,
  state text not null default 'queued' check (state in ('queued','processing','ready','failed')),
  qc_passed boolean not null default false,
  qc_by uuid,
  qc_at timestamptz,
  created_at timestamptz not null default now(),
  unique (track_id, kind, version),
  check ((kind = 'preview') or bucket = 'private'),
  check (not qc_passed or state = 'ready'),
  -- Previews are independent short files (30-90 s, SPEC 6).
  check (kind <> 'preview' or duration_ms is null or duration_ms between 30000 and 90000)
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null check (slug ~ '^[a-z0-9][a-z0-9-]{1,62}$'),
  title text not null,
  description text,
  cast_id uuid not null references public.casts(id),
  kind text not null check (kind in ('short','story','sleep','premium')),
  -- Reference/Web price. Store prices are always read from the store SDK.
  price_jpy integer not null check (price_jpy >= 0),
  status text not null default 'draft' check (status in ('draft','review','published','delisted')),
  version integer not null default 1 check (version > 0),
  composition_frozen_at timestamptz,
  published_at timestamptz,
  sale_starts_at timestamptz,
  sale_end_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (sale_end_at is null or sale_starts_at is null or sale_end_at > sale_starts_at)
);
create index products_cast on public.products(cast_id);

create table public.product_tracks (
  product_id uuid not null references public.products(id),
  track_id uuid not null references public.tracks(id),
  position integer not null check (position > 0),
  primary key (product_id, track_id),
  unique (product_id, position)
);

create table public.skus (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products(id),
  provider text not null check (provider in ('apple','google','stripe')),
  external_id text not null,
  -- Store SKUs are shared by sandbox/production; Stripe test/live prices differ.
  environment text not null default 'any' check (environment in ('any','sandbox','production')),
  active boolean not null default false,
  created_at timestamptz not null default now(),
  unique (provider, external_id),
  check (provider = 'stripe' or environment = 'any')
);
create index skus_product on public.skus(product_id);

-- ---------------------------------------------------------------- commerce
create table public.orders (
  id uuid primary key default gen_random_uuid(),
  -- set null on account deletion: the order row is retained (anonymised) for accounting.
  user_id uuid references auth.users(id) on delete set null,
  product_id uuid not null references public.products(id),
  sku_id uuid references public.skus(id),
  provider text not null check (provider in ('apple','google','stripe')),
  external_tx_id text,
  state text not null check (state in ('created','pending','paid','failed','canceled','refunded','partially_refunded','revoked')),
  amount_minor bigint check (amount_minor >= 0),
  currency char(3) not null default 'JPY' check (currency ~ '^[A-Z]{3}$'),
  environment text not null check (environment in ('sandbox','production')),
  idempotency_key text,
  provider_session_id text,
  needs_review boolean not null default false,
  review_note text,
  paid_at timestamptz,
  refunded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (provider, environment, external_tx_id),
  unique (provider, environment, provider_session_id),
  unique (user_id, idempotency_key)
);
create index orders_user on public.orders(user_id);

-- Composition snapshot taken when the order is created/verified. Grants are created from this,
-- never from the (mutable) product_tracks table.
create table public.order_items (
  order_id uuid not null references public.orders(id),
  track_id uuid not null references public.tracks(id),
  position integer not null check (position > 0),
  primary key (order_id, track_id)
);

create table public.purchase_grants (
  order_id uuid not null references public.orders(id),
  track_id uuid not null references public.tracks(id),
  user_id uuid references auth.users(id) on delete set null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_reason text,
  primary key (order_id, track_id),
  check ((revoked_at is null) = (revoked_reason is null))
);
create index grants_lookup on public.purchase_grants(user_id, track_id) where revoked_at is null;

create table public.billing_events (
  provider text not null check (provider in ('revenuecat','stripe')),
  event_id text not null,
  environment text not null check (environment in ('sandbox','production')),
  event_type text not null,
  event_at timestamptz,
  payload jsonb not null,
  status text not null default 'received' check (status in ('received','processing','done','retry','dead')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  order_id uuid references public.orders(id),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  primary key (provider, environment, event_id)
);
create index billing_events_queue on public.billing_events(next_attempt_at) where status in ('received','retry');

-- ---------------------------------------------------------------- engagement
create table public.follows (
  user_id uuid not null references auth.users(id) on delete cascade,
  cast_id uuid not null references public.casts(id) on delete cascade,
  notify boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (user_id, cast_id)
);

create table public.playback_progress (
  user_id uuid not null references auth.users(id) on delete cascade,
  track_id uuid not null references public.tracks(id),
  position_ms integer not null check (position_ms >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, track_id)
);

-- ---------------------------------------------------------------- audit (append-only)
create table public.audit_logs (
  id bigint generated always as identity primary key,
  actor uuid,
  action text not null,
  outcome text not null default 'ok' check (outcome in ('ok','denied','error')),
  entity_id text,
  detail jsonb,
  created_at timestamptz not null default now()
);

create function public.audit_logs_immutable() returns trigger
language plpgsql set search_path = public as $$
begin
  raise exception 'audit_logs is append-only' using errcode = 'P0001';
end; $$;
create trigger audit_logs_no_update before update or delete on public.audit_logs
  for each row execute function public.audit_logs_immutable();

-- ---------------------------------------------------------------- composition freeze
-- Composition is frozen once the product leaves draft, has any SKU, or has any order.
create function public.freeze_product_tracks() returns trigger
language plpgsql set search_path = public as $$
declare
  pid uuid := coalesce(NEW.product_id, OLD.product_id);
begin
  if TG_OP = 'UPDATE' and NEW.product_id <> OLD.product_id then
    raise exception 'product_tracks.product_id is immutable';
  end if;
  if exists (select 1 from public.products p where p.id = pid
               and (p.composition_frozen_at is not null or p.status <> 'draft'))
     or exists (select 1 from public.skus s where s.product_id = pid)
     or exists (select 1 from public.orders o where o.product_id = pid) then
    raise exception 'Product composition frozen' using errcode = 'P0001';
  end if;
  return coalesce(NEW, OLD);
end; $$;
create trigger freeze_tracks before insert or update or delete on public.product_tracks
  for each row execute function public.freeze_product_tracks();

-- Creating the first SKU freezes the composition permanently and requires >= 1 track.
create function public.skus_freeze_composition() returns trigger
language plpgsql set search_path = public as $$
begin
  if not exists (select 1 from public.product_tracks where product_id = NEW.product_id) then
    raise exception 'Cannot create SKU for a product without tracks' using errcode = 'P0001';
  end if;
  update public.products set composition_frozen_at = coalesce(composition_frozen_at, now())
   where id = NEW.product_id;
  return NEW;
end; $$;
create trigger skus_freeze after insert on public.skus
  for each row execute function public.skus_freeze_composition();

-- SKUs are never deleted or re-pointed (deactivate instead): orders reference them and
-- deleting the last SKU would otherwise unfreeze the composition.
create function public.skus_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if TG_OP = 'DELETE' then
    raise exception 'SKUs cannot be deleted; set active=false' using errcode = 'P0001';
  end if;
  if NEW.product_id <> OLD.product_id or NEW.provider <> OLD.provider or NEW.external_id <> OLD.external_id then
    raise exception 'SKU identity is immutable' using errcode = 'P0001';
  end if;
  return NEW;
end; $$;
create trigger skus_guard before update or delete on public.skus
  for each row execute function public.skus_guard();

create function public.products_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if NEW.composition_frozen_at is distinct from OLD.composition_frozen_at and OLD.composition_frozen_at is not null then
    raise exception 'composition_frozen_at cannot be cleared' using errcode = 'P0001';
  end if;
  if NEW.kind <> OLD.kind and OLD.composition_frozen_at is not null then
    raise exception 'product kind is immutable after freeze' using errcode = 'P0001';
  end if;
  NEW.updated_at := now();
  return NEW;
end; $$;
create trigger products_guard before update on public.products
  for each row execute function public.products_guard();

-- Orders and order_items are never deleted (accounting retention).
create function public.no_delete() returns trigger
language plpgsql set search_path = public as $$
begin
  raise exception '% rows cannot be deleted', TG_TABLE_NAME using errcode = 'P0001';
end; $$;
create trigger orders_no_delete before delete on public.orders for each row execute function public.no_delete();
create trigger order_items_no_delete before delete on public.order_items for each row execute function public.no_delete();
create trigger grants_no_delete before delete on public.purchase_grants for each row execute function public.no_delete();
