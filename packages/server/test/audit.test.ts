import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkout, createJwtVerifier, drainBillingInbox, recordStripeEvent, shopCheckout, stripeWebhook } from "../src/index";
import { clientAddress } from "../src/insights";
import { activeTracks, db, makeDeps, newUser, post, SEED, tokenFor } from "./helpers";

// Release audit (docs/phase1/release-audit-2026-12.md): one test per fixed finding. Synthetic data only.

const STRIPE = { "stripe-signature": "valid" };
const storyTracks = (c: number) => [1, 2, 3, 4, 5].map((n) => SEED.track(c, n)).sort();

async function staffUser(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}
const EDITOR = await staffUser("editor");
const ADMIN = await staffUser("admin");
const CAST = randomUUID();
await db.query("insert into casts(id, slug, name, image_approved, published) values ($1, $2, '監査テスト用キャスト', true, true)", [CAST, `audit-cast-${CAST.slice(0, 8)}`]);
const slug = (p: string) => `${p}-${randomUUID().slice(0, 8)}`;
const IMG = "https://public.test/artwork/shop_items/x/0.jpg";

async function goods(stock: number, price = 2000, shipping = 800): Promise<string> {
  const id = (await db.query<{ id: string }>(
    "select public.admin_save_shop_item($1,null,$2,'goods',null,'監査テスト用グッズ','説明','',$3,null,$4,$5,5,'',null,null) as id",
    [EDITOR, slug("agoods"), CAST, price, shipping],
  )).rows[0]!.id;
  await db.query("update shop_items set image_url = $2, image_approved = true where id = $1", [id, IMG]);
  await db.query("select public.admin_adjust_shop_stock($1,$2,$3,'初回入荷')", [EDITOR, id, stock]);
  await db.query("select public.admin_publish_shop_item($1,$2)", [ADMIN, id]);
  return id;
}

async function lottery(): Promise<string> {
  const id = (await db.query<{ id: string }>(
    "select public.admin_save_shop_item($1,null,$2,'lottery','physical','監査テストくじ','説明','ハズレなし。',$3,null,700,600,10,'',null,null) as id",
    [EDITOR, slug("akuji"), CAST],
  )).rows[0]!.id;
  await db.query("update shop_items set image_url = $2, image_approved = true where id = $1", [id, IMG]);
  await db.query("select public.admin_save_lottery_prize($1,null,$2,1,'A賞','A賞のテスト景品','',20,null::uuid,false)", [EDITOR, id]);
  await db.query("select public.admin_publish_shop_item($1,$2)", [ADMIN, id]);
  return id;
}

const stockLeft = async (item: string) => (await db.query<{ n: number }>("select stock_left as n from shop_items where id = $1", [item])).rows[0]!.n;

async function stripePaid(ctx: ReturnType<typeof makeDeps>, user: string, productId: string) {
  const res = await checkout(ctx.deps)(post("/v1/checkout", { productId, idempotencyKey: `idem-${randomUUID()}` }, { authorization: `Bearer ${await tokenFor(user)}` }));
  expect(res.status).toBe(200);
  const { orderId } = await res.json();
  const sessionId = [...ctx.stripe.sessions.values()].find((s) => s.orderId === orderId)!.id;
  const amount = Number((await db.query("select amount_minor from orders where id = $1", [orderId])).rows[0].amount_minor);
  const pi = `pi_${randomUUID()}`;
  ctx.stripe.sessions.set(sessionId, { ...ctx.stripe.sessions.get(sessionId)!, paymentStatus: "paid", status: "complete", userId: user, amountTotal: amount, paymentIntentId: pi });
  const ev = { id: `evt_${randomUUID()}`, type: "checkout.session.completed", livemode: false, created: 1, data: { object: { id: sessionId, payment_status: "paid", metadata: { order_id: orderId } } } };
  expect((await stripeWebhook(ctx.deps)(post("/x", ev, STRIPE))).status).toBe(200);
  await drainBillingInbox(ctx.deps);
  return { orderId, pi, sessionId, amount };
}

describe("audit: content payments (D4, P4, D1)", () => {
  it("a second payment of an already paid order is flagged for a refund, never swallowed; refunds still work", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    const first = await stripePaid(ctx, u, SEED.story(3));
    // The same order paid again through a second Checkout Session (another tab).
    const second = `cs_test_${randomUUID()}`;
    const pi2 = `pi_${randomUUID()}`;
    ctx.stripe.sessions.set(second, { ...ctx.stripe.sessions.get(first.sessionId)!, id: second, paymentIntentId: pi2 });
    const ev = { id: `evt_${randomUUID()}`, type: "checkout.session.completed", livemode: false, created: 2, data: { object: { id: second, payment_status: "paid", metadata: { order_id: first.orderId } } } };
    await stripeWebhook(ctx.deps)(post("/x", ev, STRIPE));
    await stripeWebhook(ctx.deps)(post("/x", ev, STRIPE)); // duplicate delivery
    await drainBillingInbox(ctx.deps);
    const o = (await db.query("select state, needs_review, review_note, external_tx_id from orders where id = $1", [first.orderId])).rows[0];
    expect(o).toMatchObject({ state: "paid", needs_review: true, external_tx_id: first.pi });
    expect(o.review_note).toContain(pi2);
    const inbox = (await db.query("select status, last_error from billing_events where event_id = $1", [ev.id])).rows;
    expect(inbox).toEqual([{ status: "done", last_error: `rejected: duplicate payment ${pi2}` }]);
    expect(await activeTracks(u)).toEqual(storyTracks(3));
    // The real payment's refund still revokes (never resurrected afterwards).
    await stripeWebhook(ctx.deps)(post("/x", { id: `evt_${randomUUID()}`, type: "charge.refunded", livemode: false, created: 3, data: { object: { payment_intent: first.pi, refunded: true, amount: first.amount, amount_refunded: first.amount } } }, STRIPE));
    await drainBillingInbox(ctx.deps);
    expect(await activeTracks(u)).toEqual([]);
    await db.query("update billing_events set status = 'retry', next_attempt_at = now() where event_id = $1", [ev.id]);
    await drainBillingInbox(ctx.deps);
    expect((await db.query("select state from orders where id = $1", [first.orderId])).rows[0].state).toBe("refunded");
    expect(await activeTracks(u)).toEqual([]);
  });

  it("an event naming an order this database does not have does not block the inbox", async () => {
    const ctx = makeDeps();
    const ghost = randomUUID();
    const ev = { id: `evt_${randomUUID()}`, type: "checkout.session.expired", livemode: false, created: 1, data: { object: { id: "cs_ghost", metadata: { order_id: ghost } } } };
    expect((await stripeWebhook(ctx.deps)(post("/x", ev, STRIPE))).status).toBe(200);
    await drainBillingInbox(ctx.deps);
    const row = (await db.query("select status, order_id from billing_events where event_id = $1", [ev.id])).rows[0];
    expect(row).toEqual({ status: "done", order_id: null });
  });

  it("stores Stripe events without the customer's name, e-mail, address or phone", async () => {
    const id = `evt_${randomUUID()}`;
    await recordStripeEvent(db, {
      id, object: "event", type: "checkout.session.completed", livemode: false, created: 1, api_version: "2025-01-01",
      data: { object: {
        id: "cs_pii", object: "checkout.session", payment_status: "paid", payment_intent: { id: "pi_pii", latest_charge: "ch_x" },
        metadata: { shop_order_id: "x" }, amount_total: 2800, currency: "jpy",
        customer_details: { email: "buyer@test.invalid", name: "テスト 太郎", phone: "0000000000", address: { line1: "テスト1-2-3" } },
        collected_information: { shipping_details: { name: "テスト 太郎", address: { line1: "テスト1-2-3" } } },
        shipping_details: { name: "テスト 太郎" }, customer_email: "buyer@test.invalid",
      } },
    } as never);
    const p = (await db.query("select payload from billing_events where event_id = $1", [id])).rows[0].payload;
    const text = JSON.stringify(p);
    for (const s of ["buyer@test.invalid", "テスト", "0000000000", "customer_details", "shipping"]) expect(text).not.toContain(s);
    expect(p.data.object).toMatchObject({ id: "cs_pii", payment_status: "paid", payment_intent: "pi_pii", metadata: { shop_order_id: "x" }, amount_total: 2800 });
  });
});

describe("audit: shop (D2, D3, D5, P2)", () => {
  it("two carts with the same items in opposite orders, paid at the same time, both settle", async () => {
    const a = await goods(20);
    const b = await goods(20);
    for (let round = 0; round < 3; round++) {
      const carts = [];
      for (const lines of [[a, b], [b, a]]) {
        const u = await newUser();
        const rows = (await db.query("select * from create_shop_cart($1, $2::jsonb, $3, 'sandbox', interval '30 minutes')",
          [u, JSON.stringify(lines.map((itemId) => ({ itemId, quantity: 1 }))), `cart-${randomUUID()}`])).rows;
        carts.push({ u, cart: rows[0].cart_id as string, amount: Number(rows[0].cart_amount_minor) });
      }
      const results = await Promise.all(carts.map((c) =>
        db.query("select * from apply_verified_shop_payment('stripe','sandbox',$1,$2,$3,'jpy',now(),null,null,null,$4::jsonb,$5)",
          [c.u, `pi_${randomUUID()}`, c.amount, JSON.stringify({ name: "テスト", postalCode: "100-0001", state: "東京都", city: "千代田区", line1: "1", line2: "", phone: "0" }), c.cart])));
      for (const r of results) expect(r.rows.map((x) => x.outcome)).toEqual(["paid", "paid"]);
    }
    expect(await stockLeft(a)).toBe(14);
    expect(await stockLeft(b)).toBe(14);
  });

  it("a cart cannot list one item twice in another letter case", async () => {
    const a = await goods(5);
    const u = await newUser();
    await expect(db.query("select * from create_shop_cart($1, $2::jsonb, $3, 'sandbox', interval '30 minutes')",
      [u, JSON.stringify([{ itemId: a, quantity: 5 }, { itemId: a.toUpperCase(), quantity: 5 }]), `cart-${randomUUID()}`])).rejects.toThrow(/invalid_input/);
    expect(await stockLeft(a)).toBe(5);
  });

  it("a partial refund of a payment that never paid its order flags it; the reservation still lapses", async () => {
    const a = await goods(3);
    const u = await newUser();
    const o = (await db.query("select * from create_shop_order($1,$2,1,$3,'sandbox','stripe', interval '30 minutes')", [u, a, `k-${randomUUID()}`])).rows[0];
    expect(await stockLeft(a)).toBe(2);
    const pi = `pi_${randomUUID()}`;
    const paid = (await db.query("select * from apply_verified_shop_payment('stripe','sandbox',$1,$2,1,'jpy',now(),$3)", [u, pi, o.order_id])).rows[0];
    expect(paid.outcome).toBe("amount_mismatch");
    const r = (await db.query("select * from apply_shop_refund('stripe','sandbox',$1,'partial','test partial')", [pi])).rows[0];
    expect(r.outcome).toBe("partial_flagged");
    const row = (await db.query("select state, needs_review, stock_state from shop_orders where id = $1", [o.order_id])).rows[0];
    expect(row.state).not.toBe("partially_refunded");
    expect(row).toMatchObject({ needs_review: true, stock_state: "reserved" });
    await db.query("update shop_orders set reserved_until = now() - interval '1 minute' where id = $1", [o.order_id]);
    await db.query("select release_expired_shop_reservations()");
    expect(await stockLeft(a)).toBe(3);
  });

  it("a lottery is paid by card only (no delayed payment past its reservation or the minors' cap)", async () => {
    const ctx = makeDeps({ shopGoodsEnabled: true, shopLotteryEnabled: true });
    const item = await lottery();
    const u = await newUser();
    await db.query("select public.declare_birth_month($1, date '1990-04-01')", [u]);
    const res = await shopCheckout(ctx.deps)(post("/v1/shop/checkout", { itemId: item, quantity: 1, idempotencyKey: `k-${randomUUID()}` }, { authorization: `Bearer ${await tokenFor(u)}` }));
    expect(res.status).toBe(200);
    expect(ctx.stripe.shopCreated.at(-1)?.cardOnly).toBe(true);
    const g = await goods(3);
    const res2 = await shopCheckout(ctx.deps)(post("/v1/shop/checkout", { itemId: g, quantity: 1, idempotencyKey: `k-${randomUUID()}` }, { authorization: `Bearer ${await tokenFor(u)}` }));
    expect(res2.status).toBe(200);
    expect(ctx.stripe.shopCreated.at(-1)?.cardOnly).toBe(false);
  });
});

describe("audit: licenses, jobs, accounts (S1, W3, S3, D8)", () => {
  it("licenses requested at the same time from 8 new devices: exactly 5 are issued", async () => {
    const u = await newUser();
    await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,null,null,now())", [u, SEED.sku("story-2"), `tx_${randomUUID()}`]);
    const track = SEED.track(2, 1);
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) =>
      db.query("select * from issue_device_license($1,$2,$3,null,'sandbox', interval '7 days')", [u, track, `device-race-${i}-${u.slice(0, 8)}`])));
    expect(results.filter((r) => r.status === "fulfilled").length).toBe(5);
    for (const r of results) if (r.status === "rejected") expect(String(r.reason)).toMatch(/device_limit/);
  });

  it("a media job whose worker died 3 times is failed instead of claimed again", async () => {
    const asset = (await db.query<{ id: string }>(
      "insert into assets(track_id, kind, bucket, object_key, version, state) values ($1,'master','private',$2,$3,'processing') returning id",
      [SEED.track(1, 1), `masters/audit/${randomUUID()}.wav`, 900 + Math.floor(Math.random() * 10_000)],
    )).rows[0]!.id;
    const job = (await db.query<{ id: string }>(
      "insert into media_jobs(source_asset_id, kind, state, attempts, locked_at) values ($1,'probe','processing',3, now() - interval '2 hours') returning id",
      [asset],
    )).rows[0]!.id;
    const claimed = (await db.query("select * from claim_media_job()")).rows;
    expect(claimed.map((j) => j.id)).not.toContain(job);
    const j = (await db.query("select state, last_error from media_jobs where id = $1", [job])).rows[0];
    expect(j.state).toBe("failed");
    expect(j.last_error).toMatch(/gave up/);
    // Put back anything else this claim picked up (other test files' jobs stay theirs).
    for (const c of claimed) await db.query("update media_jobs set state = 'queued', attempts = attempts - 1, locked_at = null where id = $1", [c.id]);
  });

  it("retrying an account deletion reuses the open request", async () => {
    const u = await newUser();
    const a = (await db.query("select begin_account_deletion($1) as id", [u])).rows[0].id;
    const b = (await db.query("select begin_account_deletion($1) as id", [u])).rows[0].id;
    expect(b).toBe(a);
    expect((await db.query("select count(*)::int as n from account_deletions where user_id = $1", [u])).rows[0].n).toBe(1);
  });

  it("a former staff member's account can be deleted; their name is cleared from what they did", async () => {
    // Rolled back: a closed month is shared state (it moves royalty_first_open_month for the whole
    // environment), so leaving one behind broke royalties.test.ts whenever this file ran first.
    const c = await db.connect();
    try {
      await c.query("begin");
      const s = randomUUID();
      await c.query("insert into auth.users(id, email) values ($1, $2)", [s, `${s}@test.invalid`]);
      await c.query("insert into public.profiles(id) values ($1)", [s]);
      await c.query("insert into staff_roles(user_id, role) values ($1, 'finance')", [s]);
      await c.query("insert into royalty_closings(environment, month, closed_by, settings) values ('sandbox', '2000-01-01', $1, '{}')", [s]);
      await c.query("delete from staff_roles where user_id = $1", [s]);
      await c.query("delete from auth.users where id = $1", [s]);
      expect((await c.query("select closed_by from royalty_closings where environment = 'sandbox' and month = '2000-01-01'")).rows).toEqual([{ closed_by: null }]);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});

describe("audit: request handling (S4, S6)", () => {
  it("the client address is the proxy's, never the first X-Forwarded-For entry", () => {
    const r = (h: Record<string, string>) => new Request("https://api.test/v1/events", { headers: h });
    expect(clientAddress(r({ "x-forwarded-for": "6.6.6.6, 203.0.113.9" }))).toBe("203.0.113.9");
    expect(clientAddress(r({ "x-forwarded-for": "6.6.6.6", "x-real-ip": "203.0.113.10" }))).toBe("203.0.113.10");
    expect(clientAddress(r({}))).toBe("unknown");
  });

  it("an unreachable key set is 503 (retry), a bad token 401 (sign in again)", async () => {
    const down = createJwtVerifier({ issuer: "x", audience: "authenticated", key: async () => { throw new TypeError("fetch failed"); } });
    const tok = await tokenFor(randomUUID());
    await expect(down(tok)).rejects.toMatchObject({ code: "unavailable" });
    const up = createJwtVerifier({ issuer: "x", audience: "authenticated", key: async () => { throw Object.assign(new Error("no key"), { code: "ERR_JWKS_NO_MATCHING_KEY" }); } });
    await expect(up(tok)).rejects.toMatchObject({ code: "unauthenticated" });
  });
});
