import { timingSafeEqualString } from "@mimii/domain";
import { drainBillingInbox, json } from "@mimii/server";
import { deps } from "../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Scheduled retry of the webhook inbox (e.g. every minute). Protected by CRON_SECRET. */
export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  if (!secret || !timingSafeEqualString(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return json({ error: { code: "unauthenticated", message: "cron auth", requestId: crypto.randomUUID() } }, 401);
  }
  return json(await drainBillingInbox(deps(), 50));
}
