import { randomUUID } from "node:crypto";
import { signGiftToken, verifyGiftToken } from "@mimii/domain";
import { describe, expect, it } from "vitest";
import {
  checkout, claimGift, createGift, drainBillingInbox, getEmailSettings, getLibrary, getSentGift, giftAction, listSentGifts, loadOrder, openGift,
  putEmailSettings, putNotificationSettings, reconcileBilling, registerPushDevice, returnGift, runEmailNotices, runNotifications, searchOrders, stripeWebhook,
  type EmailMessage, type EmailSender, type EmailSendResult, type PushMessage, type PushSender,
} from "../src/index";
import { activeTracks, db, makeDeps, newUser, post, SEED, tokenFor } from "./helpers";

// Gifts of digital products (ADR-0032). Synthetic data only.

const STRIPE = { "stripe-signature": "valid" };
const SECRET = new Uint8Array(32).fill(3);
const storyTracks = (c: number) => [1, 2, 3, 4, 5].map((n) => SEED.track(c, n)).sort();
const on = () => makeDeps({ giftsEnabled: true, giftLinkSecret: SECRET });
const auth = async (u: string) => ({ authorization: `Bearer ${await tokenFor(u)}` });
const get = async (path: string, u: string) => new Request(`https://api.test${path}`, { headers: await auth(u) });

async function buyGift(ctx: ReturnType<typeof makeDeps>, buyer: string, productId = SEED.story(4), extra: Record<string, unknown> = {}) {
  const res = await createGift(ctx.deps)(post("/v1/gifts", {
    productId, idempotencyKey: `gift-${randomUUID()}`, senderName: "テスト送り主", message: "いつもありがとう", card: "thanks", ...extra,
  }, await auth(buyer)));
  const body = await res.json();
  return { status: res.status, body, orderId: body.orderId as string };
}

/** Stripe reports the gift checkout paid (webhook → inbox → verified session). */
async function pay(ctx: ReturnType<typeof makeDeps>, buyer: string, orderId: string, opts: { drain?: boolean } = {}) {
  const sessionId = [...ctx.stripe.sessions.values()].find((s) => s.orderId === orderId)!.id;
  const amount = Number((await db.query("select amount_minor from orders where id = $1", [orderId])).rows[0].amount_minor);
  const pi = `pi_${randomUUID()}`;
  ctx.stripe.sessions.set(sessionId, { ...ctx.stripe.sessions.get(sessionId)!, paymentStatus: "paid", status: "complete", userId: buyer, amountTotal: amount, paymentIntentId: pi });
  const ev = { id: `evt_${randomUUID()}`, type: "checkout.session.completed", livemode: false, created: 1, data: { object: { id: sessionId, payment_status: "paid", metadata: { order_id: orderId } } } };
  expect((await stripeWebhook(ctx.deps)(post("/x", ev, STRIPE))).status).toBe(200);
  if (opts.drain !== false) await drainBillingInbox(ctx.deps);
  return { pi, sessionId, ev };
}

async function linkOf(ctx: ReturnType<typeof makeDeps>, buyer: string, orderId: string): Promise<{ token: string; body: Record<string, unknown> }> {
  const res = await getSentGift(ctx.deps)(await get(`/v1/gifts/sent/${orderId}`, buyer), orderId);
  const body = await res.json();
  return { token: body.link ? new URL(body.link).hash.slice(1) : "", body };
}

const claim = async (ctx: ReturnType<typeof makeDeps>, u: string, token: string) => (await claimGift(ctx.deps)(post("/v1/gifts/claim", { token }, await auth(u)))).json();
const open = async (ctx: ReturnType<typeof makeDeps>, token: string, u?: string) =>
  (await openGift(ctx.deps)(post("/v1/gifts/open", { token }, u ? await auth(u) : {}))).json();
const stateOf = async (orderId: string) => (await db.query<{ s: string }>("select public.gift_state($1) as s", [orderId])).rows[0]!.s;

async function refund(ctx: ReturnType<typeof makeDeps>, pi: string, full = true) {
  const ev = { id: `evt_${randomUUID()}`, type: "charge.refunded", livemode: false, created: 3,
    data: { object: { id: `ch_${randomUUID()}`, payment_intent: pi, refunded: full, amount: 1000, amount_refunded: full ? 1000 : 100 } } };
  await stripeWebhook(ctx.deps)(post("/x", ev, STRIPE));
  await drainBillingInbox(ctx.deps);
}

describe("gifts: off by default", () => {
  it("every gift route answers 404 feature_disabled while FEATURE_GIFTS is off", async () => {
    const { deps } = makeDeps();
    const u = await newUser();
    const res = await createGift(deps)(post("/v1/gifts", { productId: SEED.story(4), idempotencyKey: "gift-12345678", senderName: "a", card: "simple" }, await auth(u)));
    expect(res.status).toBe(404);
    expect((await res.json()).error.reason).toBe("feature_disabled");
    expect((await openGift(deps)(post("/v1/gifts/open", { token: "x".repeat(48) }))).status).toBe(404);
    expect((await listSentGifts(deps)(await get("/v1/gifts/sent", u))).status).toBe(404);
  });
});

describe("gifts: buy, send, receive", () => {
  it("paying gives the buyer nothing; the link's recipient gets the product; nobody else can take it", async () => {
    const ctx = on();
    const buyer = await newUser();
    const bought = await buyGift(ctx, buyer);
    expect(bought.status).toBe(200);
    expect(ctx.stripe.created.at(-1)).toMatchObject({ orderId: bought.orderId, cardOnly: true });
    const before = await linkOf(ctx, buyer, bought.orderId);
    expect(before.body).toMatchObject({ state: "unpaid", link: null });

    await pay(ctx, buyer, bought.orderId);
    expect(await activeTracks(buyer)).toEqual([]);
    const { token, body } = await linkOf(ctx, buyer, bought.orderId);
    expect(body).toMatchObject({ state: "ready", senderName: "テスト送り主", card: "thanks", amount: expect.any(Number) });
    expect(body.link).toMatch(/^https:\/\/web\.test\/gift\?openExternalBrowser=1#[A-Za-z0-9_-]{48}$/);
    // Grants exist (created by apply_verified_purchase) but have no holder yet.
    const g = await db.query("select user_id from purchase_grants where order_id = $1", [bought.orderId]);
    expect(g.rows.length).toBe(5);
    expect(g.rows.every((r) => r.user_id === null)).toBe(true);

    // Anyone with the link sees the card; the buyer sees it as their own gift.
    expect(await open(ctx, token)).toMatchObject({ state: "ready", senderName: "テスト送り主", message: "いつもありがとう", alreadyOwned: null });
    expect((await open(ctx, token, buyer)).state).toBe("own_gift");
    expect((await claim(ctx, buyer, token)).outcome).toBe("own_gift");

    const friend = await newUser();
    const other = await newUser();
    expect(await open(ctx, token, friend)).toMatchObject({ state: "ready", alreadyOwned: false });
    const c = await claim(ctx, friend, token);
    expect(c).toMatchObject({ outcome: "claimed", product: { id: SEED.story(4) } });
    expect(await activeTracks(friend)).toEqual(storyTracks(4));
    expect(await activeTracks(buyer)).toEqual([]);
    // In the recipient's library on every device (the same API the app reads).
    const lib = await (await getLibrary(ctx.deps)(await get("/v1/library", friend))).json();
    expect(JSON.stringify(lib)).toContain(SEED.track(4, 1));

    expect((await claim(ctx, friend, token)).outcome).toBe("claimed"); // a second tap
    expect((await claim(ctx, other, token)).outcome).toBe("already_claimed");
    expect(await open(ctx, token, other)).toMatchObject({ state: "already_claimed", senderName: null, message: null, product: null });
    expect((await open(ctx, token, friend)).state).toBe("claimed_by_you");
    expect(await activeTracks(other)).toEqual([]);

    const list = await (await listSentGifts(ctx.deps)(await get("/v1/gifts/sent", buyer))).json();
    expect(list.items[0]).toMatchObject({ orderId: bought.orderId, state: "claimed", link: null });
    expect((await linkOf(ctx, buyer, bought.orderId)).body.link).toBeNull();
    // Another user cannot read or act on the buyer's gift.
    expect((await getSentGift(ctx.deps)(await get(`/v1/gifts/sent/${bought.orderId}`, friend), bought.orderId)).status).toBe(404);
  });

  it("two people claiming at the same moment: exactly one gets it", async () => {
    const ctx = on();
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer);
    await pay(ctx, buyer, orderId);
    const { token } = await linkOf(ctx, buyer, orderId);
    const users = await Promise.all([1, 2, 3, 4].map(() => newUser()));
    const out = await Promise.all(users.map((u) => claim(ctx, u, token)));
    expect(out.filter((o) => o.outcome === "claimed")).toHaveLength(1);
    expect(out.filter((o) => o.outcome === "already_claimed")).toHaveLength(3);
    const holders = await db.query("select distinct user_id from purchase_grants where order_id = $1", [orderId]);
    expect(holders.rows).toHaveLength(1);
  });

  it("a forged, altered or other-order token finds nothing; tokens are signed with the server secret only", async () => {
    const ctx = on();
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer);
    await pay(ctx, buyer, orderId);
    const forged = await signGiftToken(new Uint8Array(32).fill(4), orderId, 1);
    const u = await newUser();
    expect((await open(ctx, forged, u)).state).toBe("not_found");
    expect((await claim(ctx, u, forged)).outcome).toBe("not_found");
    expect((await claimGift(ctx.deps)(post("/v1/gifts/claim", { token: "../../etc" }, await auth(u)))).status).toBe(400);
    // A genuine token for an order that is not a gift.
    const notGift = await signGiftToken(SECRET, randomUUID(), 1);
    expect((await claim(ctx, u, notGift)).outcome).toBe("not_found");
    expect(await activeTracks(u)).toEqual([]);
    // Claiming needs a sign-in.
    const { token } = await linkOf(ctx, buyer, orderId);
    expect((await claimGift(ctx.deps)(post("/v1/gifts/claim", { token }))).status).toBe(401);
  });

  it("a new link makes the old one unusable", async () => {
    const ctx = on();
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer);
    await pay(ctx, buyer, orderId);
    const first = (await linkOf(ctx, buyer, orderId)).token;
    const res = await giftAction(ctx.deps, "reissue")(post(`/v1/gifts/sent/${orderId}/reissue`, {}, await auth(buyer)), orderId);
    const second = new URL((await res.json()).link).hash.slice(1);
    expect(second).not.toBe(first);
    expect(await verifyGiftToken(SECRET, second)).toEqual({ orderId, version: 2 });
    const u = await newUser();
    expect((await open(ctx, first, u)).state).toBe("link_replaced");
    expect((await claim(ctx, u, first)).outcome).toBe("link_replaced");
    expect((await claim(ctx, u, second)).outcome).toBe("claimed");
    // Received: no new link any more.
    const late = await giftAction(ctx.deps, "reissue")(post(`/v1/gifts/sent/${orderId}/reissue`, {}, await auth(buyer)), orderId);
    expect(late.status).toBe(409);
    expect((await late.json()).error.reason).toBe("gift_state");
  });

  it("a recipient who already has it sends it back; the buyer keeps it or cancels it", async () => {
    const ctx = on();
    const buyer = await newUser();
    const owner = await newUser();
    // The recipient bought the product themselves earlier.
    const own = await checkout(ctx.deps)(post("/v1/checkout", { productId: SEED.story(5), idempotencyKey: `idem-${randomUUID()}` }, await auth(owner)));
    await pay(ctx, owner, (await own.json()).orderId);
    expect(await activeTracks(owner)).toEqual(storyTracks(5));

    const { orderId } = await buyGift(ctx, buyer, SEED.story(5));
    await pay(ctx, buyer, orderId);
    const { token } = await linkOf(ctx, buyer, orderId);
    expect(await open(ctx, token, owner)).toMatchObject({ state: "ready", alreadyOwned: true });
    expect((await claim(ctx, owner, token)).outcome).toBe("already_owned");
    const stranger = await newUser();
    expect((await (await returnGift(ctx.deps)(post("/v1/gifts/return", { token }, await auth(stranger)))).json()).outcome).toBe("not_owned");
    expect((await (await returnGift(ctx.deps)(post("/v1/gifts/return", { token }, await auth(owner)))).json()).outcome).toBe("returned");
    expect(await stateOf(orderId)).toBe("returned");
    expect((await claim(ctx, stranger, token)).outcome).toBe("unavailable");

    const kept = await giftAction(ctx.deps, "keep")(post(`/v1/gifts/sent/${orderId}/keep`, {}, await auth(buyer)), orderId);
    expect((await kept.json()).state).toBe("kept");
    expect(await activeTracks(buyer)).toEqual(storyTracks(5));
    const cancel = await giftAction(ctx.deps, "cancel")(post(`/v1/gifts/sent/${orderId}/cancel`, {}, await auth(buyer)), orderId);
    expect(cancel.status).toBe(409);
  });

  it("canceling before it is received stops the link and asks support to refund; the refund ends it", async () => {
    const ctx = on();
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer);
    const { pi } = await pay(ctx, buyer, orderId);
    const { token } = await linkOf(ctx, buyer, orderId);
    const res = await giftAction(ctx.deps, "cancel")(post(`/v1/gifts/sent/${orderId}/cancel`, {}, await auth(buyer)), orderId);
    expect((await res.json()).state).toBe("canceling");
    const o = (await db.query("select needs_review, review_note, state from orders where id = $1", [orderId])).rows[0];
    expect(o).toMatchObject({ needs_review: true, state: "paid" });
    expect(o.review_note).toContain(pi);
    const u = await newUser();
    expect((await claim(ctx, u, token)).outcome).toBe("unavailable");
    await refund(ctx, pi);
    expect(await stateOf(orderId)).toBe("refunded");
    expect((await db.query("select count(*)::int as n from purchase_grants where order_id = $1 and revoked_at is null", [orderId])).rows[0].n).toBe(0);
  });

  it("a canceled gift's review cannot be closed until the refund arrives; canceling again re-flags it; support sees it", async () => {
    const ctx = on();
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer);
    const { pi } = await pay(ctx, buyer, orderId);
    await db.query("update orders set review_note = 'earlier note' where id = $1", [orderId]);
    const cancel = async () => giftAction(ctx.deps, "cancel")(post(`/v1/gifts/sent/${orderId}/cancel`, {}, await auth(buyer)), orderId);
    await (await cancel()).json();
    expect((await db.query("select review_note from orders where id = $1", [orderId])).rows[0].review_note).toMatch(/^earlier note \/ gift canceled/);
    const staff = await newUser();
    await db.query("insert into staff_roles(user_id, role) values ($1,'finance')", [staff]);
    for (const decision of ["keep", "revoke"]) {
      await expect(db.query("select admin_resolve_order_review($1,$2,$3,'checked by support')", [staff, orderId, decision])).rejects.toThrow(/gift_refund_due/);
    }
    const d = await loadOrder(db, "sandbox", orderId);
    expect(d?.refundGuide.giftRefundDue).toBe(true);
    const att = async () => (await reconcileBilling(ctx.deps, "sandbox")).attention.giftRefundsDue;
    expect(await att()).toBeGreaterThanOrEqual(1);
    // Someone cleared the flag by hand: canceling again puts it back while the payment is not refunded.
    await db.query("update orders set needs_review = false where id = $1", [orderId]);
    expect((await (await cancel()).json()).state).toBe("canceling");
    expect((await db.query("select needs_review from orders where id = $1", [orderId])).rows[0].needs_review).toBe(true);
    // The refund ends it; then the review can be closed.
    await refund(ctx, pi);
    expect((await loadOrder(db, "sandbox", orderId))?.refundGuide.giftRefundDue).toBe(false);
    expect((await db.query("select admin_resolve_order_review($1,$2,'keep','refunded in Stripe') as r", [staff, orderId])).rows[0].r).toBe("kept");
  });

  it("support can ask for a provider re-check of a gift order nobody has received yet", async () => {
    const ctx = on();
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer);
    const staff = await newUser();
    await db.query("insert into staff_roles(user_id, role) values ($1,'support')", [staff]);
    await db.query("select admin_request_order_recheck($1,$2)", [staff, orderId]);
    expect((await db.query("select recheck_requested_at from orders where id = $1", [orderId])).rows[0].recheck_requested_at).not.toBeNull();
  });

  it("a refund after it was received takes it from the recipient; replayed payment events never bring it back", async () => {
    const ctx = on();
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer);
    const paid = await pay(ctx, buyer, orderId);
    const friend = await newUser();
    expect((await claim(ctx, friend, (await linkOf(ctx, buyer, orderId)).token)).outcome).toBe("claimed");
    await refund(ctx, paid.pi);
    expect(await activeTracks(friend)).toEqual([]);
    expect(await stateOf(orderId)).toBe("refunded");
    // The paid event again (duplicate delivery after the refund).
    await stripeWebhook(ctx.deps)(post("/x", { ...paid.ev, id: `evt_${randomUUID()}` }, STRIPE));
    await drainBillingInbox(ctx.deps);
    expect(await activeTracks(friend)).toEqual([]);
    expect(await stateOf(orderId)).toBe("refunded");
  });

  it("a refund that arrives before the payment event is retried, and the gift is never receivable", async () => {
    const ctx = on();
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer);
    const sessionId = [...ctx.stripe.sessions.values()].find((s) => s.orderId === orderId)!.id;
    const pi = `pi_${randomUUID()}`;
    await refund(ctx, pi); // nothing recorded yet: retried later
    const amount = Number((await db.query("select amount_minor from orders where id = $1", [orderId])).rows[0].amount_minor);
    ctx.stripe.sessions.set(sessionId, { ...ctx.stripe.sessions.get(sessionId)!, paymentStatus: "paid", status: "complete", userId: buyer, amountTotal: amount, paymentIntentId: pi });
    const ev = { id: `evt_${randomUUID()}`, type: "checkout.session.completed", livemode: false, created: 1, data: { object: { id: sessionId, payment_status: "paid", metadata: { order_id: orderId } } } };
    await stripeWebhook(ctx.deps)(post("/x", ev, STRIPE));
    await drainBillingInbox(ctx.deps);
    await db.query("update billing_events set next_attempt_at = now() where status = 'retry'");
    await drainBillingInbox(ctx.deps);
    expect(await stateOf(orderId)).toBe("refunded");
    const token = await signGiftToken(SECRET, orderId, 1);
    expect((await claim(ctx, await newUser(), token)).outcome).toBe("unavailable");
  });

  it("the webhook and the buyer's page confirming the same payment, twice each, grant once", async () => {
    const ctx = on();
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer);
    const p = await pay(ctx, buyer, orderId, { drain: false });
    await stripeWebhook(ctx.deps)(post("/x", p.ev, STRIPE)); // duplicate delivery
    await Promise.all([linkOf(ctx, buyer, orderId), linkOf(ctx, buyer, orderId), drainBillingInbox(ctx.deps)]);
    expect(await stateOf(orderId)).toBe("ready");
    expect((await db.query("select count(*)::int as n from purchase_grants where order_id = $1", [orderId])).rows[0].n).toBe(5);
    // A session paid by someone else for this order (a forged session id) is rejected.
    const s = ctx.stripe.sessions.get(p.sessionId)!;
    const forged = `cs_test_${randomUUID()}`;
    ctx.stripe.sessions.set(forged, { ...s, id: forged, userId: await newUser(), paymentIntentId: `pi_${randomUUID()}` });
    const ev = { id: `evt_${randomUUID()}`, type: "checkout.session.completed", livemode: false, created: 1, data: { object: { id: forged, payment_status: "paid", metadata: { order_id: orderId } } } };
    await stripeWebhook(ctx.deps)(post("/x", ev, STRIPE));
    await drainBillingInbox(ctx.deps);
    expect((await db.query("select last_error from billing_events where event_id = $1", [ev.id])).rows[0].last_error).toBe("rejected: user mismatch");
  });

  it("an expired gift cannot be received; the buyer may keep it", async () => {
    const ctx = on();
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer);
    await pay(ctx, buyer, orderId);
    const exp = (await db.query("select expires_at - paid_at as d from gifts g join orders o on o.id = g.order_id where g.order_id = $1", [orderId])).rows[0].d;
    expect(exp.days).toBe(180);
    const { token } = await linkOf(ctx, buyer, orderId);
    await db.query("update gifts set expires_at = now() - interval '1 minute' where order_id = $1", [orderId]);
    const u = await newUser();
    expect((await open(ctx, token, u)).state).toBe("expired");
    expect((await claim(ctx, u, token)).outcome).toBe("expired");
    const kept = await giftAction(ctx.deps, "keep")(post(`/v1/gifts/sent/${orderId}/keep`, {}, await auth(buyer)), orderId);
    expect((await kept.json()).state).toBe("kept");
    expect(await activeTracks(buyer)).toEqual(storyTracks(4));
  });

  it("limits: three open checkouts at a time; the database refuses a gift without a name", async () => {
    const ctx = on();
    const buyer = await newUser();
    for (let i = 0; i < 3; i++) expect((await buyGift(ctx, buyer)).status).toBe(200);
    const fourth = await buyGift(ctx, buyer);
    expect(fourth.status).toBe(409);
    expect(fourth.body.error.reason).toBe("too_many_open_orders");
    await expect(db.query("select * from create_gift_order($1,$2,'gift-abcdefgh','sandbox','','x','thanks')", [buyer, SEED.story(4)])).rejects.toThrow(/sender name/);
    // The same key twice (double click) is one order.
    const u = await newUser();
    const key = `gift-${randomUUID()}`;
    const a = await buyGift(ctx, u, SEED.story(4), { idempotencyKey: key });
    const b = await buyGift(ctx, u, SEED.story(4), { idempotencyKey: key });
    expect(a.orderId).toBe(b.orderId);
    // Once that order is finished (here: failed), the key is never handed a new checkout.
    await db.query("update orders set state = 'failed' where id = $1", [a.orderId]);
    const c = await buyGift(ctx, u, SEED.story(4), { idempotencyKey: key });
    expect(c.status).toBe(409);
  });

  it("the buyer's account deletion removes their name and message; the gift stays receivable", async () => {
    const ctx = on();
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer);
    await pay(ctx, buyer, orderId);
    const { token } = await linkOf(ctx, buyer, orderId);
    await db.query("delete from auth.users where id = $1", [buyer]);
    const row = (await db.query("select buyer_id, sender_name, message from gifts where order_id = $1", [orderId])).rows[0];
    expect(row).toEqual({ buyer_id: null, sender_name: "", message: null });
    const u = await newUser();
    expect(await open(ctx, token, u)).toMatchObject({ state: "ready", senderName: null, message: null });
    expect((await claim(ctx, u, token)).outcome).toBe("claimed");
  });

  it("a photobook gift: the recipient gets the photobook (the paid order is the right to view)", async () => {
    const buyer = await newUser();
    const friend = await newUser();
    const cast = (await db.query("select cast_id from products where id = $1", [SEED.story(4)])).rows[0].cast_id;
    const product = randomUUID();
    await db.query("insert into products(id, slug, title, cast_id, kind, price_jpy, status) values ($1,$2,'贈り物テスト写真集',$3,'photobook',1980,'draft')",
      [product, `gift-pb-${product.slice(0, 8)}`, cast]);
    const order = randomUUID();
    await db.query("insert into orders(id, user_id, product_id, provider, external_tx_id, state, amount_minor, environment, paid_at) values ($1,null,$2,'stripe',$3,'paid',1980,'sandbox',now())",
      [order, product, `pi_${randomUUID()}`]);
    await db.query("insert into gifts(order_id, buyer_id, idempotency_key, sender_name, card, expires_at) values ($1,$2,'gift-pb-12345','送り主','simple', now() + interval '1 day')", [order, buyer]);
    const pb = async (u: string) => (await db.query("select public.has_photobook_access($1,$2,'sandbox') as a", [u, product])).rows[0].a;
    expect(await pb(buyer)).toBe(false);
    expect((await db.query("select public.claim_gift($1,1,$2,'sandbox') as o", [order, friend])).rows[0].o).toBe("claimed");
    expect(await pb(friend)).toBe(true);
    expect(await pb(buyer)).toBe(false);
    // The buyer-copy (watermark) job is queued for the recipient's order (ADR-0021).
    expect((await db.query("select count(*)::int as n from photobook_marks where order_id = $1", [order])).rows[0].n).toBe(1);
    await db.query("delete from media_jobs where order_id = $1", [order]);
  });

  it("support finds a gift by the buyer's e-mail; the detail names the buyer and says no refund once received", async () => {
    const ctx = on();
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer);
    await pay(ctx, buyer, orderId);
    const found = await searchOrders(db, "sandbox", { q: `${buyer}@test.invalid` });
    expect(found.items.map((o) => o.id)).toContain(orderId);
    const byId = await searchOrders(db, "sandbox", { q: buyer });
    expect(byId.items.map((o) => o.id)).toContain(orderId);
    let d = await loadOrder(db, "sandbox", orderId);
    expect(d?.gift).toMatchObject({ buyerEmail: `${buyer}@test.invalid`, state: "ready", claimedAt: null });
    expect(d?.userId).toBeNull();
    expect(d?.refundGuide.reasons).not.toContain("gift_received");
    const friend = await newUser();
    await claim(ctx, friend, (await linkOf(ctx, buyer, orderId)).token);
    d = await loadOrder(db, "sandbox", orderId);
    expect(d?.gift?.state).toBe("claimed");
    expect(d?.userId).toBe(friend);
    expect(d?.refundGuide.reasons).toContain("gift_received");
    expect(d?.refundGuide.accidental).toBe("not_eligible");
  });
});

describe("gifts: notices to the buyer (ADR-0032 §8)", () => {
  class Sender implements PushSender {
    readonly name = "log" as const;
    sent: PushMessage[] = [];
    async send(messages: PushMessage[]) {
      this.sent.push(...messages);
      return messages.map(() => ({ status: "ok" as const, id: `t-${randomUUID()}` }));
    }
    async receipts() {
      return {};
    }
  }
  const pad = (n: number) => String(((n % 24) + 24) % 24).padStart(2, "0");
  const awake = () => {
    const h = new Date().getUTCHours();
    return { quietStart: `${pad(h + 3)}:00`, quietEnd: `${pad(h + 6)}:00`, timeZone: "UTC" };
  };
  const nctx = () => makeDeps({ giftsEnabled: true, giftLinkSecret: SECRET, notificationsEnabled: true });
  async function settings(ctx: ReturnType<typeof makeDeps>, u: string, body: Record<string, unknown>) {
    const r = await putNotificationSettings(ctx.deps)(new Request("https://api.test/v1/notifications/settings", {
      method: "PUT", headers: { ...(await auth(u)), "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, showDetails: false, ...awake(), ...body }),
    }));
    expect(r.status).toBe(200);
    return r.json();
  }
  async function device(ctx: ReturnType<typeof makeDeps>, u: string) {
    const t = `ExponentPushToken[${randomUUID().replace(/-/g, "").slice(0, 22)}]`;
    const r = await registerPushDevice(ctx.deps)(new Request("https://api.test/v1/push/devices", {
      method: "PUT", headers: { ...(await auth(u)), "content-type": "application/json" }, body: JSON.stringify({ token: t, platform: "ios" }),
    }));
    expect(r.status).toBe(200);
    return t;
  }
  /** A buyer with notifications on and a device, and a paid gift waiting to be received. */
  async function giftReady(ctx: ReturnType<typeof makeDeps>, opts: { notify?: Record<string, unknown> | null; device?: boolean; productId?: string } = {}) {
    const buyer = await newUser();
    if (opts.notify !== null) await settings(ctx, buyer, opts.notify ?? {});
    const token = opts.device === false ? null : await device(ctx, buyer);
    const { orderId } = await buyGift(ctx, buyer, opts.productId);
    await pay(ctx, buyer, orderId);
    return { buyer, token, orderId, link: (await linkOf(ctx, buyer, orderId)).token };
  }
  const notices = async (orderId: string) =>
    (await db.query<{ kind: string; state: string; reason: string | null }>(
      "select kind, state, reason from gift_notifications where order_id = $1 order by created_at", [orderId])).rows;
  // The DB stamps a queued notice with now() in microseconds, the worker's clock is a JS Date in milliseconds:
  // a run started right after the event can see the notice as due a fraction of a millisecond later and skip it.
  // The real worker picks it up five minutes later; tests run one second ahead so the result does not depend on timing.
  const run = (sender: PushSender, over: { giftsEnabled?: boolean; notificationsEnabled?: boolean } = {}) =>
    runNotifications({ db, notificationsEnabled: over.notificationsEnabled ?? true, giftsEnabled: over.giftsEnabled ?? true, pushSender: sender }, { now: new Date(Date.now() + 1_000) });

  it("tells the buyer once when the gift is received, naming neither the recipient nor (by default) the work", async () => {
    const ctx = nctx();
    const g = await giftReady(ctx);
    expect(await notices(g.orderId)).toEqual([]);
    const friend = await newUser();
    expect((await claim(ctx, friend, g.link)).outcome).toBe("claimed");
    expect(await notices(g.orderId)).toMatchObject([{ kind: "claimed", state: "queued" }]);
    const sender = new Sender();
    const r = await run(sender);
    const mine = sender.sent.filter((m) => m.to === g.token);
    expect(mine).toEqual([{ to: g.token, title: "プレゼントのお知らせ", body: "贈ったプレゼントが受け取られました", data: {}, channelId: "gift-updates" }]);
    expect(r.giftUsers).toBeGreaterThanOrEqual(1);
    expect(await notices(g.orderId)).toMatchObject([{ state: "sent" }]);
    // A second tap on the link and a second run send nothing more.
    expect((await claim(ctx, friend, g.link)).outcome).toBe("claimed");
    const again = new Sender();
    await run(again);
    expect(again.sent.filter((m) => m.to === g.token)).toEqual([]);
    expect(await notices(g.orderId)).toHaveLength(1);
  });

  it("names the work with details on; a gift sent back is announced as such; the recipient's own notices are untouched", async () => {
    const ctx = nctx();
    const g = await giftReady(ctx, { notify: { showDetails: true }, productId: SEED.story(5) });
    const owner = await newUser();
    const own = await checkout(ctx.deps)(post("/v1/checkout", { productId: SEED.story(5), idempotencyKey: `idem-${randomUUID()}` }, await auth(owner)));
    await pay(ctx, owner, (await own.json()).orderId);
    expect((await (await returnGift(ctx.deps)(post("/v1/gifts/return", { token: g.link }, await auth(owner)))).json()).outcome).toBe("returned");
    expect(await notices(g.orderId)).toMatchObject([{ kind: "returned", state: "queued" }]);
    const sender = new Sender();
    await run(sender);
    const mine = sender.sent.filter((m) => m.to === g.token);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.body).toMatch(/^「.+」のプレゼントが戻ってきました（相手がすでに持っていました）$/);
    expect((await db.query("select count(*)::int as n from gift_notifications where user_id = $1", [owner])).rows[0].n).toBe(0);
  });

  it("needs notifications on, gift updates on and a device; turning off later cancels; a refund before sending cancels", async () => {
    const ctx = nctx();
    const off = await giftReady(ctx, { notify: null });
    const noGift = await giftReady(ctx, { notify: { giftUpdates: false } });
    const noDevice = await giftReady(ctx, { device: false });
    for (const g of [off, noGift, noDevice]) {
      expect((await claim(ctx, await newUser(), g.link)).outcome).toBe("claimed");
      expect(await notices(g.orderId)).toEqual([]);
    }
    // Saved settings without giftUpdates (an older app) keep the saved value.
    expect((await settings(ctx, noGift.buyer, {})).giftUpdates).toBe(false);

    const later = await giftReady(ctx);
    await claim(ctx, await newUser(), later.link);
    await settings(ctx, later.buyer, { giftUpdates: false });
    expect(await notices(later.orderId)).toMatchObject([{ state: "cancelled", reason: "disabled" }]);

    const refunded = await giftReady(ctx);
    await claim(ctx, await newUser(), refunded.link);
    const pi = (await db.query("select external_tx_id from orders where id = $1", [refunded.orderId])).rows[0].external_tx_id;
    await refund(ctx, pi);
    const sender = new Sender();
    await run(sender);
    expect(await notices(refunded.orderId)).toMatchObject([{ state: "cancelled", reason: "not_wanted" }]);
    expect(sender.sent.filter((m) => m.to === refunded.token)).toEqual([]);
  });

  it("is not sent while gifts or notifications are off; account deletion removes the notices", async () => {
    const ctx = nctx();
    const a = await giftReady(ctx);
    await claim(ctx, await newUser(), a.link);
    await run(new Sender(), { giftsEnabled: false });
    expect(await notices(a.orderId)).toMatchObject([{ state: "cancelled", reason: "feature_disabled" }]);
    const b = await giftReady(ctx);
    await claim(ctx, await newUser(), b.link);
    await run(new Sender(), { notificationsEnabled: false });
    expect(await notices(b.orderId)).toMatchObject([{ state: "cancelled", reason: "feature_disabled" }]);
    const c = await giftReady(ctx);
    await claim(ctx, await newUser(), c.link);
    await db.query("insert into account_deletions(user_id) values ($1)", [c.buyer]);
    expect(await notices(c.orderId)).toEqual([]);
  });

  it("the app shows the gift switch only to people who have sent a gift, and only while gifts are on", async () => {
    const ctx = nctx();
    const u = await newUser();
    expect(await settings(ctx, u, {})).toMatchObject({ gifts: false, giftUpdates: true });
    const g = await giftReady(ctx);
    expect((await settings(ctx, g.buyer, {})).gifts).toBe(true);
    const offCtx = makeDeps({ notificationsEnabled: true });
    expect((await settings(offCtx, g.buyer, {})).gifts).toBe(false);
  });
});

describe("gifts: order e-mails to the buyer (ADR-0033)", () => {
  class Mail implements EmailSender {
    readonly name = "test";
    sent: EmailMessage[] = [];
    constructor(private result: () => EmailSendResult = () => ({ status: "ok", id: `m-${randomUUID()}` })) {}
    async send(m: EmailMessage) {
      this.sent.push(m);
      return this.result();
    }
  }
  class Push implements PushSender {
    readonly name = "log" as const;
    async send(messages: PushMessage[]) {
      return messages.map(() => ({ status: "ok" as const, id: `t-${randomUUID()}` }));
    }
    async receipts() {
      return {};
    }
  }
  const later = (min: number) => new Date(Date.now() + min * 60_000);
  const ectx = (over: Record<string, unknown> = {}) => makeDeps({ giftsEnabled: true, giftLinkSecret: SECRET, emailNoticesEnabled: true, notificationsEnabled: true, ...over });
  const mailRun = (sender: EmailSender | undefined, now: Date, over: { emailEnabled?: boolean; giftsEnabled?: boolean } = {}) =>
    runEmailNotices({ db, emailEnabled: over.emailEnabled ?? true, giftsEnabled: over.giftsEnabled ?? true, shopEnabled: true, webBaseUrl: "https://web.test/", brandName: "テストブランド", ...(sender ? { sender } : {}) }, { now });
  const addr = (u: string) => `${u}@test.invalid`;
  const mine = (m: Mail, u: string) => m.sent.filter((x) => x.to === addr(u));
  const emails = async (orderId: string) =>
    (await db.query<{ kind: string; state: string; reason: string | null; attempts: number }>(
      "select kind, state, reason, attempts from email_notifications where ref_id = $1 order by created_at", [orderId])).rows;
  async function emailSettings(ctx: ReturnType<typeof makeDeps>, u: string, body?: Record<string, unknown>) {
    const req = body
      ? new Request("https://api.test/v1/account/email-settings", { method: "PUT", headers: { ...(await auth(u)), "content-type": "application/json" }, body: JSON.stringify(body) })
      : await get("/v1/account/email-settings", u);
    return (body ? putEmailSettings : getEmailSettings)(ctx.deps)(req);
  }
  /** A buyer who bought on the Web (no app settings, no device) with a paid gift waiting. */
  async function webGift(ctx: ReturnType<typeof makeDeps>, productId = SEED.story(4)) {
    const buyer = await newUser();
    const { orderId } = await buyGift(ctx, buyer, productId);
    await pay(ctx, buyer, orderId);
    return { buyer, orderId, link: (await linkOf(ctx, buyer, orderId)).token };
  }

  it("e-mails a Web-only buyer once, after a short delay, when the gift is received; nothing about the recipient", async () => {
    const ctx = ectx();
    const g = await webGift(ctx);
    const friend = await newUser();
    expect((await claim(ctx, friend, g.link)).outcome).toBe("claimed");
    expect(await emails(g.orderId)).toMatchObject([{ kind: "gift_claimed", state: "queued" }]);
    const early = new Mail();
    await mailRun(early, new Date());
    expect(mine(early, g.buyer)).toEqual([]);
    const mail = new Mail();
    const r = await mailRun(mail, later(11));
    expect(r.sent).toBeGreaterThanOrEqual(1);
    const [m] = mine(mail, g.buyer);
    expect(m!.subject).toBe("【テストブランド】プレゼントが受け取られました");
    expect(m!.text).toContain(`https://web.test/gifts/${g.orderId}`);
    expect(m!.text).toContain("https://web.test/account");
    expect(m!.text).toMatch(/「.+」が受け取られました/);
    expect(m!.text).not.toContain(friend);
    expect(m!.text).not.toContain(addr(g.buyer));
    expect(m!.idempotencyKey).toMatch(/^notice-[0-9a-f]{48}$/);
    expect(await emails(g.orderId)).toMatchObject([{ state: "sent", attempts: 1 }]);
    const again = new Mail();
    await claim(ctx, friend, g.link);
    await mailRun(again, later(30));
    expect(mine(again, g.buyer)).toEqual([]);
  });

  it("push goes first: the e-mail waits while the push is queued, is dropped once it is sent, and goes if the push failed", async () => {
    const ctx = ectx();
    const pad = (n: number) => String(((n % 24) + 24) % 24).padStart(2, "0");
    const h = new Date().getUTCHours();
    const pushed = async () => {
      const buyer = await newUser();
      const s = await putNotificationSettings(ctx.deps)(new Request("https://api.test/v1/notifications/settings", {
        method: "PUT", headers: { ...(await auth(buyer)), "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, showDetails: false, quietStart: `${pad(h + 3)}:00`, quietEnd: `${pad(h + 6)}:00`, timeZone: "UTC" }),
      }));
      expect(s.status).toBe(200);
      const t = `ExponentPushToken[${randomUUID().replace(/-/g, "").slice(0, 22)}]`;
      await registerPushDevice(ctx.deps)(new Request("https://api.test/v1/push/devices", {
        method: "PUT", headers: { ...(await auth(buyer)), "content-type": "application/json" }, body: JSON.stringify({ token: t, platform: "ios" }),
      }));
      const { orderId } = await buyGift(ctx, buyer);
      await pay(ctx, buyer, orderId);
      await claim(ctx, await newUser(), (await linkOf(ctx, buyer, orderId)).token);
      return { buyer, orderId };
    };
    const sent = await pushed();
    const failed = await pushed();
    // The push worker has not run yet: the e-mail waits for it.
    const first = new Mail();
    await mailRun(first, later(11));
    expect(mine(first, sent.buyer)).toEqual([]);
    expect(await emails(sent.orderId)).toMatchObject([{ state: "queued" }]);
    // The push goes out for one; the other's push failed (as if the service refused it).
    await runNotifications({ db, notificationsEnabled: true, giftsEnabled: true, pushSender: new Push() }, { now: later(12) });
    const failNow = await db.query("update gift_notifications set state = 'failed', reason = 'rejected' where order_id = $1 returning id", [failed.orderId]);
    expect(failNow.rowCount).toBe(1);
    const second = new Mail();
    await mailRun(second, later(23));
    expect(mine(second, sent.buyer)).toEqual([]);
    expect(await emails(sent.orderId)).toMatchObject([{ state: "cancelled", reason: "pushed" }]);
    expect(mine(second, failed.buyer)).toHaveLength(1);
    expect(await emails(failed.orderId)).toMatchObject([{ state: "sent" }]);
  });

  it("a gift sent back is e-mailed with what the buyer can do; two events for one buyer make one e-mail", async () => {
    const ctx = ectx();
    const buyer = await newUser();
    const a = await buyGift(ctx, buyer, SEED.story(5));
    await pay(ctx, buyer, a.orderId);
    const b = await buyGift(ctx, buyer, SEED.story(4));
    await pay(ctx, buyer, b.orderId);
    const owner = await newUser();
    const own = await checkout(ctx.deps)(post("/v1/checkout", { productId: SEED.story(5), idempotencyKey: `idem-${randomUUID()}` }, await auth(owner)));
    await pay(ctx, owner, (await own.json()).orderId);
    expect((await (await returnGift(ctx.deps)(post("/v1/gifts/return", { token: (await linkOf(ctx, buyer, a.orderId)).token }, await auth(owner)))).json()).outcome).toBe("returned");
    expect((await claim(ctx, await newUser(), (await linkOf(ctx, buyer, b.orderId)).token)).outcome).toBe("claimed");
    const mail = new Mail();
    await mailRun(mail, later(11));
    const got = mine(mail, buyer);
    expect(got).toHaveLength(1);
    expect(got[0]!.subject).toBe("【テストブランド】プレゼントのお知らせ");
    expect(got[0]!.text).toContain("戻ってきました（相手がすでに持っていました）");
    expect(got[0]!.text).toContain("受け取られました");
    expect(got[0]!.text).toContain(`/gifts/${a.orderId}`);
    expect(got[0]!.text).toContain(`/gifts/${b.orderId}`);
    expect(await emails(a.orderId)).toMatchObject([{ kind: "gift_returned", state: "sent" }]);
  });

  it("the buyer can turn e-mails off (queued ones are dropped); a refund before sending drops it; deletion removes it", async () => {
    const ctx = ectx();
    const off = await webGift(ctx);
    expect(await (await emailSettings(ctx, off.buyer)).json()).toEqual({ updates: true, hasAddress: true, applies: true });
    expect(await (await emailSettings(ctx, off.buyer, { updates: false })).json()).toEqual({ updates: false, hasAddress: true, applies: true });
    // The app shows its switch only to people some order e-mail can reach (shop on, or a gift sent).
    const stranger = await newUser();
    expect((await (await emailSettings(ctx, stranger)).json()).applies).toBe(false);
    expect((await (await emailSettings(ectx({ giftsEnabled: false }), off.buyer)).json()).applies).toBe(false);
    expect((await (await emailSettings(ectx({ shopGoodsEnabled: true }), stranger)).json()).applies).toBe(true);
    await claim(ctx, await newUser(), off.link);
    expect(await emails(off.orderId)).toEqual([]);
    expect((await emailSettings(ctx, off.buyer, { updates: "no" })).status).toBe(400);

    const turned = await webGift(ctx);
    await claim(ctx, await newUser(), turned.link);
    await emailSettings(ctx, turned.buyer, { updates: false });
    expect(await emails(turned.orderId)).toMatchObject([{ state: "cancelled", reason: "disabled" }]);

    const refunded = await webGift(ctx);
    await claim(ctx, await newUser(), refunded.link);
    const pi = (await db.query("select external_tx_id from orders where id = $1", [refunded.orderId])).rows[0].external_tx_id;
    await refund(ctx, pi);
    const mail = new Mail();
    await mailRun(mail, later(11));
    expect(mine(mail, refunded.buyer)).toEqual([]);
    expect(await emails(refunded.orderId)).toMatchObject([{ state: "cancelled", reason: "not_wanted" }]);

    const gone = await webGift(ctx);
    await claim(ctx, await newUser(), gone.link);
    await db.query("insert into account_deletions(user_id) values ($1)", [gone.buyer]);
    expect(await emails(gone.orderId)).toEqual([]);
    expect((await db.query("select count(*)::int as n from email_prefs where user_id = $1", [gone.buyer])).rows[0].n).toBe(0);

    const noAddress = await webGift(ctx);
    await db.query("update auth.users set email = null where id = $1", [noAddress.buyer]);
    await claim(ctx, await newUser(), noAddress.link);
    expect(await emails(noAddress.orderId)).toEqual([]);
  });

  it("nothing is sent while e-mails or gifts are off; the settings API is hidden while off; on without a sender fails loudly", async () => {
    const ctx = ectx();
    const a = await webGift(ctx);
    await claim(ctx, await newUser(), a.link);
    await mailRun(new Mail(), later(11), { emailEnabled: false });
    expect(await emails(a.orderId)).toMatchObject([{ state: "cancelled", reason: "feature_disabled" }]);
    const b = await webGift(ctx);
    await claim(ctx, await newUser(), b.link);
    await mailRun(new Mail(), later(11), { giftsEnabled: false });
    expect(await emails(b.orderId)).toMatchObject([{ state: "cancelled", reason: "feature_disabled" }]);
    const offCtx = ectx({ emailNoticesEnabled: false });
    const res = await emailSettings(offCtx, a.buyer);
    expect(res.status).toBe(404);
    expect((await res.json()).error.reason).toBe("feature_disabled");
    expect((await emailSettings(offCtx, a.buyer, { updates: false })).status).toBe(404);
    await expect(mailRun(undefined, later(11))).rejects.toThrow(/EMAIL_SENDER/);
  });

  it("retries a failed hand-over with backoff, gives up after three tries, never retries a refusal, and never resends a lost one", async () => {
    const ctx = ectx();
    const flaky = await webGift(ctx);
    await claim(ctx, await newUser(), flaky.link);
    const down = new Mail(() => ({ status: "unsent", error: "503" }));
    await mailRun(down, later(11));
    expect(await emails(flaky.orderId)).toMatchObject([{ state: "queued", reason: "retry", attempts: 1 }]);
    await mailRun(down, later(17));
    await mailRun(down, later(28));
    expect(mine(down, flaky.buyer)).toHaveLength(3);
    expect(new Set(mine(down, flaky.buyer).map((m) => m.idempotencyKey)).size).toBe(1);
    expect(await emails(flaky.orderId)).toMatchObject([{ state: "failed", reason: "unsent", attempts: 3 }]);

    const refused = await webGift(ctx);
    await claim(ctx, await newUser(), refused.link);
    await mailRun(new Mail(() => ({ status: "rejected", error: "422 validation_error" })), later(11));
    expect(await emails(refused.orderId)).toMatchObject([{ state: "failed", reason: "rejected", attempts: 1 }]);

    const lost = await webGift(ctx);
    await claim(ctx, await newUser(), lost.link);
    await db.query("update email_notifications set state = 'sending', updated_at = now() - interval '1 hour' where ref_id = $1", [lost.orderId]);
    const mail = new Mail();
    await mailRun(mail, later(11));
    expect(mine(mail, lost.buyer)).toEqual([]);
    expect(await emails(lost.orderId)).toMatchObject([{ state: "unknown", reason: "worker_lost" }]);
  });

  it("a retried e-mail keeps its key and is not merged with a new one", async () => {
    const ctx = ectx();
    const buyer = await newUser();
    const first = await buyGift(ctx, buyer);
    await pay(ctx, buyer, first.orderId);
    const second = await buyGift(ctx, buyer, SEED.story(5));
    await pay(ctx, buyer, second.orderId);
    await claim(ctx, await newUser(), (await linkOf(ctx, buyer, first.orderId)).token);
    const down = new Mail(() => ({ status: "unsent", error: "TimeoutError" }));
    await mailRun(down, later(11));
    const [lostKey] = mine(down, buyer).map((m) => m.idempotencyKey);
    await claim(ctx, await newUser(), (await linkOf(ctx, buyer, second.orderId)).token);
    const mail = new Mail();
    await mailRun(mail, later(25));
    const got = mine(mail, buyer);
    expect(got).toHaveLength(2);
    const retried = got.find((m) => m.text.includes(`/gifts/${first.orderId}`))!;
    expect(retried.idempotencyKey).toBe(lostKey);
    expect(retried.text).not.toContain(`/gifts/${second.orderId}`);
    expect(got.find((m) => m.text.includes(`/gifts/${second.orderId}`))!.idempotencyKey).not.toBe(lostKey);
  });

  it("a rate limit or a refused key stops the run without using attempts; so does the time budget", async () => {
    const ctx = ectx();
    const a = await webGift(ctx);
    await claim(ctx, await newUser(), a.link);
    const limited = new Mail(() => ({ status: "halt", error: "429", alert: false }));
    const r1 = await mailRun(limited, later(11));
    expect(r1).toMatchObject({ halted: "429", alert: false });
    expect(await emails(a.orderId)).toMatchObject([{ state: "queued", attempts: 0 }]);
    const refused = new Mail(() => ({ status: "halt", error: "401 validation_error", alert: true }));
    const r2 = await mailRun(refused, later(20));
    expect(r2.alert).toBe(true);
    expect(refused.sent).toHaveLength(1);
    expect(await emails(a.orderId)).toMatchObject([{ state: "queued", attempts: 0 }]);
    const slow = new Mail();
    const r3 = await runEmailNotices({ db, emailEnabled: true, giftsEnabled: true, shopEnabled: true, sender: slow, webBaseUrl: "https://web.test", brandName: "B" }, { now: later(30), budgetMs: -1 });
    expect(r3.halted).toBe("time_budget");
    expect(slow.sent).toEqual([]);
    expect(await emails(a.orderId)).toMatchObject([{ state: "queued", attempts: 0 }]);
    const ok = new Mail();
    await mailRun(ok, later(31));
    expect(mine(ok, a.buyer)).toHaveLength(1);
  });

  it("a push the push worker never picked up does not hold the e-mail back; an open account deletion stops e-mails", async () => {
    const ctx = ectx();
    const g = await webGift(ctx);
    await claim(ctx, await newUser(), g.link);
    // As if a push had been queued and the push cron is not running.
    await db.query("insert into gift_notifications(order_id, user_id, kind, scheduled_at, updated_at) values ($1, $2, 'claimed', now(), now())", [g.orderId, g.buyer]);
    const first = new Mail();
    await mailRun(first, later(11));
    expect(mine(first, g.buyer)).toEqual([]);
    const second = new Mail();
    await mailRun(second, later(22));
    expect(mine(second, g.buyer)).toHaveLength(1);

    const leaving = await webGift(ctx);
    await db.query("insert into account_deletions(user_id, state) values ($1, 'failed')", [leaving.buyer]);
    await claim(ctx, await newUser(), leaving.link);
    expect(await emails(leaving.orderId)).toEqual([]);
  });
});
