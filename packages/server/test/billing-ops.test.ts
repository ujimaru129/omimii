import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdminBillingAttention, AdminBillingEvent, AdminOrderDetail, AdminOrderPage } from "@mimii/domain";
import { describe, expect, it } from "vitest";
import { adminApi, billingSync, checkout, createFileStore, drainBillingInbox, reconcileBilling, stripeWebhook } from "../src/index";
import { activeTracks, db, makeDeps, newUser, post, SEED, tokenFor } from "./helpers";

// Sprint 4: rate limits, reconciliation of missed webhooks, and the support / refund console.

const storyTracks = (c: number) => [1, 2, 3, 4, 5].map((n) => SEED.track(c, n)).sort();
const store = createFileStore({ root: mkdtempSync(join(tmpdir(), "ops-")), baseUrl: "https://storage.test/api/dev/storage", secret: "s" });

async function staff(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}

function adminFor(ctx: ReturnType<typeof makeDeps>) {
  const api = adminApi({ db, verifyJwt: ctx.deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store });
  return async (method: string, path: string, user: string, body?: unknown, aal = "aal2") => {
    const res = await api(
      new Request(`https://api.test/v1/admin/${path}`, {
        method,
        headers: { authorization: `Bearer ${await tokenFor(user, { aal })}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      (path.split("?")[0] ?? "").split("/"),
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
}

/** Starts a web checkout; returns the order and its (fake) Stripe session. Nothing is paid yet. */
async function startCheckout(ctx: ReturnType<typeof makeDeps>, user: string, productId: string) {
  const res = await checkout(ctx.deps)(post("/v1/checkout", { productId, idempotencyKey: `idem-${randomUUID()}` }, { authorization: `Bearer ${await tokenFor(user)}` }));
  expect(res.status).toBe(200);
  const { orderId } = (await res.json()) as { orderId: string };
  const session = [...ctx.stripe.sessions.values()].find((s) => s.orderId === orderId);
  if (!session) throw new Error("no session");
  return { orderId, sessionId: session.id };
}

/** Stripe reports the session as paid, but the webhook never arrives (lost). */
async function paidAtStripe(ctx: ReturnType<typeof makeDeps>, user: string, orderId: string, sessionId: string) {
  const amount = Number((await db.query("select amount_minor from orders where id = $1", [orderId])).rows[0].amount_minor);
  const pi = `pi_${randomUUID()}`;
  const s = ctx.stripe.sessions.get(sessionId);
  if (!s) throw new Error("no session");
  ctx.stripe.sessions.set(sessionId, { ...s, paymentStatus: "paid", status: "complete", userId: user, amountTotal: amount, paymentIntentId: pi });
  return pi;
}

const backdate = (orderId: string, minutes: number) =>
  db.query("update orders set updated_at = now() - make_interval(mins => $2), created_at = now() - make_interval(mins => $2) where id = $1", [orderId, minutes]);
const stateOf = async (orderId: string) => (await db.query("select state from orders where id = $1", [orderId])).rows[0].state as string;

describe("rate limits", () => {
  it("billing/sync answers 429 with Retry-After once the per-user window is spent; other users are unaffected", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    const other = await newUser();
    // Fill this window and the next one, so the test does not depend on where in the minute it runs.
    await db.query(
      `insert into rate_limits(key, window_start, hits)
       select 'billingSync:' || $1, to_timestamp(floor(extract(epoch from now()) / 60) * 60) + make_interval(secs => 60 * i), 12
         from generate_series(0, 1) i`,
      [u],
    );
    const res = await billingSync(ctx.deps)(post("/v1/billing/sync", { provider: "revenuecat" }, { authorization: `Bearer ${await tokenFor(u)}` }));
    expect(res.status).toBe(429);
    expect((await res.json()).error.code).toBe("rate_limited");
    const wait = Number(res.headers.get("retry-after"));
    expect(wait).toBeGreaterThanOrEqual(1);
    expect(wait).toBeLessThanOrEqual(60);

    // The mobile confirmation polls 6 times: well inside the budget.
    for (let i = 0; i < 6; i++) {
      const ok = await billingSync(ctx.deps)(post("/v1/billing/sync", { provider: "revenuecat" }, { authorization: `Bearer ${await tokenFor(other)}` }));
      expect(ok.status).toBe(200);
    }
  });

  it("rate_limit_hit counts per key and window", async () => {
    const key = `t:${randomUUID()}`;
    const hit = async () => (await db.query<{ w: number }>("select rate_limit_hit($1, 3600, 2) as w", [key])).rows[0]?.w;
    expect(await hit()).toBe(0);
    expect(await hit()).toBe(0);
    expect(await hit()).toBeGreaterThan(0);
    await expect(db.query("select rate_limit_hit('x', 0, 1)")).rejects.toThrow(/invalid_input/);
  });
});

describe("reconciliation (cron)", () => {
  it("grants a paid checkout whose webhook was lost, closes expired ones, leaves open ones, cancels orphans", async () => {
    const ctx = makeDeps();
    const u = await newUser();

    const lost = await startCheckout(ctx, u, SEED.story(4));
    await paidAtStripe(ctx, u, lost.orderId, lost.sessionId);
    const expired = await startCheckout(ctx, u, SEED.short(4, 1));
    const sx = ctx.stripe.sessions.get(expired.sessionId);
    if (sx) ctx.stripe.sessions.set(expired.sessionId, { ...sx, status: "expired" });
    const open = await startCheckout(ctx, u, SEED.short(4, 2));
    const fresh = await startCheckout(ctx, u, SEED.short(4, 3));
    await paidAtStripe(ctx, u, fresh.orderId, fresh.sessionId); // paid but recent: the webhook may still come
    for (const o of [lost, expired, open]) await backdate(o.orderId, 15);
    const orphan = await db.query<{ id: string }>(
      `insert into orders(product_id, provider, state, environment, user_id, created_at, updated_at)
       values ($1, 'stripe', 'created', 'sandbox', $2, now() - interval '2 days', now() - interval '2 days') returning id`,
      [SEED.short(4, 5), u],
    );

    const sum = await reconcileBilling(ctx.deps, "sandbox", 200);
    expect(sum.paid).toBeGreaterThanOrEqual(1);
    expect(await stateOf(lost.orderId)).toBe("paid");
    expect(await stateOf(expired.orderId)).toBe("canceled");
    expect(await stateOf(open.orderId)).toBe("pending");
    expect(await stateOf(fresh.orderId)).toBe("pending");
    expect(await stateOf(orphan.rows[0]?.id ?? "")).toBe("canceled");
    expect(await activeTracks(u)).toEqual(storyTracks(4));
    // The open one was touched, so the next run does not ask Stripe again right away.
    const touched = await db.query("select updated_at > now() - interval '1 minute' as t from orders where id = $1", [open.orderId]);
    expect(touched.rows[0].t).toBe(true);

    // A second run changes nothing (idempotent).
    await reconcileBilling(ctx.deps, "sandbox", 200);
    expect(await stateOf(lost.orderId)).toBe("paid");
    expect((await db.query("select count(*)::int n from purchase_grants where order_id = $1", [lost.orderId])).rows[0].n).toBe(5);
  });
});

describe("support console: orders, review, re-check, webhook inbox", () => {
  it("roles: editor and non-MFA staff are refused (and audited); support and finance can search", async () => {
    const ctx = makeDeps();
    const cms = adminFor(ctx);
    const ed = await staff("editor");
    const sup = await staff("support");
    const fin = await staff("finance");
    expect((await cms("GET", "orders", ed)).status).toBe(403);
    expect((await cms("GET", "orders", sup, undefined, "aal1")).status).toBe(403);
    expect((await cms("GET", "orders", sup)).status).toBe(200);
    expect((await cms("GET", "orders", fin)).status).toBe(200);
    expect((await cms("GET", "billing/attention", ed)).status).toBe(403);
    const denied = await db.query("select count(*)::int n from audit_logs where actor = $1 and action = 'order.search' and outcome = 'denied'", [ed]);
    expect(denied.rows[0].n).toBe(1);
  });

  it("finds an order by e-mail, support ID, payment id and order id; audits the lookup without the e-mail", async () => {
    const ctx = makeDeps();
    const cms = adminFor(ctx);
    const sup = await staff("support");
    const u = await newUser();
    const c = await startCheckout(ctx, u, SEED.short(2, 1));
    const pi = await paidAtStripe(ctx, u, c.orderId, c.sessionId);
    // pay through the normal webhook
    await stripeWebhook(ctx.deps)(post("/x", { id: `evt_${randomUUID()}`, type: "checkout.session.completed", livemode: false, created: 1, data: { object: { id: c.sessionId, payment_status: "paid", metadata: { order_id: c.orderId } } } }, { "stripe-signature": "valid" }));
    await drainBillingInbox(ctx.deps);
    expect(await stateOf(c.orderId)).toBe("paid");

    const find = async (q: string) => ((await cms("GET", `orders?q=${encodeURIComponent(q)}`, sup)).body as AdminOrderPage).items.map((o) => o.id);
    expect(await find(`${u}@test.invalid`)).toContain(c.orderId);
    expect(await find(u.slice(0, 8).toUpperCase())).toContain(c.orderId);
    expect(await find(`${u.slice(0, 8)}-202612121530`)).toContain(c.orderId);
    expect(await find(pi)).toEqual([c.orderId]);
    expect(await find(c.sessionId)).toEqual([c.orderId]);
    expect(await find(c.orderId)).toEqual([c.orderId]);
    expect(await find("100%_")).toEqual([]);

    const log = await db.query<{ detail: unknown }>("select detail from audit_logs where actor = $1 and action = 'order.search'", [sup]);
    expect(log.rows.length).toBe(7);
    expect(JSON.stringify(log.rows)).not.toContain("@test.invalid");

    const d = (await cms("GET", `orders/${c.orderId}`, sup)).body as AdminOrderDetail;
    expect(d.userEmail).toBe(`${u}@test.invalid`);
    expect(d.items).toHaveLength(1);
    expect(d.items[0]?.grantedAt).not.toBeNull();
    expect(d.events.map((e) => e.note)).toContain("granted");
    expect((await cms("GET", `orders/${randomUUID()}`, sup)).status).toBe(404);
  });

  it("partial refund: support keeps access; only finance may revoke; refunded orders are never revived", async () => {
    const ctx = makeDeps();
    const cms = adminFor(ctx);
    const sup = await staff("support");
    const fin = await staff("finance");
    const u = await newUser();
    const flagged = async () => {
      const c = await startCheckout(ctx, u, SEED.story(5));
      const pi = await paidAtStripe(ctx, u, c.orderId, c.sessionId);
      await backdate(c.orderId, 15);
      await reconcileBilling(ctx.deps, "sandbox", 200);
      expect(await stateOf(c.orderId)).toBe("paid");
      await stripeWebhook(ctx.deps)(post("/x", { id: `evt_${randomUUID()}`, type: "charge.refunded", livemode: false, created: 2, data: { object: { payment_intent: pi, refunded: false, amount: 1650, amount_refunded: 330 } } }, { "stripe-signature": "valid" }));
      await drainBillingInbox(ctx.deps);
      expect(await stateOf(c.orderId)).toBe("partially_refunded");
      return c;
    };

    const a = await flagged();
    const page = (await cms("GET", "orders?review=1", sup)).body as AdminOrderPage;
    expect(page.items.map((o) => o.id)).toContain(a.orderId);
    expect((await cms("POST", `orders/${a.orderId}/review`, sup, { decision: "keep", note: "x" })).status).toBe(400); // note required
    expect((await cms("POST", `orders/${a.orderId}/review`, sup, { decision: "revoke", note: "全額分の返金に相当" })).status).toBe(403);
    expect((await cms("POST", `orders/${a.orderId}/review`, sup, { decision: "keep", note: "一部返金（330円）は送料相当、提供継続" })).body).toEqual({ outcome: "kept" });
    expect(await activeTracks(u)).toEqual(storyTracks(5));
    expect((await db.query("select needs_review from orders where id = $1", [a.orderId])).rows[0].needs_review).toBe(false);
    expect((await cms("POST", `orders/${a.orderId}/review`, sup, { decision: "keep", note: "二度目の確認" })).status).toBe(409); // not flagged any more

    // A second, separate set order of the same user (re-purchase) gets revoked by finance.
    await db.query("update purchase_grants set revoked_at = now(), revoked_reason = 'test reset' where order_id = $1", [a.orderId]);
    await db.query("update orders set state = 'refunded', refunded_at = now() where id = $1", [a.orderId]);
    const b = await flagged();
    const r = await cms("POST", `orders/${b.orderId}/review`, fin, { decision: "revoke", note: "返金額が作品の大半、提供停止" });
    expect(r.body).toEqual({ outcome: "revoked" });
    expect(await stateOf(b.orderId)).toBe("revoked");
    expect(await activeTracks(u)).toEqual([]);
    const audit = await db.query("select detail from audit_logs where actor = $1 and action = 'order.review'", [fin]);
    expect(audit.rows[0].detail).toMatchObject({ decision: "revoke", state_before: "partially_refunded", outcome: "revoked" });

    // Re-check of a revoked order: Stripe still says "paid", but nothing is revived.
    expect((await cms("POST", `orders/${b.orderId}/recheck`, sup)).status).toBe(202);
    await reconcileBilling(ctx.deps, "sandbox", 200);
    expect(await stateOf(b.orderId)).toBe("revoked");
    expect(await activeTracks(u)).toEqual([]);
    const after = (await cms("GET", `orders/${b.orderId}`, sup)).body as AdminOrderDetail;
    expect(after.recheckPending).toBe(false);
    expect(after.recheckNote).toBe("ignored_terminal");
  });

  it("re-check of a store order re-syncs the buyer from RevenueCat and records the result", async () => {
    const ctx = makeDeps();
    const cms = adminFor(ctx);
    const sup = await staff("support");
    const u = await newUser();
    const tx = `tx_${randomUUID()}`;
    ctx.revenueCat.add(u, { transactionId: tx, productId: SEED.sku("short-2-2"), provider: "apple", environment: "sandbox" });
    await billingSync(ctx.deps)(post("/v1/billing/sync", { provider: "revenuecat" }, { authorization: `Bearer ${await tokenFor(u)}` }));
    const o = await db.query<{ id: string }>("select id from orders where external_tx_id = $1", [tx]);
    const orderId = o.rows[0]?.id ?? "";
    // Support only asks; the cron job (which holds the RevenueCat key) does the lookup.
    expect((await cms("POST", `orders/${orderId}/recheck`, sup)).status).toBe(202);
    const sum = await reconcileBilling(ctx.deps, "sandbox", 200);
    expect(sum.rechecked).toBeGreaterThanOrEqual(1);
    const d = (await cms("GET", `orders/${orderId}`, sup)).body as AdminOrderDetail;
    expect(d.recheckNote).toBe("store purchases re-synced");
    expect(d.recheckedAt).not.toBeNull();
    expect(await activeTracks(u)).toEqual([SEED.track(2, 2)]);
    expect((await cms("POST", `orders/${randomUUID()}/recheck`, sup)).status).toBe(404);
  });

  it("dead webhook events are listed and can be requeued (audited); done events cannot", async () => {
    const ctx = makeDeps();
    const cms = adminFor(ctx);
    const sup = await staff("support");
    const id = `evt_dead_${randomUUID()}`;
    await db.query(
      `insert into billing_events(provider, environment, event_id, event_type, payload, status, attempts, last_error)
       values ('stripe','sandbox',$1,'checkout.session.completed',$2,'dead',8,'no such session')`,
      [id, JSON.stringify({ id, type: "payment_intent.created", livemode: false, created: 1, data: { object: {} } })],
    );
    const att = (await cms("GET", "billing/attention", sup)).body as AdminBillingAttention;
    expect(att.deadEvents).toBeGreaterThanOrEqual(1);
    const list = (await cms("GET", "billing-events?status=dead", sup)).body as { items: AdminBillingEvent[] };
    expect(list.items.map((e) => e.eventId)).toContain(id);
    expect((await cms("POST", "billing-events/requeue", sup, { provider: "stripe", eventId: id })).status).toBe(200);
    const row = await db.query("select status, attempts from billing_events where event_id = $1", [id]);
    expect(row.rows[0]).toEqual({ status: "retry", attempts: 0 });
    await drainBillingInbox(ctx.deps, 200);
    expect((await db.query("select status from billing_events where event_id = $1", [id])).rows[0].status).toBe("done");
    expect((await cms("POST", "billing-events/requeue", sup, { provider: "stripe", eventId: id })).status).toBe(409);
    expect((await cms("POST", "billing-events/requeue", sup, { provider: "stripe", eventId: "evt_missing" })).status).toBe(404);
    const audit = await db.query("select count(*)::int n from audit_logs where actor = $1 and action = 'billing_event.requeue'", [sup]);
    expect(audit.rows[0].n).toBe(1);
  });
});
