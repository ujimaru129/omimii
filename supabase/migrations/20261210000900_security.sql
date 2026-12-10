-- Default deny for client roles. The API talks to Postgres as a server-only role; clients never
-- receive the service role key. Supabase exposes `public` through PostgREST, so both table
-- privileges AND function EXECUTE privileges must be revoked from anon/authenticated.

do $$
declare t text;
begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, authenticated, public', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

revoke all on all sequences in schema public from anon, authenticated, public;
grant usage on all sequences in schema public to service_role;

-- Functions are executable by PUBLIC by default in Postgres: revoke, then grant to service_role only.
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on all functions in schema public to service_role;

-- Future objects created by migrations inherit the same posture.
alter default privileges in schema public revoke all on tables from anon, authenticated, public;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to service_role;
alter default privileges in schema public grant execute on functions to service_role;

-- No RLS policies are defined: with RLS forced and no policy, even a mistakenly granted client role
-- sees zero rows. service_role has BYPASSRLS. Add narrowly scoped policies only together with tests.
