import { featureFlagsFromEnv, timingSafeEqualString } from "@mimii/domain";
import { json, runNotifications } from "@mimii/server";
import { pushSender, readDeps } from "../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Notification worker (every 5 minutes, ADR-0019): fan-out of new releases, grouped pushes outside
 * quiet hours, Expo receipts. Protected by CRON_SECRET. Needs only the database and the push sender,
 * so it does not load payment or signing secrets. While FEATURE_NOTIFICATIONS is off it only marks
 * pending releases as skipped.
 */
export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  if (!secret || !timingSafeEqualString(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return json({ error: { code: "unauthenticated", message: "cron auth", requestId: crypto.randomUUID() } }, 401);
  }
  const flags = featureFlagsFromEnv(process.env);
  const notificationsEnabled = flags.notifications;
  const sender = notificationsEnabled ? pushSender() : undefined;
  const log = (msg: string, fields: Record<string, unknown>) => console.error(JSON.stringify({ msg, ...fields }));
  const result = await runNotifications({ db: readDeps().db, notificationsEnabled, photobookEnabled: flags.photobookViewer, shopEnabled: flags.shopGoods || flags.shopLottery, giftsEnabled: flags.gifts, log, ...(sender ? { pushSender: sender } : {}) });
  if (result.failed > 0 || result.devicesDisabled > 0) log("notifications run", { ...result });
  return json(result);
}
