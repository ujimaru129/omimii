import { timingSafeEqualString } from "@mimii/domain";
import { json, opsStatus } from "@mimii/server";
import { readDeps } from "../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Operations status for the alerting monitor (ADR-0014, docs/runbook.md). Protected by CRON_SECRET.
 * 503 while any "page" alert is open, so a plain HTTP monitor can alert on the status code.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  if (!secret || !timingSafeEqualString(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return json({ error: { code: "unauthenticated", message: "cron auth", requestId: crypto.randomUUID() } }, 401);
  }
  const d = readDeps();
  const s = await opsStatus(d.db, d.environment);
  return json(s, s.ok ? 200 : 503);
}
