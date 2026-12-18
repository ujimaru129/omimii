import type { BillingEnvironment, ShopShipping } from "@mimii/domain";
import type { Db } from "../db";
import { AppError, dbErrorKey } from "../errors";
import { classifyRevenueCatEvent, RevenueCatEvent, type RevenueCatVerifier } from "./revenuecat";
import { classifyStripeEvent, redactStripeEvent, type StripeGateway, type VerifiedCheckoutSession } from "./stripe";
import type Stripe from "stripe";

export interface BillingDeps {
  db: Db;
  revenueCat: RevenueCatVerifier;
  stripe: StripeGateway;
  allowedRevenueCatAppIds: string[];
  log?: (msg: string, fields: Record<string, unknown>) => void;
}

/** Outcome of processing one inbox event. `retry` means "not yet resolvable, try again later". */
export type ProcessResult = { ok: true; orderId?: string | null; shopOrderId?: string | null; note: string } | { ok: false; retry: true; error: string };

// ----------------------------------------------------------------------------- inbox (persist first)
export async function recordRevenueCatEvent(db: Db, ev: RevenueCatEvent, raw: unknown): Promise<boolean> {
  const env: BillingEnvironment = ev.environment === "PRODUCTION" ? "production" : "sandbox";
  const at = ev.event_timestamp_ms ? new Date(ev.event_timestamp_ms) : null;
  const r = await db.query<{ inserted: boolean }>(
    "select public.record_billing_event('revenuecat', $1, $2, $3, $4, $5) as inserted",
    [env, ev.id, ev.type, at, JSON.stringify(raw)],
  );
  return r.rows[0]?.inserted === true;
}

export async function recordStripeEvent(db: Db, ev: Stripe.Event): Promise<boolean> {
  const env: BillingEnvironment = ev.livemode ? "production" : "sandbox";
  const r = await db.query<{ inserted: boolean }>(
    "select public.record_billing_event('stripe', $1, $2, $3, $4, $5) as inserted",
    [env, ev.id, ev.type, new Date(ev.created * 1000), JSON.stringify(redactStripeEvent(ev))],
  );
  return r.rows[0]?.inserted === true;
}

// ----------------------------------------------------------------------------- processing
async function applyVerifiedPurchase(
  db: Db,
  p: {
    provider: "apple" | "google" | "stripe";
    environment: BillingEnvironment;
    userId: string;
    sku: string;
    tx: string;
    amount: number | null;
    currency: string | null;
    paidAt: Date | null;
    orderId?: string | null;
    sessionId?: string | null;
  },
): Promise<{ orderId: string; outcome: string }> {
  const r = await db.query<{ order_id: string; outcome: string }>(
    "select * from public.apply_verified_purchase($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    [p.provider, p.environment, p.userId, p.sku, p.tx, p.amount, p.currency, p.paidAt, p.orderId ?? null, p.sessionId ?? null],
  );
  const row = r.rows[0];
  if (!row) throw new Error("apply_verified_purchase returned nothing");
  return { orderId: row.order_id, outcome: row.outcome };
}

async function applyRefund(db: Db, provider: string, env: BillingEnvironment, tx: string, kind: "full" | "partial" | "revoke", reason: string) {
  const r = await db.query<{ order_id: string | null; outcome: string }>(
    "select * from public.apply_refund($1,$2,$3,$4,$5)",
    [provider, env, tx, kind, reason],
  );
  return r.rows[0] ?? { order_id: null, outcome: "order_not_found" };
}

// ----------------------------------------------------------------------------- shop (ADR-0031)
/**
 * The only path that pays a shop order, takes its stock and draws its prizes. Callers have verified
 * the payment with the provider (Stripe session re-read / RevenueCat REST); never a client claim.
 */
async function applyVerifiedShopPayment(
  db: Db,
  p: {
    provider: "apple" | "google" | "stripe";
    environment: BillingEnvironment;
    userId: string;
    tx: string;
    amount: number | null;
    currency: string | null;
    paidAt: Date | null;
    orderId?: string | null;
    sessionId?: string | null;
    sku?: string | null;
    shipping?: ShopShipping | null;
    /** A cart (B41): every line is paid by this one payment. */
    cartId?: string | null;
  },
): Promise<{ orderId: string; outcome: string; lines: { orderId: string; outcome: string }[] }> {
  const r = await db.query<{ order_id: string; outcome: string }>(
    "select * from public.apply_verified_shop_payment($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
    [p.provider, p.environment, p.userId, p.tx, p.amount, p.currency, p.paidAt, p.orderId ?? null, p.sessionId ?? null, p.sku ?? null,
      p.shipping ? JSON.stringify(p.shipping) : null, p.cartId ?? null],
  );
  const row = r.rows[0];
  if (!row) throw new Error("apply_verified_shop_payment returned nothing");
  const lines = r.rows.map((x) => ({ orderId: x.order_id, outcome: x.outcome }));
  // A cart reports one outcome: the first line that is not simply paid (oversold, mismatch, …), else "paid".
  const outcome = lines.find((l) => l.outcome !== "paid")?.outcome ?? row.outcome;
  return { orderId: row.order_id, outcome, lines };
}

async function applyShopRefund(db: Db, provider: string, env: BillingEnvironment, tx: string, kind: "full" | "partial" | "revoke", reason: string) {
  const r = await db.query<{ order_id: string | null; outcome: string }>(
    "select * from public.apply_shop_refund($1,$2,$3,$4,$5)",
    [provider, env, tx, kind, reason],
  );
  return r.rows[0] ?? { order_id: null, outcome: "order_not_found" };
}

/** A refund names a payment, not what it bought: content orders first, then shop orders. */
async function refundAny(db: Db, provider: string, env: BillingEnvironment, tx: string, kind: "full" | "partial" | "revoke", reason: string, early: string): Promise<ProcessResult> {
  const r = await applyRefund(db, provider, env, tx, kind, reason);
  if (r.outcome !== "order_not_found") return { ok: true, orderId: r.order_id, note: r.outcome };
  const s = await applyShopRefund(db, provider, env, tx, kind, reason);
  if (s.outcome !== "order_not_found") return { ok: true, shopOrderId: s.order_id, note: `shop ${s.outcome}` };
  return { ok: false, retry: true, error: early };
}

async function isShopSku(db: Db, provider: string, sku: string): Promise<boolean> {
  const r = await db.query("select 1 from public.shop_skus where provider = $1 and external_id = $2", [provider, sku]);
  return (r.rowCount ?? 0) > 0;
}

export async function processRevenueCat(deps: BillingDeps, env: BillingEnvironment, payload: unknown): Promise<ProcessResult> {
  const body = payload as { event?: unknown };
  const ev = RevenueCatEvent.parse(body.event);
  let action;
  try {
    action = classifyRevenueCatEvent(ev, deps.allowedRevenueCatAppIds);
  } catch (e) {
    if (e instanceof AppError) return { ok: true, note: `rejected: ${e.message}` }; // permanent; needs support
    throw e;
  }
  switch (action.kind) {
    case "ignore":
      return { ok: true, note: action.reason };
    case "transfer":
      // No automatic transfer of grants between accounts (PAYMENT.md). Support handles it.
      deps.log?.("revenuecat transfer requires support review", { from: action.from.length, to: action.to.length });
      return { ok: true, note: "transfer_needs_support" };
    case "refund":
      return refundAny(deps.db, action.provider, env, action.transactionId, "full", action.reason, "refund before purchase recorded");
    case "purchase": {
      // Never trust the webhook alone: confirm the transaction with RevenueCat's REST API.
      const verified = await deps.revenueCat.listNonSubscriptionTransactions(action.appUserId);
      const match = verified.find(
        (t) => t.transactionId === action.transactionId && t.productId === action.productId && t.provider === action.provider,
      );
      if (!match) return { ok: false, retry: true, error: "transaction not confirmed by provider" };
      if (match.environment !== env) return { ok: true, note: "environment mismatch; ignored" };
      try {
        if (await isShopSku(deps.db, action.provider, action.productId)) {
          const r = await applyVerifiedShopPayment(deps.db, {
            provider: action.provider, environment: env, userId: action.appUserId, tx: action.transactionId,
            amount: ev.price_in_purchased_currency != null ? Math.round(ev.price_in_purchased_currency) : null,
            currency: ev.currency ?? null, paidAt: match.purchasedAt, sku: action.productId,
          });
          return { ok: true, shopOrderId: r.orderId, note: `shop ${r.outcome}` };
        }
        const r = await applyVerifiedPurchase(deps.db, {
          provider: action.provider,
          environment: env,
          userId: action.appUserId,
          sku: action.productId,
          tx: action.transactionId,
          amount: ev.price_in_purchased_currency != null ? Math.round(ev.price_in_purchased_currency) : null,
          currency: ev.currency ?? null,
          paidAt: match.purchasedAt,
        });
        return { ok: true, orderId: r.orderId, note: r.outcome };
      } catch (e) {
        const key = dbErrorKey(e);
        if (key === "unknown_sku" || key === "unknown_user" || key === "environment_mismatch") {
          return { ok: true, note: `rejected: ${key}` }; // permanent; visible in the inbox for support
        }
        throw e;
      }
    }
  }
}

export async function processStripe(deps: BillingDeps, env: BillingEnvironment, payload: unknown): Promise<ProcessResult> {
  const action = classifyStripeEvent(payload as Stripe.Event);
  switch (action.kind) {
    case "ignore":
      return { ok: true, note: action.reason };
    case "session_pending":
      if (action.shopCartId) {
        await deps.db.query("select public.close_unpaid_shop_cart($1, 'pending')", [action.shopCartId]);
        return { ok: true, shopOrderId: await firstCartOrder(deps, action.shopCartId), note: "shop cart pending" };
      }
      if (action.shopOrderId) {
        await deps.db.query("select public.close_unpaid_shop_order($1, 'pending')", [action.shopOrderId]);
        return { ok: true, shopOrderId: action.shopOrderId, note: "shop pending" };
      }
      if (action.orderId) await deps.db.query("select public.close_unpaid_order($1, 'pending')", [action.orderId]);
      return { ok: true, orderId: action.orderId, note: "pending" };
    case "session_closed": {
      if (action.shopCartId) {
        const r = await deps.db.query<{ s: string }>("select public.close_unpaid_shop_cart($1, $2) as s", [action.shopCartId, action.state]);
        return { ok: true, shopOrderId: await firstCartOrder(deps, action.shopCartId), note: `shop cart ${r.rows[0]?.s ?? ""}` };
      }
      if (action.shopOrderId) {
        const r = await deps.db.query<{ s: string }>("select public.close_unpaid_shop_order($1, $2) as s", [action.shopOrderId, action.state]);
        return { ok: true, shopOrderId: r.rows[0]?.s === "not_found" ? null : action.shopOrderId, note: `shop ${r.rows[0]?.s ?? ""}` };
      }
      if (!action.orderId) return { ok: true, note: "no order id" };
      const r = await deps.db.query<{ s: string }>("select public.close_unpaid_order($1, $2) as s", [action.orderId, action.state]);
      return { ok: true, orderId: action.orderId, note: r.rows[0]?.s ?? "" };
    }
    case "session_paid":
      return verifyStripeSession(deps, env, action.sessionId);
    case "refund":
      return refundAny(deps.db, "stripe", env, action.paymentIntentId, action.full ? "full" : "partial", "stripe refund", "refund before purchase recorded");
    case "dispute_lost":
      return refundAny(deps.db, "stripe", env, action.paymentIntentId, "revoke", "chargeback lost", "dispute before purchase recorded");
  }
}

/**
 * Grants a web purchase only after re-reading the Checkout Session from Stripe (never from an
 * event body or a client claim). Used by the webhook inbox and by the order status poll, so a
 * delayed webhook does not keep a paid customer waiting. Idempotent via applyVerifiedPurchase.
 */
export async function verifyStripeSession(deps: BillingDeps, env: BillingEnvironment, sessionId: string): Promise<ProcessResult> {
  return applyStripeSession(deps, env, await deps.stripe.retrieveCheckoutSession(sessionId));
}

async function applyStripeSession(deps: BillingDeps, env: BillingEnvironment, s: VerifiedCheckoutSession): Promise<ProcessResult> {
  if (s.paymentStatus !== "paid" || !s.paymentIntentId) return { ok: false, retry: true, error: "session not paid yet" };
  if ((s.livemode ? "production" : "sandbox") !== env) return { ok: true, note: "environment mismatch; ignored" };
  if (s.currency?.toLowerCase() !== "jpy") return { ok: true, note: "rejected: currency" };
  if (s.shopCartId) return applyStripeShopCartSession(deps, env, s);
  if (s.shopOrderId) return applyStripeShopSession(deps, env, s);
  if (!s.orderId || !s.userId) return { ok: true, note: "rejected: session without our metadata" };
  // A gift (ADR-0032) is paid by its buyer; the order has no holder until it is received.
  const order = await deps.db.query<{ user_id: string | null; sku: string | null }>(
    `select case when g.order_id is not null then g.buyer_id else o.user_id end as user_id, s.external_id as sku
       from public.orders o left join public.skus s on s.id = o.sku_id left join public.gifts g on g.order_id = o.id
      where o.id = $1`,
    [s.orderId],
  );
  const row = order.rows[0];
  if (!row?.user_id || !row.sku) return { ok: true, note: "rejected: unknown order" };
  if (row.user_id !== s.userId) return { ok: true, note: "rejected: user mismatch" };
  const r = await applyVerifiedPurchase(deps.db, {
    provider: "stripe",
    environment: env,
    userId: row.user_id,
    sku: row.sku,
    tx: s.paymentIntentId,
    amount: s.amountTotal,
    currency: s.currency,
    paidAt: new Date(),
    orderId: s.orderId,
    sessionId: s.id,
  });
  // A second payment of an already paid order: the order is flagged; the inbox lists the event for
  // support (refund the second payment intent).
  if (r.outcome === "duplicate_payment") return { ok: true, orderId: r.orderId, note: `rejected: duplicate payment ${s.paymentIntentId}` };
  return { ok: true, orderId: r.orderId, note: r.outcome };
}

/** The first line of a cart: the webhook inbox links its events to it (support lookups). */
async function firstCartOrder(deps: BillingDeps, cartId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/.test(cartId)) return null;
  const r = await deps.db.query<{ id: string }>("select id from public.shop_orders where cart_id = $1 order by created_at, id limit 1", [cartId]);
  return r.rows[0]?.id ?? null;
}

async function applyStripeShopCartSession(deps: BillingDeps, env: BillingEnvironment, s: VerifiedCheckoutSession): Promise<ProcessResult> {
  if (!s.shopCartId || !s.userId || !s.paymentIntentId) return { ok: true, note: "rejected: shop cart session without our metadata" };
  if (!/^[0-9a-f-]{36}$/.test(s.shopCartId)) return { ok: true, note: "rejected: unknown shop cart" };
  const cart = (await deps.db.query<{ user_id: string | null }>("select user_id from public.shop_carts where id = $1", [s.shopCartId])).rows[0];
  if (!cart?.user_id) return { ok: true, note: "rejected: unknown shop cart" };
  if (cart.user_id !== s.userId) return { ok: true, note: "rejected: user mismatch" };
  const r = await applyVerifiedShopPayment(deps.db, {
    provider: "stripe", environment: env, userId: cart.user_id, tx: s.paymentIntentId,
    amount: s.amountTotal, currency: s.currency, paidAt: new Date(),
    cartId: s.shopCartId, sessionId: s.id, shipping: s.shipping,
  });
  return { ok: true, shopOrderId: r.orderId, note: `shop cart ${r.outcome}` };
}

async function applyStripeShopSession(deps: BillingDeps, env: BillingEnvironment, s: VerifiedCheckoutSession): Promise<ProcessResult> {
  if (!s.shopOrderId || !s.userId || !s.paymentIntentId) return { ok: true, note: "rejected: shop session without our metadata" };
  const order = (await deps.db.query<{ user_id: string | null }>("select user_id from public.shop_orders where id = $1", [s.shopOrderId])).rows[0];
  if (!order?.user_id) return { ok: true, note: "rejected: unknown shop order" };
  if (order.user_id !== s.userId) return { ok: true, note: "rejected: user mismatch" };
  const r = await applyVerifiedShopPayment(deps.db, {
    provider: "stripe", environment: env, userId: order.user_id, tx: s.paymentIntentId,
    amount: s.amountTotal, currency: s.currency, paidAt: new Date(),
    orderId: s.shopOrderId, sessionId: s.id, shipping: s.shipping,
  });
  return { ok: true, shopOrderId: r.orderId, note: `shop ${r.outcome}` };
}

/** Inbox worker: claim → process → finish. Safe to run concurrently (SKIP LOCKED). */
export async function drainBillingInbox(deps: BillingDeps, limit = 20): Promise<{ processed: number; failed: number }> {
  const claimed = await deps.db.query<{ provider: string; environment: BillingEnvironment; event_id: string; payload: unknown }>(
    "select provider, environment, event_id, payload from public.claim_billing_events($1)",
    [limit],
  );
  let failed = 0;
  for (const e of claimed.rows) {
    let result: ProcessResult;
    try {
      result = e.provider === "revenuecat" ? await processRevenueCat(deps, e.environment, e.payload) : await processStripe(deps, e.environment, e.payload);
    } catch (err) {
      result = { ok: false, retry: true, error: err instanceof Error ? err.message : String(err) };
    }
    if (!result.ok) failed++;
    const finish = (orderId: string | null) =>
      deps.db.query("select public.finish_billing_event($1,$2,$3,$4,$5,$6)", [
        e.provider, e.environment, e.event_id, result.ok, result.ok ? result.note : result.error, orderId,
      ]);
    try {
      await finish(result.ok ? (result.orderId ?? null) : null);
    } catch {
      // An order id taken from event metadata that is not in this database (e.g. another
      // environment sharing the Stripe account) must not block the inbox: finish without the link.
      await finish(null);
    }
    if (result.ok && result.shopOrderId) {
      await deps.db.query(
        "update public.billing_events set shop_order_id = $4 where provider = $1 and environment = $2 and event_id = $3",
        [e.provider, e.environment, e.event_id, result.shopOrderId],
      ).catch(() => undefined); // a link for support lookups only (unknown order: leave it out)
    }
  }
  return { processed: claimed.rows.length, failed };
}

// ----------------------------------------------------------------------------- client-triggered sync
/**
 * POST /v1/billing/sync (provider=revenuecat): reconciles the AUTHENTICATED user's store purchases
 * from RevenueCat's server API. The client's claim is never used as evidence.
 */
export async function syncRevenueCat(deps: BillingDeps, userId: string, env: BillingEnvironment) {
  const txs = await deps.revenueCat.listNonSubscriptionTransactions(userId);
  const granted: string[] = [];
  let pending = false;
  for (const t of txs.filter((x) => x.environment === env)) {
    try {
      if (await isShopSku(deps.db, t.provider, t.productId)) {
        // Consumables of digital lotteries (ADR-0031): pays the user's reservation and draws.
        const r = await applyVerifiedShopPayment(deps.db, {
          provider: t.provider, environment: env, userId, tx: t.transactionId,
          amount: null, currency: null, paidAt: t.purchasedAt, sku: t.productId,
        });
        if (r.outcome === "ownership_conflict") pending = true;
        continue;
      }
      const r = await applyVerifiedPurchase(deps.db, {
        provider: t.provider, environment: env, userId, sku: t.productId, tx: t.transactionId,
        amount: null, currency: null, paidAt: t.purchasedAt,
      });
      if (r.outcome === "granted" || r.outcome === "already_paid") granted.push(r.orderId);
      if (r.outcome === "ownership_conflict") pending = true;
    } catch (e) {
      if (dbErrorKey(e) === "unknown_sku") continue;
      throw e;
    }
  }
  const tracks = await deps.db.query<{ track_id: string }>(
    `select distinct g.track_id from public.purchase_grants g join public.orders o on o.id = g.order_id
      where g.user_id = $1 and g.revoked_at is null and o.environment = $2 and o.state in ('paid','partially_refunded')`,
    [userId, env],
  );
  return { status: pending ? ("pending" as const) : ("verified" as const), grantedTrackIds: tracks.rows.map((r) => r.track_id) };
}

// ----------------------------------------------------------------------------- reconciliation (cron)
export interface ReconcileSummary {
  /** Stripe checkouts still open after STALE_CHECKOUT that were looked up at Stripe. */
  checked: number;
  /** Of those, sessions Stripe reports as paid (granted through apply_verified_purchase). */
  paid: number;
  /** Orders closed: expired session, or no session created at all. */
  closed: number;
  /** Re-checks requested from the admin console that were carried out. */
  rechecked: number;
  errors: number;
  attention: { deadEvents: number; retryEvents: number; supportEvents: number; needsReview: number; giftRefundsDue: number };
}

const STALE_CHECKOUT_MINUTES = 10;
const ORPHAN_ORDER_HOURS = 24;

/**
 * Safety net for missed or delayed webhooks (QA sprint 4 照合). Runs with the inbox drain:
 *  - open Stripe checkouts older than 10 minutes are re-read from Stripe: paid → granted (same path
 *    as the webhook), expired → closed as canceled;
 *  - orders whose checkout session was never created (Stripe call failed) are closed after 24 h;
 *  - re-checks requested by support are carried out (Stripe session, or RevenueCat for store orders).
 * Never resurrects terminal orders: apply_verified_purchase and close_unpaid_order refuse to.
 */
export async function reconcileBilling(deps: BillingDeps, env: BillingEnvironment, limit = 25): Promise<ReconcileSummary> {
  const out: ReconcileSummary = { checked: 0, paid: 0, closed: 0, rechecked: 0, errors: 0, attention: { deadEvents: 0, retryEvents: 0, supportEvents: 0, needsReview: 0, giftRefundsDue: 0 } };
  const log = (msg: string, f: Record<string, unknown>) => deps.log?.(msg, f);

  const stale = await deps.db.query<{ id: string; provider_session_id: string }>(
    `select id, provider_session_id from public.orders
      where provider = 'stripe' and environment = $1 and state in ('created','pending') and provider_session_id is not null
        and updated_at < now() - make_interval(mins => $2)
      order by updated_at limit $3`,
    [env, STALE_CHECKOUT_MINUTES, limit],
  );
  for (const o of stale.rows) {
    out.checked++;
    try {
      const outcome = await checkStripeOrder(deps, env, o.id, o.provider_session_id);
      if (outcome === "paid") out.paid++;
      if (outcome === "closed") out.closed++;
    } catch (e) {
      out.errors++;
      log("reconcile: stripe lookup failed", { orderId: o.id, error: (e as Error).message });
    }
  }

  const orphans = await deps.db.query<{ s: string }>(
    `select public.close_unpaid_order(id, 'canceled') as s from public.orders
      where provider = 'stripe' and environment = $1 and state = 'created' and provider_session_id is null
        and created_at < now() - make_interval(hours => $2)
      limit $3`,
    [env, ORPHAN_ORDER_HOURS, limit],
  );
  out.closed += orphans.rows.filter((r) => r.s === "canceled").length;

  const requested = await deps.db.query<{ id: string; provider: string; user_id: string | null; provider_session_id: string | null }>(
    `select id, provider, user_id, provider_session_id from public.orders
      where environment = $1 and recheck_requested_at is not null order by recheck_requested_at limit $2`,
    [env, limit],
  );
  const syncedUsers = new Set<string>();
  for (const o of requested.rows) {
    let note: string;
    try {
      if (o.provider === "card") {
        note = "download card: nothing to recheck";
      } else if (o.provider === "stripe") {
        note = o.provider_session_id ? await checkStripeOrder(deps, env, o.id, o.provider_session_id) : "no checkout session";
      } else if (o.user_id) {
        if (!syncedUsers.has(o.user_id)) await syncRevenueCat(deps, o.user_id, env);
        syncedUsers.add(o.user_id);
        note = "store purchases re-synced";
      } else {
        note = "account deleted";
      }
      out.rechecked++;
    } catch (e) {
      out.errors++;
      note = `error: ${(e as Error).message}`;
      log("reconcile: requested re-check failed", { orderId: o.id, error: (e as Error).message });
    }
    const state = await deps.db.query<{ state: string }>(
      `update public.orders set recheck_requested_at = null, rechecked_at = now(), recheck_note = left($2, 500)
        where id = $1 returning state`,
      [o.id, note],
    );
    await deps.db.query("select public.audit(null, 'order.recheck', $1, $2)", [o.id, JSON.stringify({ note, state: state.rows[0]?.state })]);
  }

  const att = await deps.db.query<{ dead: number; retry: number; support: number; review: number; gift_refunds: number }>(
    `select (select count(*)::int from public.billing_events where environment = $1 and status = 'dead') as dead,
            (select count(*)::int from public.billing_events where environment = $1 and status = 'retry') as retry,
            (select count(*)::int from public.billing_events where environment = $1 and ${SUPPORT_EVENT_SQL}) as support,
            (select count(*)::int from public.orders where environment = $1 and needs_review) as review,
            (select count(*)::int from public.orders o join public.gifts g on g.order_id = o.id
              where o.environment = $1 and g.canceled_at is not null and o.state in ('paid','partially_refunded')) as gift_refunds`,
    [env],
  );
  const a = att.rows[0];
  if (a) out.attention = { deadEvents: a.dead, retryEvents: a.retry, supportEvents: a.support, needsReview: a.review, giftRefundsDue: a.gift_refunds };
  return out;
}

/** Webhook events processed without error that still need a person (rejected purchase, transfer). */
export const SUPPORT_EVENT_SQL =
  "status = 'done' and (last_error like 'rejected:%' or last_error = 'transfer_needs_support') and coalesce(processed_at, received_at) > now() - interval '90 days'";

async function checkStripeOrder(deps: BillingDeps, env: BillingEnvironment, orderId: string, sessionId: string): Promise<"paid" | "closed" | "open" | string> {
  const s = await deps.stripe.retrieveCheckoutSession(sessionId);
  if (s.paymentStatus === "paid") {
    const r = await applyStripeSession(deps, env, s);
    if (!r.ok) return r.error;
    return r.note === "granted" || r.note === "already_paid" || r.note.startsWith("rejected: duplicate payment") ? "paid" : r.note;
  }
  if (s.status === "expired") {
    const r = await deps.db.query<{ s: string }>("select public.close_unpaid_order($1, 'canceled') as s", [orderId]);
    return r.rows[0]?.s === "canceled" ? "closed" : (r.rows[0]?.s ?? "");
  }
  // Still open (customer may be paying) or a delayed method awaiting payment: leave it; touch so it
  // is not re-read every run.
  await deps.db.query("update public.orders set updated_at = now() where id = $1 and state in ('created','pending')", [orderId]);
  return "open";
}

// ----------------------------------------------------------------------------- shop housekeeping (cron)
export interface ShopHousekeepingSummary {
  released: number;
  checked: number;
  paid: number;
  closed: number;
  purgedAddresses: number;
  errors: number;
  attention: { needsReview: number; toShip: number };
}

/**
 * Runs with the billing drain (ADR-0031): gives lapsed reservations back to the stock, re-reads open
 * shop checkouts from Stripe (a missed webhook still pays through applyStripeShopSession), closes
 * checkouts whose session was never created, and erases shipping addresses past their keep period.
 */
export async function shopHousekeeping(deps: BillingDeps, env: BillingEnvironment, limit = 25): Promise<ShopHousekeepingSummary> {
  const out: ShopHousekeepingSummary = { released: 0, checked: 0, paid: 0, closed: 0, purgedAddresses: 0, errors: 0, attention: { needsReview: 0, toShip: 0 } };
  out.released = Number((await deps.db.query<{ n: number }>("select public.release_expired_shop_reservations(200) as n")).rows[0]?.n ?? 0);

  const stale = await deps.db.query<{ id: string; provider_session_id: string }>(
    `select id, provider_session_id from public.shop_orders
      where provider = 'stripe' and environment = $1 and state in ('created','pending') and provider_session_id is not null
        and updated_at < now() - interval '10 minutes' and created_at > now() - interval '3 days'
      order by updated_at limit $2`,
    [env, limit],
  );
  for (const o of stale.rows) {
    out.checked++;
    try {
      const s = await deps.stripe.retrieveCheckoutSession(o.provider_session_id);
      if (s.paymentStatus === "paid") {
        const r = await applyStripeSession(deps, env, s);
        if (r.ok) out.paid++;
      } else if (s.status === "expired") {
        const r = await deps.db.query<{ s: string }>("select public.close_unpaid_shop_order($1, 'canceled') as s", [o.id]);
        if (r.rows[0]?.s === "canceled") out.closed++;
      } else {
        await deps.db.query("update public.shop_orders set updated_at = now() where id = $1", [o.id]);
      }
    } catch (e) {
      out.errors++;
      deps.log?.("shop housekeeping: stripe lookup failed", { shopOrderId: o.id, error: (e as Error).message });
    }
  }

  // Carts (B41): the session is on the cart; the same checks for its open lines.
  const staleCarts = await deps.db.query<{ id: string; provider_session_id: string }>(
    `select c.id, c.provider_session_id from public.shop_carts c
      where c.environment = $1 and c.provider_session_id is not null and c.updated_at < now() - interval '10 minutes'
        and c.created_at > now() - interval '3 days'
        and exists (select 1 from public.shop_orders o where o.cart_id = c.id and o.state in ('created','pending'))
      order by c.updated_at limit $2`,
    [env, limit],
  );
  for (const c of staleCarts.rows) {
    out.checked++;
    try {
      const s = await deps.stripe.retrieveCheckoutSession(c.provider_session_id);
      if (s.paymentStatus === "paid") {
        const r = await applyStripeSession(deps, env, s);
        if (r.ok) out.paid++;
      } else if (s.status === "expired") {
        const r = await deps.db.query<{ s: string }>("select public.close_unpaid_shop_cart($1, 'canceled') as s", [c.id]);
        if (r.rows[0]?.s === "canceled") out.closed++;
      } else {
        await deps.db.query("update public.shop_carts set updated_at = now() where id = $1", [c.id]);
      }
    } catch (e) {
      out.errors++;
      deps.log?.("shop housekeeping: stripe lookup failed", { shopCartId: c.id, error: (e as Error).message });
    }
  }

  // Checkouts whose session was never created (a cart line has its session on the cart).
  const orphans = await deps.db.query<{ s: string }>(
    `select public.close_unpaid_shop_order(o.id, 'canceled') as s from public.shop_orders o
      where o.provider = 'stripe' and o.environment = $1 and o.state = 'created' and o.provider_session_id is null
        and o.created_at < now() - interval '2 hours'
        and (o.cart_id is null or not exists (select 1 from public.shop_carts c where c.id = o.cart_id and c.provider_session_id is not null))
      limit $2`,
    [env, limit],
  );
  out.closed += orphans.rows.filter((r) => r.s === "canceled").length;
  out.purgedAddresses = Number((await deps.db.query<{ n: number }>("select public.purge_shop_shipping() as n")).rows[0]?.n ?? 0);
  const a = (await deps.db.query<{ review: number; ship: number }>(
    `select count(*) filter (where needs_review)::int as review, count(*) filter (where fulfilment = 'to_ship')::int as ship
       from public.shop_orders where environment = $1`,
    [env],
  )).rows[0];
  out.attention = { needsReview: a?.review ?? 0, toShip: a?.ship ?? 0 };
  return out;
}
