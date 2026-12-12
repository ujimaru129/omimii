import { describe, expect, it } from "vitest";
import { db } from "./helpers";

// Release gate「重大脆弱性なし」: the database default-deny rules hold for every object, not just the
// ones a feature test happens to touch (CLAUDE.md: no GRANT to anon/authenticated, RLS forced).

const CLIENT_ROLES = ["anon", "authenticated"];

describe("database exposure", () => {
  it("the client roles exist (otherwise the checks below would pass vacuously)", async () => {
    const r = await db.query<{ n: number }>("select count(*)::int as n from pg_roles where rolname = any($1)", [CLIENT_ROLES]);
    expect(r.rows[0]?.n).toBe(2);
  });

  it("every public table has RLS enabled and forced", async () => {
    const r = await db.query<{ relname: string; rls: boolean; forced: boolean }>(
      `select c.relname, c.relrowsecurity as rls, c.relforcerowsecurity as forced
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r','p') order by 1`,
    );
    expect(r.rows.length).toBeGreaterThan(10);
    expect(r.rows.filter((t) => !t.rls || !t.forced).map((t) => t.relname)).toEqual([]);
  });

  it("anon / authenticated have no privilege on any public table, view or sequence", async () => {
    const r = await db.query(
      `select c.relname, r.rolname, p.priv
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         cross join (select rolname from pg_roles where rolname = any($1)) r
         cross join unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p(priv)
        where n.nspname = 'public' and c.relkind in ('r','p','v','m','f')
          and has_table_privilege(r.rolname, c.oid, p.priv)
       union all
       select c.relname, r.rolname, 'USAGE'
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         cross join (select rolname from pg_roles where rolname = any($1)) r
        where n.nspname = 'public' and c.relkind = 'S' and has_sequence_privilege(r.rolname, c.oid, 'USAGE')`,
      [CLIENT_ROLES],
    );
    expect(r.rows).toEqual([]);
  });

  it("anon / authenticated cannot execute any public function", async () => {
    const r = await db.query(
      `select p.proname, r.rolname
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         cross join (select rolname from pg_roles where rolname = any($1)) r
        where n.nspname = 'public' and has_function_privilege(r.rolname, p.oid, 'EXECUTE')
        order by 1`,
      [CLIENT_ROLES],
    );
    expect(r.rows).toEqual([]);
  });

  it("no SECURITY DEFINER function without a fixed search_path", async () => {
    const r = await db.query(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prosecdef
          and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`,
    );
    expect(r.rows).toEqual([]);
  });
});
