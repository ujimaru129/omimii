-- Supabase/PostgreSQL draft. Run only on local/staging after review.
create extension if not exists pgcrypto;
create table public.profiles (id uuid primary key references auth.users(id) on delete cascade, display_name text, created_at timestamptz not null default now());
create table public.staff_roles (user_id uuid references auth.users(id) on delete cascade, role text check(role in ('admin','editor','finance','support')), primary key(user_id,role));
create table public.agencies (id uuid primary key default gen_random_uuid(), name text not null);
create table public.casts (id uuid primary key default gen_random_uuid(), slug text unique not null, name text not null, bio text, image_url text, published boolean not null default false);
create table public.cast_contracts (id uuid primary key default gen_random_uuid(), cast_id uuid not null references public.casts, agency_id uuid references public.agencies, adult_verified boolean not null default false, starts_at timestamptz not null, ends_at timestamptz, continuing_access boolean not null default false, terms_ref text not null, royalty_bps integer check(royalty_bps between 0 and 10000), check(ends_at is null or ends_at>starts_at));
create table public.tracks (id uuid primary key default gen_random_uuid(), cast_id uuid not null references public.casts, title text not null, description text, duration_ms integer not null check(duration_ms>0), tags text[] not null default '{}', artwork_url text, status text not null default 'draft' check(status in ('draft','review','published','delisted')), playback_blocked boolean not null default false);
create table public.assets (id uuid primary key default gen_random_uuid(), track_id uuid not null references public.tracks, kind text not null check(kind in ('master','delivery','preview')), object_key text unique not null, version integer not null check(version>0), duration_ms integer, bytes bigint, sha256 text, codec text, state text not null default 'queued' check(state in ('queued','processing','ready','failed')), qc_passed boolean not null default false, unique(track_id,kind,version));
create table public.products (id uuid primary key default gen_random_uuid(), slug text unique not null, title text not null, description text, cast_id uuid not null references public.casts, kind text not null check(kind in ('short','story','sleep','premium')), price_jpy integer not null check(price_jpy>=0), status text not null default 'draft' check(status in ('draft','review','published','delisted')), published_at timestamptz, sale_end_at timestamptz);
create table public.product_tracks (product_id uuid references public.products, track_id uuid references public.tracks, position integer not null check(position>0), primary key(product_id,track_id), unique(product_id,position));
create table public.skus (id uuid primary key default gen_random_uuid(), product_id uuid not null references public.products, provider text not null check(provider in ('apple','google','stripe')), external_id text not null, active boolean not null default false, unique(provider,external_id));
create table public.orders (id uuid primary key default gen_random_uuid(), user_id uuid references auth.users(id) on delete set null, product_id uuid not null references public.products, provider text not null check(provider in ('apple','google','stripe')), external_tx_id text, state text not null check(state in ('created','pending','paid','failed','canceled','refunded','partially_refunded','revoked')), amount_minor bigint, currency char(3) not null default 'JPY', environment text not null check(environment in ('sandbox','production')), created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique(provider,environment,external_tx_id));
create table public.purchase_grants (order_id uuid references public.orders, track_id uuid references public.tracks, user_id uuid references auth.users(id) on delete set null, granted_at timestamptz not null default now(), revoked_at timestamptz, primary key(order_id,track_id));
create index grants_lookup on public.purchase_grants(user_id,track_id) where revoked_at is null;
create table public.billing_events (provider text not null, event_id text not null, environment text not null, payload jsonb not null, status text not null default 'received' check(status in ('received','processing','done','retry','dead')), attempts int not null default 0, next_attempt_at timestamptz, received_at timestamptz not null default now(), primary key(provider,environment,event_id));
create table public.follows (user_id uuid references auth.users(id) on delete cascade, cast_id uuid references public.casts, notify boolean not null default false, primary key(user_id,cast_id));
create table public.playback_progress (user_id uuid references auth.users(id) on delete cascade, track_id uuid references public.tracks, position_ms integer not null check(position_ms>=0), updated_at timestamptz not null default now(), primary key(user_id,track_id));
create table public.audit_logs (id bigint generated always as identity primary key, actor uuid, action text not null, entity_id text, detail jsonb, created_at timestamptz not null default now());
-- Freeze product composition once a SKU exists; publish only via authorized server transaction.
create function public.freeze_product_tracks() returns trigger language plpgsql set search_path=public as $$
begin
 if TG_OP <> 'INSERT' then
  if exists(select 1 from public.skus where product_id=OLD.product_id) then raise exception 'Product composition frozen'; end if;
 end if;
 if TG_OP <> 'DELETE' then
  if exists(select 1 from public.skus where product_id=NEW.product_id) then raise exception 'Product composition frozen'; end if;
  return NEW;
 end if;
 return OLD;
end; $$;
create trigger freeze_tracks before insert or update or delete on public.product_tracks for each row execute function public.freeze_product_tracks();
-- All tables default deny. Public catalog served via server APIs, not unrestricted PostgREST.
do $$ declare t text; begin foreach t in array array['profiles','staff_roles','agencies','casts','cast_contracts','tracks','assets','products','product_tracks','skus','orders','purchase_grants','billing_events','follows','playback_progress','audit_logs'] loop execute format('alter table public.%I enable row level security',t); execute format('revoke all on public.%I from anon, authenticated',t); end loop; end $$;
-- Server routes validate JWT and role explicitly before service-role access. No service key in client.
-- SQL grants to service_role may be needed depending on project defaults; review locally.
-- MVP server-side access only. Add narrowly scoped RLS policies if direct client access later.
-- Follow-up migrations: order snapshots/settlement ledger, transcode job queue, device license,
-- push tokens, analytics retention, subscription grants, photo assets. Never add without tests.
