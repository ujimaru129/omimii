import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { billingSync, checkout, drainBillingInbox, getOrder, revenueCatWebhook, stripeWebhook } from "../src/index";
import { activeTracks, db, makeDeps, newUser, post, rcEvent, SEED, tokenFor } from "./helpers";

const AUTH = { authorization: "Bearer test-webhook-secret" };
const storyTracks = (c: number) => [1, 2, 3, 4, 5].map((n) => SEED.track(c, n)).sort();

async function storePurchase(ctx: ReturnType<typeof makeDeps>, user: string, slug: string, tx = `tx_${randomUUID()}`, env: "sandbox" | "production" = "sandbox") {
  ctx.revenueCat.add(user, { transactionId: tx, productId: SEED.sku(slug), provider: "apple", environment: env });
  const res = await revenueCatWebhook(ctx.deps)(
    post("/v1/webhooks/revenuecat", rcEvent({ app_user_id: user, product_id: SEED.sku(slug), transaction_id: tx, environment: env === "sandbox" ? "SANDBOX" : "PRODUCTION" }), AUTH),
  );
  expect(res.status).toBe(200);
  await drainBillingInbox(ctx.deps);
  return tx;
}

async function storeRefund(ctx: ReturnType<typeof makeDeps>, user: string, tx: string) {
  ctx.revenueCat.remove(user, tx);
  await revenueCatWebhook(ctx.deps)(
    post("/v1/webhooks/revenuecat", rcEvent({ type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT", app_user_id: user, transaction_id: tx, product_id: "x" }), AUTH),
  );
  await drainBillingInbox(ctx.deps);
}

describe("store purchases via RevenueCat", () => {
  it("T04: single purchase grants exactly one track after server verification", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    await storePurchase(ctx, u, "short-1-1");
    expect(await activeTracks(u)).toEqual([SEED.track(1, 1)]);
  });

  it("T05: set purchase grants its 5 frozen tracks; composition cannot change afterwards", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    await storePurchase(ctx, u, "story-2");
    expect(await activeTracks(u)).toEqual(storyTracks(2));
    await expect(db.query("delete from product_tracks where product_id = $1 and position = 5", [SEED.story(2)])).rejects.toThrow(/frozen/);
    await expect(db.query("delete from skus where external_id = $1", [SEED.sku("story-2")])).rejects.toThrow(/cannot be deleted/);
  });

  it("T06 + T07: single then set; refunding the set keeps the single", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    await storePurchase(ctx, u, "short-3-2");
    const setTx = await storePurchase(ctx, u, "story-3");
    expect(await activeTracks(u)).toEqual(storyTracks(3));
    const grants = await db.query("select count(*)::int n from purchase_grants where user_id = $1 and track_id = $2", [u, SEED.track(3, 2)]);
    expect(grants.rows[0].n).toBe(2); // overlapping grants stored separately
    await storeRefund(ctx, u, setTx);
    expect(await activeTracks(u)).toEqual([SEED.track(3, 2)]);
  });

  it("T09: duplicate and out-of-order webhooks converge; refunds are never undone", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    const tx = `tx_${randomUUID()}`;
    // refund arrives first → cannot apply yet → retried later
    await revenueCatWebhook(ctx.deps)(post("/x", rcEvent({ id: "refund-1-" + tx, type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT", app_user_id: u, transaction_id: tx }), AUTH));
    await drainBillingInbox(ctx.deps);
    const st = await db.query("select status from billing_events where event_id = $1", ["refund-1-" + tx]);
    expect(st.rows[0].status).toBe("retry");

    // purchase event delivered twice
    ctx.revenueCat.add(u, { transactionId: tx, productId: SEED.sku("short-4-1"), provider: "apple", environment: "sandbox" });
    const ev = rcEvent({ id: "purchase-" + tx, app_user_id: u, product_id: SEED.sku("short-4-1"), transaction_id: tx });
    const r1 = await (await revenueCatWebhook(ctx.deps)(post("/x", ev, AUTH))).json();
    const r2 = await (await revenueCatWebhook(ctx.deps)(post("/x", ev, AUTH))).json();
    expect([r1.duplicate, r2.duplicate]).toEqual([false, true]);
    await drainBillingInbox(ctx.deps);
    expect(await activeTracks(u)).toEqual([SEED.track(4, 1)]);

    // the delayed refund retry now applies
    await db.query("update billing_events set next_attempt_at = now() where event_id = $1", ["refund-1-" + tx]);
    await drainBillingInbox(ctx.deps);
    expect(await activeTracks(u)).toEqual([]);

    // an old success event replayed later must not resurrect the grant
    ctx.revenueCat.add(u, { transactionId: tx, productId: SEED.sku("short-4-1"), provider: "apple", environment: "sandbox" });
    await revenueCatWebhook(ctx.deps)(post("/x", { ...ev, event: { ...ev.event, id: "replay-" + tx } }, AUTH));
    await drainBillingInbox(ctx.deps);
    expect(await activeTracks(u)).toEqual([]);
    const orders = await db.query("select count(*)::int n, max(state) s from orders where external_tx_id = $1", [tx]);
    expect(orders.rows[0]).toEqual({ n: 1, s: "refunded" });
  });

  it("does not grant when the provider does not confirm the transaction", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    await revenueCatWebhook(ctx.deps)(post("/x", rcEvent({ app_user_id: u, product_id: SEED.sku("short-1-2"), transaction_id: "tx-unconfirmed-" + u }), AUTH));
    await drainBillingInbox(ctx.deps);
    expect(await activeTracks(u)).toEqual([]);
  });

  it("T24: forged webhooks are rejected and grant nothing", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    const body = rcEvent({ app_user_id: u, product_id: SEED.sku("short-1-3"), transaction_id: "tx-forged-" + u });
    expect((await revenueCatWebhook(ctx.deps)(post("/x", body, { authorization: "Bearer wrong" }))).status).toBe(401);
    expect((await revenueCatWebhook(ctx.deps)(post("/x", body))).status).toBe(401);
    expect((await stripeWebhook(ctx.deps)(post("/x", { id: "evt_1", type: "checkout.session.completed" }, { "stripe-signature": "forged" }))).status).toBe(400);
    const n = await db.query("select count(*)::int n from billing_events where payload::text like $1", [`%${u}%`]);
    expect(n.rows[0].n).toBe(0);
  });

  it("T25: sandbox purchases never unlock production", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    await storePurchase(ctx, u, "short-5-1");
    expect(await activeTracks(u, "sandbox")).toEqual([SEED.track(5, 1)]);
    expect(await activeTracks(u, "production")).toEqual([]);
    const prod = await db.query("select public.has_track_access($1,$2,'production') ok", [u, SEED.track(5, 1)]);
    expect(prod.rows[0].ok).toBe(false);
  });

  it("T10/T11: billing sync restores purchases from the provider for the authenticated user", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    ctx.revenueCat.add(u, { transactionId: "tx-sync-" + u, productId: SEED.sku("short-2-5"), provider: "google", environment: "sandbox" });
    const res = await billingSync(ctx.deps)(post("/v1/billing/sync", { provider: "revenuecat" }, { authorization: `Bearer ${await tokenFor(u)}` }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "verified", grantedTrackIds: [SEED.track(2, 5)] });
  });

  it("T12: another account restoring the same transaction gets no automatic transfer", async () => {
    const ctx = makeDeps();
    const owner = await newUser();
    const other = await newUser();
    const tx = await storePurchase(ctx, owner, "short-2-4");
    ctx.revenueCat.add(other, { transactionId: tx, productId: SEED.sku("short-2-4"), provider: "apple", environment: "sandbox" });
    const res = await billingSync(ctx.deps)(post("/v1/billing/sync", { provider: "revenuecat" }, { authorization: `Bearer ${await tokenFor(other)}` }));
    expect((await res.json()).status).toBe("pending");
    expect(await activeTracks(other)).toEqual([]);
    expect(await activeTracks(owner)).toEqual([SEED.track(2, 4)]);
    const flagged = await db.query("select needs_review from orders where external_tx_id = $1", [tx]);
    expect(flagged.rows[0].needs_review).toBe(true);
  });

  it("concurrent inbox drains process each event exactly once", async () => {
    const ctx = makeDeps();
    const users = await Promise.all([1, 2, 3, 4].map(() => newUser()));
    for (const [i, u] of users.entries()) {
      const tx = `tx-drain-${i}-${u}`;
      ctx.revenueCat.add(u, { transactionId: tx, productId: SEED.sku("short-1-1"), provider: "apple", environment: "sandbox" });
      await revenueCatWebhook(ctx.deps)(post("/x", rcEvent({ id: `drain-${u}`, app_user_id: u, product_id: SEED.sku("short-1-1"), transaction_id: tx }), AUTH));
    }
    const runs = await Promise.all([drainBillingInbox(ctx.deps), drainBillingInbox(ctx.deps), drainBillingInbox(ctx.deps)]);
    expect(runs.reduce((n, r) => n + r.processed, 0)).toBeGreaterThanOrEqual(4);
    const ev = await db.query("select status, attempts from billing_events where event_id = any($1)", [users.map((u) => `drain-${u}`)]);
    expect(ev.rows.every((r) => r.status === "done" && r.attempts === 1)).toBe(true);
    for (const u of users) expect(await activeTracks(u)).toEqual([SEED.track(1, 1)]);
  });

  it("rejects anonymous RevenueCat users (login required before purchase)", async () => {
    const ctx = makeDeps();
    await revenueCatWebhook(ctx.deps)(post("/x", rcEvent({ id: "anon-evt", app_user_id: "$RCAnonymousID:abc", product_id: SEED.sku("short-1-1"), transaction_id: "tx-anon" }), AUTH));
    await drainBillingInbox(ctx.deps);
    const e = await db.query("select status, last_error from billing_events where event_id = 'anon-evt'");
    expect(e.rows[0].status).toBe("done");
    expect(e.rows[0].last_error).toMatch(/rejected/);
    expect((await db.query("select count(*)::int n from orders where external_tx_id = 'tx-anon'")).rows[0].n).toBe(0);
  });
});

describe("web purchases via Stripe", () => {
  async function stripePaid(ctx: ReturnType<typeof makeDeps>, user: string, productId: string) {
    const res = await checkout(ctx.deps)(post("/v1/checkout", { productId, idempotencyKey: `idem-${randomUUID()}` }, { authorization: `Bearer ${await tokenFor(user)}` }));
    expect(res.status).toBe(200);
    const { orderId } = await res.json();
    const sessionId = [...ctx.stripe.sessions.values()].find((s) => s.orderId === orderId)!.id;
    const pi = `pi_${randomUUID()}`;
    const amount = Number((await db.query("select amount_minor from orders where id = $1", [orderId])).rows[0].amount_minor);
    ctx.stripe.sessions.set(sessionId, { ...ctx.stripe.sessions.get(sessionId)!, paymentStatus: "paid", status: "complete", userId: user, amountTotal: amount, paymentIntentId: pi });
    const ev = { id: `evt_${randomUUID()}`, type: "checkout.session.completed", livemode: false, created: 1, data: { object: { id: sessionId, payment_status: "paid", metadata: { order_id: orderId } } } };
    expect((await stripeWebhook(ctx.deps)(post("/x", ev, { "stripe-signature": "valid" }))).status).toBe(200);
    await drainBillingInbox(ctx.deps);
    return { orderId, pi, sessionId };
  }

  it("T13: web set purchase grants after verified session; amount comes from the server", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    const { orderId } = await stripePaid(ctx, u, SEED.story(4));
    expect(await activeTracks(u)).toEqual(storyTracks(4));
    const o = await db.query("select amount_minor, state from orders where id = $1", [orderId]);
    expect(o.rows[0]).toEqual({ amount_minor: "1650", state: "paid" });
    expect(ctx.stripe.created[0]?.priceId).toBe(SEED.price("story-4"));
  });

  it("T08: unpaid/expired checkout grants nothing", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    const res = await checkout(ctx.deps)(post("/v1/checkout", { productId: SEED.short(1, 5), idempotencyKey: "idem-expire-" + u }, { authorization: `Bearer ${await tokenFor(u)}` }));
    const { orderId } = await res.json();
    await stripeWebhook(ctx.deps)(post("/x", { id: `evt_${randomUUID()}`, type: "checkout.session.expired", livemode: false, created: 1, data: { object: { id: "cs", metadata: { order_id: orderId } } } }, { "stripe-signature": "valid" }));
    await drainBillingInbox(ctx.deps);
    expect(await activeTracks(u)).toEqual([]);
    expect((await db.query("select state from orders where id = $1", [orderId])).rows[0].state).toBe("canceled");
  });

  it("partial refund flags for review without revoking; full refund revokes", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    const { pi } = await stripePaid(ctx, u, SEED.story(5));
    const refund = (full: boolean) =>
      stripeWebhook(ctx.deps)(post("/x", { id: `evt_${randomUUID()}`, type: "charge.refunded", livemode: false, created: 2, data: { object: { payment_intent: pi, refunded: full, amount: 1650, amount_refunded: full ? 1650 : 330 } } }, { "stripe-signature": "valid" }));
    await refund(false);
    await drainBillingInbox(ctx.deps);
    expect(await activeTracks(u)).toEqual(storyTracks(5));
    await refund(true);
    await drainBillingInbox(ctx.deps);
    expect(await activeTracks(u)).toEqual([]);
  });

  it("concurrent checkout taps produce one open order; client price is ignored; owned products are refused", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    const tok = await tokenFor(u);
    const reqs = Array.from({ length: 6 }, (_, i) =>
      checkout(ctx.deps)(post("/v1/checkout", { productId: SEED.short(5, 5), idempotencyKey: `idem-race-${i}-${u}` }, { authorization: `Bearer ${tok}` })),
    );
    const results = await Promise.all(reqs.map(async (r) => (await r).json()));
    expect(new Set(results.map((r) => r.orderId)).size).toBe(1);
    const withPrice = await checkout(ctx.deps)(post("/v1/checkout", { productId: SEED.short(5, 5), idempotencyKey: "idem-price-" + u, amount: 1 }, { authorization: `Bearer ${tok}` }));
    expect(withPrice.status).toBe(400);

    const v = await newUser();
    await stripePaid(ctx, v, SEED.short(5, 4));
    const again = await checkout(ctx.deps)(post("/v1/checkout", { productId: SEED.short(5, 4), idempotencyKey: "idem-again-" + v }, { authorization: `Bearer ${await tokenFor(v)}` }));
    expect(again.status).toBe(409);
  });

  it("order status: buyer only; a late webhook is covered by asking Stripe; redirect alone grants nothing", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    const tok = await tokenFor(u);
    const res = await checkout(ctx.deps)(post("/v1/checkout", { productId: SEED.short(2, 3), idempotencyKey: "idem-status-" + u }, { authorization: `Bearer ${tok}` }));
    const { orderId } = await res.json();
    const status = async (token: string, id = orderId) => getOrder(ctx.deps)(new Request(`https://api.test/v1/orders/${id}`, { headers: { authorization: `Bearer ${token}` } }), id);

    // Customer returned from Checkout but Stripe has not been paid: still pending, nothing granted.
    let r = await status(tok);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ orderId, status: "pending", product: { id: SEED.short(2, 3) } });
    expect(await activeTracks(u)).toEqual([]);

    // Another user cannot see it; unknown ids are 404 too.
    expect((await status(await tokenFor(await newUser()))).status).toBe(404);
    expect((await status(tok, "not-a-uuid")).status).toBe(404);

    // Paid at Stripe, webhook not delivered yet: the poll verifies the session server-side.
    const sessionId = [...ctx.stripe.sessions.values()].find((s) => s.orderId === orderId)!.id;
    const amount = Number((await db.query("select amount_minor from orders where id = $1", [orderId])).rows[0].amount_minor);
    ctx.stripe.sessions.set(sessionId, { ...ctx.stripe.sessions.get(sessionId)!, paymentStatus: "paid", status: "complete", userId: u, amountTotal: amount, paymentIntentId: `pi_${randomUUID()}` });
    r = await status(tok);
    expect(await r.json()).toMatchObject({ status: "paid", amount });
    expect(await activeTracks(u)).toEqual([SEED.track(2, 3)]);

    // The late webhook then arrives: idempotent, still exactly one grant.
    await stripeWebhook(ctx.deps)(post("/x", { id: `evt_${randomUUID()}`, type: "checkout.session.completed", livemode: false, created: 1, data: { object: { id: sessionId, payment_status: "paid", metadata: { order_id: orderId } } } }, { "stripe-signature": "valid" }));
    await drainBillingInbox(ctx.deps);
    expect(await activeTracks(u)).toEqual([SEED.track(2, 3)]);
  });

  it("order status: expired checkout reads as closed", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    const tok = await tokenFor(u);
    const { orderId } = await (await checkout(ctx.deps)(post("/v1/checkout", { productId: SEED.short(2, 4), idempotencyKey: "idem-closed-" + u }, { authorization: `Bearer ${tok}` }))).json();
    await stripeWebhook(ctx.deps)(post("/x", { id: `evt_${randomUUID()}`, type: "checkout.session.expired", livemode: false, created: 1, data: { object: { id: "cs", metadata: { order_id: orderId } } } }, { "stripe-signature": "valid" }));
    const r = await getOrder(ctx.deps)(new Request(`https://api.test/v1/orders/${orderId}`, { headers: { authorization: `Bearer ${tok}` } }), orderId);
    expect(await r.json()).toMatchObject({ status: "closed" });
    expect(await activeTracks(u)).toEqual([]);
  });
});
