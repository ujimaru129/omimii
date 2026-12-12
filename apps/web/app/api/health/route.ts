import { checkHealth, json } from "@mimii/server";
import { readDeps } from "../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Uptime monitor target (ADR-0014). Public: only ok / not ok and the database round trip. */
export async function GET() {
  let ok: boolean;
  let ms = 0;
  try {
    const r = await checkHealth(readDeps().db);
    ok = r.ok;
    ms = r.checks.database.ms;
  } catch {
    ok = false; // misconfiguration (missing env) is "down", without saying which
  }
  return json({ ok, checks: { database: { ok, ms } } }, ok ? 200 : 503);
}
