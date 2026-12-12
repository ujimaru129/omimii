import { timingSafeEqualString } from "@mimii/domain";
import { z } from "zod";
import { AppError } from "../errors";

/**
 * RevenueCat webhook + REST adapter.
 *
 * UNVERIFIED (see docs/adr/0004-billing-and-entitlements.md): the official docs host could not be
 * reached from the build environment, so the field names and event types below follow the
 * team's prior knowledge of RevenueCat API v1 and MUST be checked against
 * https://www.revenuecat.com/docs/integrations/webhooks before Phase0 sign-off. The design does not
 * trust the webhook body for granting: every grant is re-verified with the REST API.
 */

export const RevenueCatEvent = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  app_user_id: z.string().min(1).optional(),
  original_app_user_id: z.string().optional(),
  aliases: z.array(z.string()).optional(),
  product_id: z.string().optional(),
  transaction_id: z.string().optional(),
  original_transaction_id: z.string().optional(),
  environment: z.enum(["SANDBOX", "PRODUCTION"]),
  store: z.string().optional(),
  app_id: z.string().optional(),
  price_in_purchased_currency: z.number().nullable().optional(),
  currency: z.string().nullable().optional(),
  purchased_at_ms: z.number().nullable().optional(),
  event_timestamp_ms: z.number().optional(),
  cancel_reason: z.string().nullable().optional(),
  transferred_from: z.array(z.string()).optional(),
  transferred_to: z.array(z.string()).optional(),
}).loose();
export type RevenueCatEvent = z.infer<typeof RevenueCatEvent>;

export const RevenueCatWebhookBody = z.object({ api_version: z.string().optional(), event: RevenueCatEvent }).loose();

export function checkRevenueCatAuthorization(header: string | null, expected: string): void {
  if (!expected) throw new AppError("unavailable", "webhook auth not configured");
  if (!header || !timingSafeEqualString(header, expected)) throw new AppError("unauthenticated", "bad webhook authorization");
}

export type StoreProvider = "apple" | "google";

export function storeToProvider(store: string | undefined): StoreProvider | null {
  if (store === "APP_STORE" || store === "MAC_APP_STORE") return "apple";
  if (store === "PLAY_STORE") return "google";
  return null; // STRIPE / PROMOTIONAL / AMAZON / etc are not accepted through this path
}

export type RevenueCatAction =
  | { kind: "purchase"; provider: StoreProvider; appUserId: string; productId: string; transactionId: string }
  | { kind: "refund"; provider: StoreProvider; transactionId: string; reason: string }
  | { kind: "transfer"; from: string[]; to: string[] }
  | { kind: "ignore"; reason: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Pure mapping from an event to the action we take. Granting still requires REST verification. */
export function classifyRevenueCatEvent(ev: RevenueCatEvent, allowedAppIds: string[]): RevenueCatAction {
  if (ev.type === "TEST") return { kind: "ignore", reason: "test event" };
  if (allowedAppIds.length > 0 && (!ev.app_id || !allowedAppIds.includes(ev.app_id))) {
    return { kind: "ignore", reason: `unknown app_id ${ev.app_id ?? "-"}` };
  }
  if (ev.type === "TRANSFER") return { kind: "transfer", from: ev.transferred_from ?? [], to: ev.transferred_to ?? [] };

  const provider = storeToProvider(ev.store);
  if (!provider) return { kind: "ignore", reason: `unsupported store ${ev.store ?? "-"}` };
  const tx = ev.transaction_id;
  if (!tx) return { kind: "ignore", reason: "no transaction id" };

  if (ev.type === "NON_RENEWING_PURCHASE") {
    if (!ev.app_user_id || !UUID.test(ev.app_user_id) || !ev.product_id) {
      // Anonymous ($RCAnonymousID:...) purchases are not accepted: login is required before purchase.
      throw new AppError("invalid_input", "purchase without a known app user id");
    }
    return { kind: "purchase", provider, appUserId: ev.app_user_id, productId: ev.product_id, transactionId: tx };
  }
  if (ev.type === "CANCELLATION" && ev.cancel_reason === "CUSTOMER_SUPPORT") {
    // For non-subscriptions a refund is reported as CANCELLATION with CUSTOMER_SUPPORT (to verify).
    return { kind: "refund", provider, transactionId: tx, reason: "store refund" };
  }
  return { kind: "ignore", reason: `event ${ev.type} not used in phase1` };
}

// ------------------------------------------------------------------------------------- REST verify
export interface VerifiedStoreTransaction {
  transactionId: string;
  productId: string;
  provider: StoreProvider;
  environment: "sandbox" | "production";
  purchasedAt: Date;
}

export interface RevenueCatVerifier {
  /** Non-subscription transactions RevenueCat currently reports for the customer. */
  listNonSubscriptionTransactions(appUserId: string): Promise<VerifiedStoreTransaction[]>;
}

const SubscriberResponse = z.object({
  subscriber: z.object({
    non_subscriptions: z.record(
      z.string(),
      z.array(z.object({
        id: z.string().optional(),
        store_transaction_id: z.string(),
        purchase_date: z.string(),
        store: z.string(),
        is_sandbox: z.boolean(),
      }).loose()),
    ).default({}),
  }).loose(),
}).loose();

/** REST API v1 GET /subscribers/{app_user_id} (UNVERIFIED shape; isolated here for easy change). */
export function createRevenueCatRestVerifier(opts: { secretApiKey: string; baseUrl?: string; fetchImpl?: typeof fetch; timeoutMs?: number }): RevenueCatVerifier {
  const base = opts.baseUrl ?? "https://api.revenuecat.com/v1";
  const f = opts.fetchImpl ?? fetch;
  return {
    async listNonSubscriptionTransactions(appUserId) {
      let res: Response;
      try {
        res = await f(`${base}/subscribers/${encodeURIComponent(appUserId)}`, {
          headers: { authorization: `Bearer ${opts.secretApiKey}`, accept: "application/json" },
          // A hung provider must not hold the request (or the cron batch) open.
          signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
        });
      } catch {
        throw new AppError("unavailable", "revenuecat unreachable or timed out");
      }
      if (res.status === 404) return [];
      if (!res.ok) throw new AppError("unavailable", `revenuecat ${res.status}`);
      const body = SubscriberResponse.parse(await res.json());
      const out: VerifiedStoreTransaction[] = [];
      for (const [productId, txs] of Object.entries(body.subscriber.non_subscriptions)) {
        for (const t of txs) {
          const provider = storeToProvider(t.store.toUpperCase());
          if (!provider) continue;
          out.push({
            transactionId: t.store_transaction_id,
            productId,
            provider,
            environment: t.is_sandbox ? "sandbox" : "production",
            purchasedAt: new Date(t.purchase_date),
          });
        }
      }
      return out;
    },
  };
}
