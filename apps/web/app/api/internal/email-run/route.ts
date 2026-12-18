import { brandFromEnv, featureFlagsFromEnv, timingSafeEqualString } from "@mimii/domain";
import { json, runEmailNotices } from "@mimii/server";
import { emailSender, readDeps } from "../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** The worker stops sending after about 40 s (budget) and leaves the rest for the next run. */
export const maxDuration = 60;

/**
 * Order e-mail worker (every 5 minutes, ADR-0033). Protected by CRON_SECRET. Needs only the database
 * and the e-mail sender. While FEATURE_EMAIL_NOTICES is off it only drops what was queued.
 */
export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  if (!secret || !timingSafeEqualString(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return json({ error: { code: "unauthenticated", message: "cron auth", requestId: crypto.randomUUID() } }, 401);
  }
  const flags = featureFlagsFromEnv(process.env);
  const sender = flags.emailNotices ? emailSender() : undefined;
  const webBaseUrl = process.env.WEB_BASE_URL ?? "";
  if (flags.emailNotices && !webBaseUrl.startsWith("https://") && !webBaseUrl.startsWith("http://localhost")) {
    throw new Error("WEB_BASE_URL must be the storefront's https origin while e-mail notices are on");
  }
  const log = (msg: string, fields: Record<string, unknown>) => console.error(JSON.stringify({ msg, ...fields }));
  const result = await runEmailNotices({
    db: readDeps().db,
    emailEnabled: flags.emailNotices,
    giftsEnabled: flags.gifts,
    shopEnabled: flags.shopGoods || flags.shopLottery,
    webBaseUrl,
    brandName: brandFromEnv(process.env).name,
    log,
    ...(sender ? { sender } : {}),
  });
  if (result.failed > 0 || result.halted) log("email run", { ...result });
  // The sending service refused our key or domain: fail the cron so it alerts (nothing was lost).
  return json(result, result.alert ? 503 : 200);
}
