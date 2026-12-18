import { timingSafeEqualString } from "@mimii/domain";
import { drainBillingInbox, json, reconcileBilling, shopHousekeeping } from "@mimii/server";
import { deps } from "../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Scheduled billing worker (every minute): retries the webhook inbox, then reconciles open Stripe
 * checkouts and support re-check requests against the providers, and tidies shop orders. Protected by CRON_SECRET.
 */
export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET ?? "";
  if (!secret || !timingSafeEqualString(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) {
    return json({ error: { code: "unauthenticated", message: "cron auth", requestId: crypto.randomUUID() } }, 401);
  }
  const d = deps();
  const drain = await drainBillingInbox(d, 50);
  const reconcile = await reconcileBilling(d, d.environment);
  if (reconcile.attention.deadEvents > 0 || reconcile.attention.giftRefundsDue > 0 || reconcile.errors > 0) d.log?.("billing needs attention", { ...reconcile.attention, errors: reconcile.errors });
  // Goods / lotteries (ADR-0031): lapsed reservations back to stock, missed webhooks, address purge.
  const shop = await shopHousekeeping(d, d.environment);
  if (shop.errors > 0 || shop.attention.needsReview > 0) d.log?.("shop needs attention", { ...shop.attention, errors: shop.errors });
  return json({ drain, reconcile, shop });
}
