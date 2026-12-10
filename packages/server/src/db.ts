import pg from "pg";

/**
 * Server-only Postgres access. Connect with a server credential (never shipped to clients).
 * With Supabase's transaction pooler, prepared statements are not used (pg does not prepare
 * unnamed queries), and every multi-statement operation lives inside one SQL function call.
 */
export type Db = pg.Pool;

export function createDb(connectionString: string, max = 5): Db {
  return new pg.Pool({ connectionString, max, application_name: "mimii-api" });
}

export async function withTx<T>(db: Db, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("begin");
    const out = await fn(client);
    await client.query("commit");
    return out;
  } catch (err) {
    await client.query("rollback").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
