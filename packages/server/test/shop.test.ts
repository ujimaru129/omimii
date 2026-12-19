import { randomUUID } from "node:crypto";
import { evaluatePrizeLicense, publicKeyFromSecret, SHOP_MINOR_MONTHLY_LIMITS, verifyMediaTicket } from "@mimii/domain";
import { describe, expect, it } from "vitest";
import {
  adminApi, drainBillingInbox, getShopOrder, listShopItems, listShopOrders, listShopPrizes, loadBonusTeasers, putNotificationSettings,
  registerPushDevice, revenueCatWebhook, runEmailNotices, runNotifications, shopBuyer, shopCartCheckout, shopCheckout, shopPrizeLicense, shopHousekeeping, shopReserve,
  stripeWebhook, syncRevenueCat, type EmailMessage, type PushMessage, type PushSender,
} from "../src/index";
import { createFileStore } from "../src/storage";
import { db, makeDeps, newUser as newAccount, post, rcEvent, tokenFor } from "./helpers";

// Goods and box lotteries (ADR-0031). Synthetic data only; no real people, goods or voices.

/** A buyer who has declared an adult birth month (lotteries need one, B37). */
async function newUser(): Promise<string> {
  const u = await newAccount();
  await db.query("select public.declare_birth_month($1, date '1990-04-01')", [u]);
  return u;
}

const ON = { shopGoodsEnabled: true, shopLotteryEnabled: true, shopLotteryInAppEnabled: true, bonusEnabled: true };
const AUTH_RC = { authorization: "Bearer test-webhook-secret" };
const SHIP = { name: "テスト 太郎", postalCode: "100-0001", state: "東京都", city: "千代田区", line1: "テスト1-2-3", line2: "", phone: "0000000000" };

async function staffUser(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}
const EDITOR = await staffUser("editor");
const ADMIN = await staffUser("admin");
const SUPPORT = await staffUser("support");

const CAST = randomUUID();
await db.query("insert into casts(id, slug, name, image_approved, published) values ($1, $2, 'ショップテスト用キャスト', true, true)", [CAST, `shop-cast-${CAST.slice(0, 8)}`]);

const slug = (p: string) => `${p}-${randomUUID().slice(0, 8)}`;
const IMG = "https://public.test/artwork/shop_items/x/0.jpg";

async function goods(stock: number, price = 2000, shipping = 800): Promise<string> {
  const id = (await db.query<{ id: string }>(
    "select public.admin_save_shop_item($1,null,$2,'goods',null,'テスト用アクリルスタンド','説明','',$3,null,$4,$5,5,'2月下旬より順次発送',null,null) as id",
    [EDITOR, slug("goods"), CAST, price, shipping],
  )).rows[0]!.id;
  await db.query("update shop_items set image_url = $2, image_approved = true where id = $1", [id, IMG]);
  await db.query("select public.admin_adjust_shop_stock($1,$2,$3,'初回入荷')", [EDITOR, id, stock]);
  await db.query("select public.admin_publish_shop_item($1,$2)", [ADMIN, id]);
  return id;
}

async function lottery(prizes: { rank: string; qty: number; bonus?: string; lastOne?: boolean }[], mode: "physical" | "digital" = "physical", product: string | null = null): Promise<string> {
  const id = (await db.query<{ id: string }>(
    "select public.admin_save_shop_item($1,null,$2,'lottery',$3,'テストくじ','説明','ハズレなし。残りの数がそのまま確率です。',$4,$5,700,$6,10,'',null,null) as id",
    [EDITOR, slug("kuji"), mode, CAST, product, mode === "digital" ? 0 : 600],
  )).rows[0]!.id;
  await db.query("update shop_items set image_url = $2, image_approved = true where id = $1", [id, IMG]);
  let pos = 1;
  for (const p of prizes) {
    await db.query("select public.admin_save_lottery_prize($1,null,$2,$3,$4,$5,'',$6,$7,$8)", [EDITOR, id, pos, p.rank, `${p.rank}のテスト景品`, p.qty, p.bonus ?? null, p.lastOne ?? false]);
    pos++;
  }
  await db.query("select public.admin_publish_shop_item($1,$2)", [ADMIN, id]);
  return id;
}

/** A reviewed, ready lottery-only bonus item (voice) of a fresh product. */
async function digitalPrizeProduct(): Promise<{ product: string; bonus: string }> {
  const product = randomUUID();
  await db.query("insert into products(id, slug, title, cast_id, kind, price_jpy, status) values ($1,$2,'くじ景品テスト',$3,'story',1200,'draft')", [product, slug("kp"), CAST]);
  const bonus = randomUUID();
  await db.query(
    `insert into bonus_items(id, product_id, kind, position, title, description, rights_ref, master_key, master_bytes, master_sha256, state,
                             media_key, media_bytes, duration_ms, uploaded_by, approved, reviewed_by, reviewed_at, lottery_only)
     values ($1,$2,'audio',1,'景品ボイス','テスト用の合成音声','TEST-ONLY',$3,1000,$4,'ready',$5,500,60000,$6,true,$7,now(),true)`,
    [bonus, product, `bonus-masters/${product}/${bonus}.wav`, "a".repeat(64), `bonuses/${product}/${bonus}/a.m4a`, EDITOR, ADMIN],
  );
  return { product, bonus };
}

async function bearer(u: string) {
  return { authorization: `Bearer ${await tokenFor(u)}` };
}

function ctxOn(over = {}) {
  const ctx = makeDeps({ ...ON, ...over });
  return ctx;
}

async function checkout(ctx: ReturnType<typeof makeDeps>, user: string, itemId: string, quantity = 1, key = `idem-${randomUUID()}`, query = "") {
  const res = await shopCheckout(ctx.deps)(post(`/v1/shop/checkout${query}`, { itemId, quantity, idempotencyKey: key }, await bearer(user)));
  return { status: res.status, body: await res.json() };
}

/** The buyer pays at Stripe; the webhook arrives and the inbox processes it. */
async function pay(ctx: ReturnType<typeof makeDeps>, user: string, orderId: string, opts: { amount?: number; shipping?: typeof SHIP | null; eventId?: string } = {}) {
  const s = [...ctx.stripe.sessions.values()].find((x) => x.shopOrderId === orderId)!;
  const pi = s.paymentIntentId ?? `pi_${randomUUID()}`;
  const amount = opts.amount ?? Number((await db.query("select amount_minor from shop_orders where id = $1", [orderId])).rows[0].amount_minor);
  ctx.stripe.sessions.set(s.id, { ...s, paymentStatus: "paid", status: "complete", userId: user, amountTotal: amount, paymentIntentId: pi, shipping: opts.shipping === undefined ? SHIP : opts.shipping });
  const ev = { id: opts.eventId ?? `evt_${randomUUID()}`, type: "checkout.session.completed", livemode: false, created: 1, data: { object: { id: s.id, payment_status: "paid", metadata: { shop_order_id: orderId } } } };
  const res = await stripeWebhook(ctx.deps)(post("/x", ev, { "stripe-signature": "valid" }));
  await drainBillingInbox(ctx.deps);
  return { pi, sessionId: s.id, duplicate: (await res.json()).duplicate as boolean };
}

async function stripeEvent(ctx: ReturnType<typeof makeDeps>, type: string, object: Record<string, unknown>, id = `evt_${randomUUID()}`) {
  await stripeWebhook(ctx.deps)(post("/x", { id, type, livemode: false, created: 1, data: { object } }, { "stripe-signature": "valid" }));
  await drainBillingInbox(ctx.deps);
}

const order = async (id: string) => (await db.query("select * from shop_orders where id = $1", [id])).rows[0];
const stockLeft = async (item: string) => (await db.query<{ n: number }>("select stock_left as n from shop_items where id = $1", [item])).rows[0]!.n;

describe("shop: flags", () => {
  it("answers 404 feature_disabled while both shop flags are off", async () => {
    const ctx = makeDeps();
    const u = await newUser();
    const list = await listShopItems(ctx.deps)(new Request("https://api.test/v1/shop/items"));
    expect(list.status).toBe(404);
    expect((await list.json()).error.reason).toBe("feature_disabled");
    const item = await goods(1);
    const r = await checkout(ctx, u, item);
    expect(r.status).toBe(404);
    expect(await stockLeft(item)).toBe(1);
  });

  it("goods only: lotteries are neither listed nor sold", async () => {
    const ctx = ctxOn({ shopLotteryEnabled: false });
    const kuji = await lottery([{ rank: "A賞", qty: 2 }]);
    const items = (await (await listShopItems(ctx.deps)(new Request("https://api.test/v1/shop/items"))).json()).items as { id: string }[];
    expect(items.some((i) => i.id === kuji)).toBe(false);
    const r = await checkout(ctx, await newUser(), kuji);
    expect(r.status).toBe(409);
    expect(r.body.error.reason).toBe("not_for_sale");
  });

  it("app: lotteries stay hidden until FEATURE_SHOP_LOTTERY_IN_APP", async () => {
    const ctx = ctxOn({ shopLotteryInAppEnabled: false });
    const kuji = await lottery([{ rank: "A賞", qty: 2 }]);
    const app = (await (await listShopItems(ctx.deps)(new Request("https://api.test/v1/shop/items?client=app&platform=ios"))).json()).items as { id: string }[];
    const web = (await (await listShopItems(ctx.deps)(new Request("https://api.test/v1/shop/items"))).json()).items as { id: string }[];
    expect(app.some((i) => i.id === kuji)).toBe(false);
    expect(web.some((i) => i.id === kuji)).toBe(true);
  });
});

describe("shop: goods with Stripe", () => {
  it("prices come from the server; paying commits the reserved stock and keeps the address", async () => {
    const ctx = ctxOn();
    const u = await newUser();
    const item = await goods(5, 2000, 800);
    const r = await checkout(ctx, u, item, 2);
    expect(r.status).toBe(200);
    expect(await stockLeft(item)).toBe(3); // held while the buyer pays
    const input = ctx.stripe.shopCreated.at(-1)!;
    expect(input).toMatchObject({ unitAmountJpy: 2000, quantity: 2, shippingJpy: 800, collectShipping: true });
    expect(input.expiresAt.getTime() - Date.now()).toBeGreaterThan(30 * 60_000);
    expect(input.submitNote).toContain("返品"); // 特商法 12 条の 6: shown above Stripe's pay button
    expect((await order(r.body.orderId)).amount_minor).toBe("4800");

    await pay(ctx, u, r.body.orderId);
    const o = await order(r.body.orderId);
    expect(o).toMatchObject({ state: "paid", stock_state: "committed", fulfilment: "to_ship", reserved_until: null });
    expect(o.shipping).toEqual(SHIP);
    expect(await stockLeft(item)).toBe(3);

    const view = await (await getShopOrder(ctx.deps)(new Request("https://api.test/x", { headers: await bearer(u) }), r.body.orderId)).json();
    expect(view).toMatchObject({ status: "paid", quantity: 2, amount: 4800, fulfilment: "to_ship", shipTo: { name: "テスト 太郎", postalCode: "100-0001" } });
    // Another user cannot read it.
    expect((await getShopOrder(ctx.deps)(new Request("https://api.test/x", { headers: await bearer(await newUser()) }), r.body.orderId)).status).toBe(404);
  });

  it("rejects a price or an address sent by the client", async () => {
    const ctx = ctxOn();
    const u = await newUser();
    const item = await goods(2);
    const res = await shopCheckout(ctx.deps)(post("/v1/shop/checkout", { itemId: item, quantity: 1, idempotencyKey: `idem-${randomUUID()}`, priceJpy: 1 }, await bearer(u)));
    expect(res.status).toBe(400);
    expect(await stockLeft(item)).toBe(2);
  });

  it("duplicate and repeated webhooks pay once", async () => {
    const ctx = ctxOn();
    const u = await newUser();
    const item = await goods(3);
    const r = await checkout(ctx, u, item);
    const first = await pay(ctx, u, r.body.orderId, { eventId: `evt_dup_${r.body.orderId}` });
    const again = await pay(ctx, u, r.body.orderId, { eventId: `evt_dup_${r.body.orderId}` });
    expect(again.duplicate).toBe(true);
    await pay(ctx, u, r.body.orderId); // a different event for the same session
    expect(first.duplicate).toBe(false);
    expect(await stockLeft(item)).toBe(2);
    const ev = await db.query("select shop_order_id from billing_events where event_id = $1", [`evt_dup_${r.body.orderId}`]);
    expect(ev.rows[0].shop_order_id).toBe(r.body.orderId);
  });

  it("an amount that differs from the order is flagged, not paid", async () => {
    const ctx = ctxOn();
    const u = await newUser();
    const item = await goods(3);
    const r = await checkout(ctx, u, item);
    await pay(ctx, u, r.body.orderId, { amount: 1 });
    const o = await order(r.body.orderId);
    expect(o).toMatchObject({ state: "pending", needs_review: true, review_note: "amount mismatch", fulfilment: "none" });
  });

  it("sold out: nobody can check out more than is left", async () => {
    const ctx = ctxOn();
    const item = await goods(1);
    const a = await checkout(ctx, await newUser(), item);
    expect(a.status).toBe(200);
    const b = await checkout(ctx, await newUser(), item);
    expect(b.status).toBe(409);
    expect(b.body.error.reason).toBe("sold_out");
  });

  it("concurrent checkouts for the last pieces never oversell", async () => {
    const ctx = ctxOn();
    const item = await goods(2);
    const users = await Promise.all(Array.from({ length: 8 }, () => newUser()));
    const results = await Promise.all(users.map((u) => checkout(ctx, u, item)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(2);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.reason === "sold_out")).toBe(true);
    expect(await stockLeft(item)).toBe(0);
  });

  it("the same idempotency key returns the same checkout; another item with it conflicts", async () => {
    const ctx = ctxOn();
    const u = await newUser();
    const item = await goods(5);
    const other = await goods(5);
    const key = `idem-${randomUUID()}`;
    const a = await checkout(ctx, u, item, 1, key);
    const b = await checkout(ctx, u, item, 1, key);
    expect(b.body.orderId).toBe(a.body.orderId);
    expect(b.body.url).toBe(a.body.url);
    expect(await stockLeft(item)).toBe(4);
    expect((await checkout(ctx, u, other, 1, key)).status).toBe(409);
  });

  it("holds at most three open checkouts per account", async () => {
    const ctx = ctxOn();
    const u = await newUser();
    const item = await goods(10);
    for (let i = 0; i < 3; i++) expect((await checkout(ctx, u, item)).status).toBe(200);
    const r = await checkout(ctx, u, item);
    expect(r.status).toBe(409);
    expect(r.body.error.reason).toBe("too_many_open_orders");
  });

  it("an expired session gives the stock back", async () => {
    const ctx = ctxOn();
    const u = await newUser();
    const item = await goods(2);
    const r = await checkout(ctx, u, item);
    await stripeEvent(ctx, "checkout.session.expired", { id: "cs_x", metadata: { shop_order_id: r.body.orderId } });
    expect((await order(r.body.orderId)).state).toBe("canceled");
    expect(await stockLeft(item)).toBe(2);
  });

  it("a Stripe failure releases the stock at once", async () => {
    const ctx = ctxOn();
    const item = await goods(1);
    ctx.stripe.failNextShop = true;
    const r = await checkout(ctx, await newUser(), item);
    expect(r.status).toBe(503);
    expect(await stockLeft(item)).toBe(1);
  });

  it("a lapsed reservation returns to stock; a late payment takes it again, or is flagged oversold", async () => {
    const ctx = ctxOn();
    const item = await goods(1);
    const late = await newUser();
    const r = await checkout(ctx, late, item);
    await db.query("update shop_orders set reserved_until = now() - interval '1 minute' where id = $1", [r.body.orderId]);
    const hk = await shopHousekeeping(ctx.deps, "sandbox");
    expect(hk.released).toBeGreaterThanOrEqual(1);
    expect(await stockLeft(item)).toBe(1);
    // Someone else buys the last piece in the meantime.
    const other = await newUser();
    const r2 = await checkout(ctx, other, item);
    await pay(ctx, other, r2.body.orderId);
    // The first buyer's payment still completes at Stripe.
    await pay(ctx, late, r.body.orderId);
    const o = await order(r.body.orderId);
    expect(o).toMatchObject({ state: "paid", stock_state: "oversold", fulfilment: "hold", needs_review: true });
    const view = await (await getShopOrder(ctx.deps)(new Request("https://api.test/x", { headers: await bearer(late) }), r.body.orderId)).json();
    expect(view.status).toBe("needs_support");
    expect(await stockLeft(item)).toBe(0);
  });

  it("refunds: unshipped goods go back to stock; shipped ones are flagged; never paid again", async () => {
    const ctx = ctxOn();
    const item = await goods(4);
    const u = await newUser();
    const a = await checkout(ctx, u, item, 2);
    const { pi, sessionId } = await pay(ctx, u, a.body.orderId);
    expect(await stockLeft(item)).toBe(2);
    await stripeEvent(ctx, "charge.refunded", { id: "ch", payment_intent: pi, refunded: true, amount: 4800, amount_refunded: 4800 });
    expect(await order(a.body.orderId)).toMatchObject({ state: "refunded", fulfilment: "canceled", stock_state: "returned" });
    expect(await stockLeft(item)).toBe(4);
    // The same refund again, and the paid event replayed after it: nothing changes.
    await stripeEvent(ctx, "charge.refunded", { id: "ch", payment_intent: pi, refunded: true, amount: 4800, amount_refunded: 4800 });
    await stripeEvent(ctx, "checkout.session.completed", { id: sessionId, payment_status: "paid", metadata: { shop_order_id: a.body.orderId } });
    expect((await order(a.body.orderId)).state).toBe("refunded");
    expect(await stockLeft(item)).toBe(4);

    const b = await checkout(ctx, u, item);
    const paidB = await pay(ctx, u, b.body.orderId);
    const api = adminApi({ db, verifyJwt: ctx.deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store: createFileStore({ root: "/tmp", baseUrl: "https://s.test", secret: "s" }) });
    const ship = await api(new Request(`https://api.test/v1/admin/shop/orders/${b.body.orderId}/ship`, {
      method: "POST", headers: { authorization: `Bearer ${await tokenFor(SUPPORT, { aal: "aal2" })}`, "content-type": "application/json" }, body: JSON.stringify({ note: "テスト便 0000" }),
    }), ["shop", "orders", b.body.orderId, "ship"]);
    expect(ship.status).toBe(200);
    await stripeEvent(ctx, "charge.refunded", { id: "ch2", payment_intent: paidB.pi, refunded: true, amount: 2800, amount_refunded: 2800 });
    expect(await order(b.body.orderId)).toMatchObject({ state: "refunded", fulfilment: "shipped", needs_review: true, stock_state: "committed" });
    expect(await stockLeft(item)).toBe(3);
  });

  it("a refund that arrives before the payment is retried, then applied", async () => {
    const ctx = ctxOn();
    const item = await goods(2);
    const u = await newUser();
    const r = await checkout(ctx, u, item);
    const pi = `pi_early_${randomUUID()}`;
    const refundId = `evt_early_${randomUUID()}`;
    await stripeEvent(ctx, "charge.refunded", { id: "ch", payment_intent: pi, refunded: true, amount: 2800, amount_refunded: 2800 }, refundId);
    expect((await db.query("select status from billing_events where event_id = $1", [refundId])).rows[0].status).toBe("retry");
    const s = [...ctx.stripe.sessions.values()].find((x) => x.shopOrderId === r.body.orderId)!;
    ctx.stripe.sessions.set(s.id, { ...s, paymentIntentId: pi });
    await pay(ctx, u, r.body.orderId);
    await db.query("update billing_events set next_attempt_at = now() where event_id = $1", [refundId]);
    await drainBillingInbox(ctx.deps);
    expect((await order(r.body.orderId)).state).toBe("refunded");
    expect(await stockLeft(item)).toBe(2);
  });

  it("published items keep price and kind", async () => {
    const item = await goods(1, 2000);
    const row = (await db.query("select slug from shop_items where id = $1", [item])).rows[0];
    await expect(db.query(
      "select public.admin_save_shop_item($1,$2,$3,'goods',null,'t','','',null,null,1000,800,5,'',null,null)", [EDITOR, item, row.slug],
    )).rejects.toThrow(/conflict/);
  });
});

describe("shop: box lotteries", () => {
  it("draws from what is left: a prize that ran out is never drawn", async () => {
    const ctx = ctxOn();
    const kuji = await lottery([{ rank: "A賞", qty: 1 }, { rank: "B賞", qty: 5 }]);
    expect((await db.query("select stock_total from shop_items where id = $1", [kuji])).rows[0].stock_total).toBe(6);
    const draws: string[] = [];
    for (const q of [2, 3, 1]) {
      const u = await newUser();
      const r = await checkout(ctx, u, kuji, q);
      expect(r.status).toBe(200);
      expect(ctx.stripe.shopCreated.at(-1)!.collectShipping).toBe(true);
      expect(ctx.stripe.shopCreated.at(-1)!.submitNote).toContain("引き直し");
      await pay(ctx, u, r.body.orderId);
      const view = await (await getShopOrder(ctx.deps)(new Request("https://api.test/x", { headers: await bearer(u) }), r.body.orderId)).json();
      expect(view.draws).toHaveLength(q);
      draws.push(...view.draws.map((d: { rankLabel: string }) => d.rankLabel));
      expect((await order(r.body.orderId)).fulfilment).toBe("to_ship");
    }
    expect(draws.filter((d) => d === "A賞")).toHaveLength(1);
    expect(draws.filter((d) => d === "B賞")).toHaveLength(5);
    const left = (await db.query("select sum(quantity_left)::int n from lottery_prizes where item_id = $1", [kuji])).rows[0].n;
    expect(left).toBe(0);
    const item = (await (await listShopItems(ctx.deps)(new Request("https://api.test/v1/shop/items"))).json()).items.find((i: { id: string }) => i.id === kuji);
    expect(item.status).toBe("sold_out");
  });

  it("box counts: open checkouts keep their draws in the box until they lapse", async () => {
    const ctx = ctxOn();
    const kuji = await lottery([{ rank: "A賞", qty: 2 }]);
    const r = await checkout(ctx, await newUser(), kuji, 2);
    expect(r.status).toBe(200);
    expect((await checkout(ctx, await newUser(), kuji, 1)).body.error.reason).toBe("sold_out");
    await db.query("update shop_orders set reserved_until = now() - interval '1 minute' where id = $1", [r.body.orderId]);
    await shopHousekeeping(ctx.deps, "sandbox");
    expect((await checkout(ctx, await newUser(), kuji, 1)).status).toBe(200);
  });

  it("a refund revokes the draws; prizes do not go back into the box", async () => {
    const ctx = ctxOn();
    const kuji = await lottery([{ rank: "A賞", qty: 3 }]);
    const u = await newUser();
    const r = await checkout(ctx, u, kuji, 2);
    const { pi } = await pay(ctx, u, r.body.orderId);
    await stripeEvent(ctx, "charge.dispute.closed", { id: "dp", payment_intent: pi, status: "lost" });
    const o = await order(r.body.orderId);
    expect(o).toMatchObject({ state: "revoked", fulfilment: "canceled" });
    const d = await db.query("select count(*) filter (where revoked_at is not null)::int as revoked from lottery_draws where order_id = $1", [r.body.orderId]);
    expect(d.rows[0].revoked).toBe(2);
    expect((await db.query("select quantity_left from lottery_prizes where item_id = $1", [kuji])).rows[0].quantity_left).toBe(1);
    expect(await stockLeft(kuji)).toBe(1);
  });

  it("prizes are fixed once published; publishing needs rules and prizes", async () => {
    const kuji = await lottery([{ rank: "A賞", qty: 1 }]);
    await expect(db.query("select public.admin_save_lottery_prize($1,null,$2,2,'B賞','t','',1,null)", [EDITOR, kuji])).rejects.toThrow(/fixed once/);
    const empty = (await db.query<{ id: string }>(
      "select public.admin_save_shop_item($1,null,$2,'lottery','physical','空のくじ','','',null,null,700,600,10,'',null,null) as id", [EDITOR, slug("empty")],
    )).rows[0]!.id;
    await db.query("update shop_items set image_url = $2, image_approved = true where id = $1", [empty, IMG]);
    await expect(db.query("select public.admin_publish_shop_item($1,$2)", [ADMIN, empty])).rejects.toThrow(/not_ready/);
    await expect(db.query("select public.admin_publish_shop_item($1,$2)", [EDITOR, empty])).rejects.toThrow(/forbidden/);
  });

  it("draws use the server's random source (both prizes come up over many boxes)", async () => {
    const counts = { A: 0, B: 0 };
    for (let i = 0; i < 40; i++) {
      const r = (await db.query<{ n: number }>("select public.shop_random_below(2) as n")).rows[0]!.n;
      counts[Number(r) === 0 ? "A" : "B"]++;
    }
    expect(counts.A).toBeGreaterThan(0);
    expect(counts.B).toBeGreaterThan(0);
  });
});

describe("shop: last-one prize (B38)", () => {
  const view = async (ctx: ReturnType<typeof makeDeps>, u: string, orderId: string) =>
    (await getShopOrder(ctx.deps)(new Request("https://api.test/x", { headers: await bearer(u) }), orderId)).json();
  const lastOneLeft = async (kuji: string) =>
    (await db.query<{ n: number }>("select quantity_left as n from lottery_prizes where item_id = $1 and last_one", [kuji])).rows[0]!.n;

  it("is not in the box; the payment that empties the box gets it, once, on top of its draws", async () => {
    const ctx = ctxOn();
    const kuji = await lottery([{ rank: "A賞", qty: 2 }, { rank: "B賞", qty: 1 }, { rank: "ラストワン", qty: 1, lastOne: true }]);
    expect((await db.query("select stock_total from shop_items where id = $1", [kuji])).rows[0].stock_total).toBe(3);
    const item = (await (await listShopItems(ctx.deps)(new Request("https://api.test/v1/shop/items"))).json()).items.find((i: { id: string }) => i.id === kuji);
    expect(item.stockLeft).toBe(3);
    expect(item.prizes.find((p: { lastOne: boolean }) => p.lastOne)).toMatchObject({ rankLabel: "ラストワン", quantityLeft: 1 });

    const [u1, u2] = [await newUser(), await newUser()];
    const c1 = await checkout(ctx, u1, kuji, 2);
    const c2 = await checkout(ctx, u2, kuji, 1);
    // The box is fully reserved, but the last-one prize goes with the draw, not the checkout.
    await pay(ctx, u2, c2.body.orderId);
    expect((await view(ctx, u2, c2.body.orderId)).draws).toHaveLength(1);
    expect(await lastOneLeft(kuji)).toBe(1);
    await pay(ctx, u1, c1.body.orderId);
    const v1 = await view(ctx, u1, c1.body.orderId);
    expect(v1.draws).toHaveLength(3);
    expect(v1.draws.map((d: { lastOne: boolean }) => d.lastOne)).toEqual([false, false, true]);
    expect(v1.draws[2]).toMatchObject({ seq: 3, rankLabel: "ラストワン" });
    expect(v1.draws.slice(0, 2).every((d: { rankLabel: string }) => d.rankLabel !== "ラストワン")).toBe(true);
    expect(await lastOneLeft(kuji)).toBe(0);

    // A repeated webhook draws nothing more.
    await pay(ctx, u1, c1.body.orderId, { eventId: `evt_${randomUUID()}` });
    const n = await db.query("select count(*)::int n from lottery_draws d join lottery_prizes lp on lp.id = d.prize_id where lp.item_id = $1 and lp.last_one", [kuji]);
    expect(n.rows[0].n).toBe(1);
    expect((await view(ctx, u1, c1.body.orderId)).draws).toHaveLength(3);
    expect((await view(ctx, u2, c2.body.orderId)).draws.some((d: { lastOne: boolean }) => d.lastOne)).toBe(false);
  });

  it("one order of the whole box gets it too, even at the 50-draw maximum", async () => {
    const ctx = ctxOn();
    const kuji = await lottery([{ rank: "A賞", qty: 50 }, { rank: "ラストワン", qty: 1, lastOne: true }]);
    await db.query("update shop_items set max_per_order = 50 where id = $1", [kuji]);
    const u = await newUser();
    const c = await checkout(ctx, u, kuji, 50);
    expect(c.status).toBe(200);
    await pay(ctx, u, c.body.orderId);
    const v = await view(ctx, u, c.body.orderId);
    expect(v.draws).toHaveLength(51);
    expect(v.draws.at(-1)).toMatchObject({ seq: 51, lastOne: true });
    expect(v.amount).toBe(700 * 50 + 600);
  });

  it("a refund revokes it with the order's draws; it never goes back to anyone", async () => {
    const ctx = ctxOn();
    const kuji = await lottery([{ rank: "A賞", qty: 1 }, { rank: "ラストワン", qty: 1, lastOne: true }]);
    const u = await newUser();
    const c = await checkout(ctx, u, kuji, 1);
    const { pi } = await pay(ctx, u, c.body.orderId);
    await stripeEvent(ctx, "charge.refunded", { id: "ch", payment_intent: pi, amount: 1300, amount_refunded: 1300, refunded: true });
    const d = await db.query("select count(*) filter (where revoked_at is not null)::int revoked, count(*)::int n from lottery_draws where order_id = $1", [c.body.orderId]);
    expect(d.rows[0]).toEqual({ revoked: 2, n: 2 });
    expect(await lastOneLeft(kuji)).toBe(0);
    expect((await checkout(ctx, await newUser(), kuji, 1)).body.error.reason).toBe("sold_out");
  });

  it("a box that never empties gives nobody the last-one prize", async () => {
    const ctx = ctxOn();
    const kuji = await lottery([{ rank: "A賞", qty: 3 }, { rank: "ラストワン", qty: 1, lastOne: true }]);
    const u = await newUser();
    const c = await checkout(ctx, u, kuji, 2);
    await pay(ctx, u, c.body.orderId);
    await db.query("select public.admin_close_shop_item($1,$2)", [EDITOR, kuji]);
    expect((await view(ctx, u, c.body.orderId)).draws).toHaveLength(2);
    expect(await lastOneLeft(kuji)).toBe(1);
  });

  it("CMS: a single prize, one per lottery, never a lottery of its own; audited", async () => {
    const draft = (await db.query<{ id: string }>(
      "select public.admin_save_shop_item($1,null,$2,'lottery','physical','ラストワンのくじ','','ルール',null,null,700,600,10,'',null,null) as id", [EDITOR, slug("lo")],
    )).rows[0]!.id;
    await db.query("update shop_items set image_url = $2, image_approved = true where id = $1", [draft, IMG]);
    const save = (pos: number, qty: number, lastOne: boolean) =>
      db.query("select public.admin_save_lottery_prize($1,null,$2,$3,'L','t','',$4,null,$5)", [EDITOR, draft, pos, qty, lastOne]);
    await expect(save(1, 2, true)).rejects.toThrow(/invalid_input/);
    await save(1, 1, true);
    await expect(save(2, 1, true)).rejects.toThrow(/already has a last-one/);
    await expect(db.query("select public.admin_publish_shop_item($1,$2)", [ADMIN, draft])).rejects.toThrow(/not_ready: a lottery needs prizes/);
    await save(2, 4, false);
    await db.query("select public.admin_publish_shop_item($1,$2)", [ADMIN, draft]);
    expect((await db.query("select stock_total from shop_items where id = $1", [draft])).rows[0].stock_total).toBe(4);
    const audit = await db.query("select detail from audit_logs where action = 'shop.prize_save' and detail->>'item' = $1 and (detail->>'lastOne')::boolean", [draft]);
    expect(audit.rows).toHaveLength(1);

    // Through the CMS API.
    const ctx = ctxOn();
    const api = adminApi({ db, verifyJwt: ctx.deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store: createFileStore({ root: "/tmp", baseUrl: "https://s.test", secret: "s" }), shopEnabled: true });
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await api(new Request(`https://api.test/v1/admin/${path}`, {
        method, headers: { authorization: `Bearer ${await tokenFor(EDITOR, { aal: "aal2" })}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
      }), path.split("/"));
      return { status: res.status, body: await res.json() };
    };
    const created = await call("POST", "shop/items", {
      slug: slug("cmslo"), kind: "lottery", lotteryMode: "physical", title: "CMSくじ", description: "", notes: "ルール", castId: null, productId: null,
      priceJpy: 700, shippingJpy: 600, maxPerOrder: 10, shipsNote: "", saleStartsAt: null, saleEndsAt: null,
    });
    const prize = { position: 1, rankLabel: "ラストワン", title: "t", description: "", bonusId: null };
    expect((await call("POST", `shop/items/${created.body.id}/prizes`, { ...prize, quantity: 2, lastOne: true })).status).toBe(400);
    expect((await call("POST", `shop/items/${created.body.id}/prizes`, { ...prize, quantity: 1, lastOne: true })).status).toBe(201);
    expect((await call("POST", `shop/items/${created.body.id}/prizes`, { ...prize, position: 2, quantity: 1, lastOne: true })).status).toBe(409);
    const got = await call("GET", `shop/items/${created.body.id}`);
    expect(got.body.prizes).toEqual([expect.objectContaining({ lastOne: true, quantityTotal: 1 })]);
  });
});

describe("shop: digital lotteries in the app (store consumables)", () => {
  async function digital() {
    const { product, bonus } = await digitalPrizeProduct();
    const kuji = await lottery([{ rank: "A賞", qty: 3, bonus }], "digital", product);
    const sku = `jp.example.audio.kuji_${randomUUID().slice(0, 8)}`;
    await db.query("select public.admin_set_shop_sku($1,$2,'apple',$3,'any',1,true)", [ADMIN, kuji, sku]);
    return { product, bonus, kuji, sku };
  }

  it("reserve → store purchase verified by RevenueCat → drawn once; prizes open; refund closes them", async () => {
    const ctx = ctxOn();
    const { product, bonus, kuji, sku } = await digital();
    const u = await newUser();
    const listed = (await (await listShopItems(ctx.deps)(new Request("https://api.test/v1/shop/items?client=app&platform=ios"))).json()).items.find((i: { id: string }) => i.id === kuji);
    expect(listed.storeSkus).toEqual([{ sku, draws: 1 }]);
    const web = (await (await listShopItems(ctx.deps)(new Request("https://api.test/v1/shop/items"))).json()).items.find((i: { id: string }) => i.id === kuji);
    expect(web.storeSkus).toEqual([]);

    const res = await shopReserve(ctx.deps)(post("/v1/shop/reserve", { itemId: kuji, platform: "ios", sku, idempotencyKey: `idem-${randomUUID()}` }, await bearer(u)));
    expect(res.status).toBe(201);
    const { orderId } = await res.json();
    expect(await stockLeft(kuji)).toBe(2);

    // The webhook alone is not evidence: RevenueCat's REST API does not know the transaction yet.
    const tx = `tx-kuji-${randomUUID()}`;
    await revenueCatWebhook(ctx.deps)(post("/x", rcEvent({ id: `rc-${tx}`, app_user_id: u, product_id: sku, transaction_id: tx, price_in_purchased_currency: 700 }), AUTH_RC));
    await drainBillingInbox(ctx.deps);
    expect((await order(orderId)).state).toBe("pending");

    ctx.revenueCat.add(u, { transactionId: tx, productId: sku, provider: "apple", environment: "sandbox" });
    await db.query("update billing_events set next_attempt_at = now() where event_id = $1", [`rc-${tx}`]);
    await drainBillingInbox(ctx.deps);
    expect(await order(orderId)).toMatchObject({ state: "paid", external_tx_id: tx, stock_state: "committed", fulfilment: "none" });
    // Sync and a replayed event do not draw again.
    await syncRevenueCat(ctx.deps, u, "sandbox");
    await revenueCatWebhook(ctx.deps)(post("/x", rcEvent({ id: `rc2-${tx}`, app_user_id: u, product_id: sku, transaction_id: tx }), AUTH_RC));
    await drainBillingInbox(ctx.deps);
    expect((await db.query("select count(*)::int n from lottery_draws where order_id = $1", [orderId])).rows[0].n).toBe(1);
    expect((await db.query("select public.has_prize_access($1,$2,'sandbox') ok", [u, bonus])).rows[0].ok).toBe(true);

    const prizes = await (await listShopPrizes(ctx.deps)(new Request("https://api.test/v1/shop/prizes", { headers: await bearer(u) }))).json();
    expect(prizes.prizes).toHaveLength(1);
    expect(prizes.prizes[0]).toMatchObject({ rankLabel: "A賞", count: 1, bonus: { id: bonus, kind: "audio", available: true, saveable: false } });
    expect(prizes.prizes[0].bonus.media.url).toMatch(/^https:\/\/media\.test\/m\//);

    // Product buyers never get the lottery-only item.
    expect(await loadBonusTeasers(db, product)).toEqual([]);
    expect((await db.query("select released_at is not null as r from bonus_items where id = $1", [bonus])).rows[0].r).toBe(true);

    await revenueCatWebhook(ctx.deps)(post("/x", rcEvent({ id: `rcr-${tx}`, type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT", app_user_id: u, product_id: sku, transaction_id: tx }), AUTH_RC));
    await drainBillingInbox(ctx.deps);
    expect((await order(orderId)).state).toBe("refunded");
    const after = await (await listShopPrizes(ctx.deps)(new Request("https://api.test/v1/shop/prizes", { headers: await bearer(u) }))).json();
    expect(after.prizes).toEqual([]);
    // A later sync never pays it again.
    await syncRevenueCat(ctx.deps, u, "sandbox");
    expect((await order(orderId)).state).toBe("refunded");
  });

  it("a store purchase without a reservation still takes stock (or is flagged when the box is empty)", async () => {
    const ctx = ctxOn();
    const { kuji, sku } = await digital();
    const u = await newUser();
    const txs = [1, 2, 3, 4].map(() => `tx-nores-${randomUUID()}`);
    for (const tx of txs) ctx.revenueCat.add(u, { transactionId: tx, productId: sku, provider: "apple", environment: "sandbox" });
    await syncRevenueCat(ctx.deps, u, "sandbox");
    const rows = (await db.query("select state, stock_state from shop_orders where external_tx_id = any($1) order by stock_state", [txs])).rows;
    expect(rows.filter((r) => r.stock_state === "committed")).toHaveLength(3);
    expect(rows.filter((r) => r.stock_state === "oversold")).toHaveLength(1);
    expect(await stockLeft(kuji)).toBe(0);
  });

  it("the app cannot buy a digital lottery with Stripe, nor reserve a physical one in the store", async () => {
    const ctx = ctxOn();
    const { kuji } = await digital();
    const r = await checkout(ctx, await newUser(), kuji, 1, `idem-${randomUUID()}`, "?client=app&platform=ios");
    expect(r.status).toBe(409);
    const physical = await lottery([{ rank: "A賞", qty: 2 }]);
    const res = await shopReserve(ctx.deps)(post("/v1/shop/reserve", { itemId: physical, platform: "ios", sku: "jp.example.audio.none", idempotencyKey: `idem-${randomUUID()}` }, await bearer(await newUser())));
    expect(res.status).toBe(409);
  });

  it("lottery-only bonuses are left out of the product's wallpapers and offline license", async () => {
    const { product } = await digitalPrizeProduct();
    expect((await db.query("select public.bonus_wallpapers_visible($1) v", [product])).rows[0].v).toBe(false);
    await expect(db.query("select * from public.issue_bonus_license($1,$2,'dev-1','sandbox', interval '7 days')", [await newUser(), product])).rejects.toThrow(/forbidden|not_ready/);
  });
});

describe("shop: wallpaper prizes carry the winner's purchase code (B39)", () => {
  /** A reviewed, ready lottery-only wallpaper of a fresh product. */
  async function wallpaperPrize() {
    const product = randomUUID();
    await db.query("insert into products(id, slug, title, cast_id, kind, price_jpy, status) values ($1,$2,'くじ壁紙テスト',$3,'story',1200,'draft')", [product, slug("kw"), CAST]);
    const bonus = randomUUID();
    await db.query(
      `insert into bonus_items(id, product_id, kind, position, title, description, rights_ref, master_key, master_bytes, master_sha256, state,
                               media_key, thumb_key, media_bytes, width, height, uploaded_by, approved, reviewed_by, reviewed_at, lottery_only)
       values ($1,$2,'wallpaper',1,'景品壁紙','テスト用の合成画像','TEST-ONLY',$3,1000,$4,'ready',$5,$6,500,1080,1920,$7,true,$8,now(),true)`,
      [bonus, product, `bonus-masters/${product}/${bonus}.png`, "b".repeat(64), `bonuses/${product}/${bonus}/wallpaper.jpg`, `bonuses/${product}/${bonus}/thumb.jpg`, EDITOR, ADMIN],
    );
    const kuji = await lottery([{ rank: "A賞", qty: 5, bonus }], "digital", product);
    return { product, bonus, kuji };
  }
  /** What the media worker reports after writing the copy (the file itself is the worker's test). */
  async function workerMakes(orderId: string) {
    const job = (await db.query("select id from media_jobs where shop_order_id = $1 and kind = 'shop_mark' and state = 'queued'", [orderId])).rows[0];
    if (!job) return 0;
    await db.query("update media_jobs set state = 'processing', attempts = attempts + 1 where id = $1", [job.id]);
    const { code } = (await db.query("select code from shop_marks where order_id = $1", [orderId])).rows[0];
    const ws = (await db.query("select bonus_id, product_id from shop_order_wallpapers($1)", [orderId])).rows;
    await db.query("select finish_media_job($1, (select attempts from media_jobs where id = $1), true, null, $2)", [
      job.id, JSON.stringify({ code, copies: ws.map((w) => ({ bonusId: w.bonus_id, viewKey: `bonuses/${w.product_id}/${w.bonus_id}/s/${orderId}.jpg` })) }),
    ]);
    return ws.length;
  }
  const prizesOf = async (ctx: ReturnType<typeof makeDeps>, u: string) =>
    (await listShopPrizes(ctx.deps)(new Request("https://api.test/v1/shop/prizes", { headers: await bearer(u) }))).json();

  it("preparing until the copy is made; each winner gets only their own copy; a refund removes it", async () => {
    const ctx = ctxOn();
    const { product, bonus, kuji } = await wallpaperPrize();
    const [u1, u2] = [await newUser(), await newUser()];
    const orders: string[] = [];
    for (const u of [u1, u2]) {
      const r = await checkout(ctx, u, kuji, 2);
      expect(r.status).toBe(200);
      await pay(ctx, u, r.body.orderId, { shipping: null });
      expect((await order(r.body.orderId)).state).toBe("paid");
      orders.push(r.body.orderId);
    }
    // Paid with a wallpaper won → the code and the copy job exist at once.
    const marks = (await db.query("select order_id, code, state from shop_marks where order_id = any($1)", [orders])).rows;
    expect(marks.map((m) => m.state)).toEqual(["queued", "queued"]);

    const before = await prizesOf(ctx, u1);
    expect(before.status).toBe("preparing");
    expect(before.prizes[0]).toMatchObject({ count: 2, bonus: { id: bonus, kind: "wallpaper", saveable: true, media: null, bytes: null } });

    for (const o of orders) expect(await workerMakes(o)).toBe(1);
    for (const [i, u] of [u1, u2].entries()) {
      const r = await prizesOf(ctx, u);
      expect(r.status).toBe("ready");
      const t = await verifyMediaTicket(r.prizes[0].bonus.media.stream.headers.authorization.replace("Bearer ", ""), ctx.deps.mediaTicketSecret);
      expect(t.ok && t.payload).toMatchObject({ sub: u, trk: bonus, ast: kuji, pur: "bonus", key: `bonuses/${product}/${bonus}/s/${orders[i]}.jpg` });
    }

    // The worker cannot slip in a copy of another order or a wallpaper the order did not win.
    await db.query("insert into media_jobs(shop_order_id, kind, state, attempts) values ($1,'shop_mark','processing',1) on conflict (shop_order_id, kind) where shop_order_id is not null do update set state = 'processing', attempts = 1", [orders[0]]);
    const job = (await db.query("select id from media_jobs where shop_order_id = $1 and kind = 'shop_mark'", [orders[0]])).rows[0].id;
    const code0 = marks.find((m) => m.order_id === orders[0]).code;
    await expect(db.query("select finish_media_job($1,1,true,null,$2)", [job, JSON.stringify({ code: code0, copies: [{ bonusId: bonus, viewKey: `bonuses/${product}/${bonus}/s/${orders[1]}.jpg` }] })])).rejects.toThrow(/unexpected copy/);
    await expect(db.query("select finish_media_job($1,1,true,null,$2)", [job, JSON.stringify({ code: code0, copies: [{ bonusId: randomUUID(), viewKey: "bonuses/x/y/s/z.jpg" }] })])).rejects.toThrow(/unexpected copy/);
    await db.query("update media_jobs set state = 'ready' where id = $1", [job]);

    // Full refund of u1's order: draws revoked, the purge is queued, the prize list is empty.
    const pi = (await order(orders[0]!)).external_tx_id;
    expect((await db.query("select outcome from apply_shop_refund('stripe','sandbox',$1,'full','test')", [pi])).rows[0].outcome).toBe("refunded");
    expect((await db.query("select state from media_jobs where shop_order_id = $1 and kind = 'shop_mark_purge'", [orders[0]])).rows[0].state).toBe("queued");
    expect((await prizesOf(ctx, u1)).prizes).toEqual([]);
    expect((await prizesOf(ctx, u2)).status).toBe("ready");

    // Support finds the order from a code read off a leaked wallpaper, whatever its fulfilment state.
    const api = adminApi({ db, verifyJwt: ctx.deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store: createFileStore({ root: "/tmp", baseUrl: "https://s.test", secret: "s" }), shopEnabled: true });
    const find = async (user: string, code: string) => {
      const res = await api(new Request(`https://api.test/v1/admin/shop/orders?code=${encodeURIComponent(code)}`, {
        headers: { authorization: `Bearer ${await tokenFor(user, { aal: "aal2" })}` },
      }), ["shop", "orders"]);
      return { status: res.status, body: await res.json() };
    };
    const code1 = marks.find((m) => m.order_id === orders[1]).code as string;
    const shown = `${code1.slice(0, 4)}-${code1.slice(4)}`;
    const hit = await find(SUPPORT, shown.toLowerCase());
    expect(hit.status).toBe(200);
    expect(hit.body.orders.map((o: { id: string }) => o.id)).toEqual([orders[1]]);
    expect(hit.body.orders[0].purchaseCode).toBe(shown);
    expect((await find(SUPPORT, "ZZZZ-ZZZZ")).body.orders).toEqual([]);
    expect((await find(SUPPORT, "not-a-code")).status).toBe(400);
    expect((await find(EDITOR, shown)).status).toBe(403);
  });
});

describe("shop: voice / video prizes kept offline in the app (B43)", () => {
  async function prizeLicense(ctx: ReturnType<typeof makeDeps>, u: string | null, item: string, deviceId = "device-kj-0001") {
    const headers = u ? await bearer(u) : {};
    const res = await shopPrizeLicense(ctx.deps)(post(`/v1/shop/items/${item}/prizes/license`, { deviceId }, headers), item);
    return { status: res.status, body: await res.json() };
  }
  const live = async (u: string, item: string) =>
    Number((await db.query("select count(*) from bonus_licenses where user_id = $1 and item_id = $2 and revoked_at is null", [u, item])).rows[0].count);
  async function won(ctx: ReturnType<typeof makeDeps>, u: string, kuji: string) {
    const r = await checkout(ctx, u, kuji, 1);
    expect(r.status).toBe(200);
    await pay(ctx, u, r.body.orderId, { shipping: null });
    expect((await order(r.body.orderId)).state).toBe("paid");
    return r.body.orderId as string;
  }

  it("only winners who still hold a voice / video prize; bound to user, device and lottery; refunds revoke", async () => {
    const ctx = ctxOn();
    const { bonus } = await digitalPrizeProduct();
    const kuji = await lottery([{ rank: "A賞", qty: 5, bonus }], "digital", (await db.query("select product_id from bonus_items where id = $1", [bonus])).rows[0].product_id);
    const u = await newUser();

    const off = await shopPrizeLicense(makeDeps({ ...ON, bonusEnabled: false }).deps)(post(`/v1/shop/items/${kuji}/prizes/license`, { deviceId: "device-kj-0001" }, await bearer(u)), kuji);
    expect(off.status).toBe(404);
    expect((await prizeLicense(ctx, null, kuji)).status).toBe(401);
    expect((await prizeLicense(ctx, u, kuji)).status).toBe(403); // not won
    expect((await prizeLicense(ctx, u, randomUUID())).status).toBe(403);
    expect((await prizeLicense(ctx, u, "not-a-uuid")).status).toBe(404);
    expect((await prizeLicense(ctx, u, kuji, "short")).status).toBe(400);

    const o1 = await won(ctx, u, kuji);
    const o2 = await won(ctx, u, kuji);
    const ok = await prizeLicense(ctx, u, kuji);
    expect(ok.status).toBe(200);
    const pub = publicKeyFromSecret(ctx.deps.licenseSigningKey);
    const lctx = { userId: u, deviceId: "device-kj-0001", nowMs: Date.now(), highWaterMs: 0, itemId: kuji };
    expect(evaluatePrizeLicense(ok.body.license, pub, lctx)).toMatchObject({ ok: true, payload: { sub: u, lot: kuji, env: "sandbox" } });
    expect(evaluatePrizeLicense(ok.body.license, pub, { ...lctx, itemId: randomUUID() })).toEqual({ ok: false, reason: "wrong_lottery" });
    // Renewal on the same device replaces the license; another user's draw gives nothing.
    expect((await prizeLicense(ctx, u, kuji)).status).toBe(200);
    expect(await live(u, kuji)).toBe(1);
    expect((await prizeLicense(ctx, await newUser(), kuji)).status).toBe(403);

    // Refunding one of two winning orders keeps the license (the other still holds the prize).
    const pi1 = (await order(o1)).external_tx_id;
    expect((await db.query("select outcome from apply_shop_refund('stripe','sandbox',$1,'full','test')", [pi1])).rows[0].outcome).toBe("refunded");
    expect(await live(u, kuji)).toBe(1);
    // The last one closes it; renewal is refused and a replayed refund never re-opens anything.
    const pi2 = (await order(o2)).external_tx_id;
    await db.query("select apply_shop_refund('stripe','sandbox',$1,'full','test')", [pi2]);
    expect(await live(u, kuji)).toBe(0);
    expect((await prizeLicense(ctx, u, kuji)).status).toBe(403);
    await db.query("select apply_shop_refund('stripe','sandbox',$1,'full','test')", [pi2]);
    expect((await order(o2)).state).toBe("refunded");
    expect(await live(u, kuji)).toBe(0);
  });

  it("a blocked voice prize has nothing to keep offline; devices count with every other license", async () => {
    const ctx = ctxOn();
    const { bonus, product } = await digitalPrizeProduct();
    const kuji = await lottery([{ rank: "A賞", qty: 5, bonus }], "digital", product);
    const u = await newUser();
    await won(ctx, u, kuji);
    await db.query("update bonus_items set blocked = true, blocked_reason = 'テスト' where id = $1", [bonus]);
    const blocked = await prizeLicense(ctx, u, kuji);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.reason).toBe("not_ready");
    await db.query("update bonus_items set blocked = false, blocked_reason = null where id = $1", [bonus]);

    // Five other devices already hold a license (any kind): the sixth is refused.
    for (let i = 0; i < 5; i++) {
      await db.query("insert into bonus_licenses(user_id, item_id, device_id, environment, expires_at) values ($1,$2,$3,'sandbox', now() + interval '7 days')", [u, kuji, `device-other-${i}0`]);
    }
    const sixth = await prizeLicense(ctx, u, kuji, "device-kj-0006");
    expect(sixth.status).toBe(409);
    expect(sixth.body.error.reason).toBe("device_limit");
    // One of the five renews fine.
    expect((await prizeLicense(ctx, u, kuji, "device-other-00")).status).toBe(200);
    // A license row is for a product or a lottery, never both or neither.
    await expect(db.query("insert into bonus_licenses(user_id, product_id, item_id, device_id, environment, expires_at) values ($1,$2,$3,'device-x-0001','sandbox', now() + interval '1 day')", [u, product, kuji])).rejects.toThrow(/bonus_licenses_one_scope/);
  });
});

describe("shop: lotteries and minors (B37)", () => {
  const jst = () => { const d = new Date(Date.now() + 9 * 3600_000); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 }; };
  const yearsAgo = (n: number) => { const { y, m } = jst(); return `${y - n}-${String(m).padStart(2, "0")}`; };
  async function buyer(birth: string | null) {
    const u = await newAccount();
    if (birth) await db.query("select public.declare_birth_month($1, $2::date)", [u, `${birth}-01`]);
    return u;
  }
  const status = async (ctx: ReturnType<typeof makeDeps>, u: string) =>
    (await shopBuyer(ctx.deps)(new Request("https://api.test/v1/shop/buyer", { headers: await bearer(u) }))).json();
  const declare = async (ctx: ReturnType<typeof makeDeps>, u: string, birthMonth: string) => {
    const res = await shopBuyer(ctx.deps)(new Request("https://api.test/v1/shop/buyer", {
      method: "PUT", headers: { ...(await bearer(u)), "content-type": "application/json" }, body: JSON.stringify({ birthMonth }),
    }));
    return { status: res.status, body: await res.json() };
  };
  async function digitalKuji() {
    const { product, bonus } = await digitalPrizeProduct();
    return lottery([{ rank: "A賞", qty: 100, bonus }], "digital", product); // 700 yen a draw, no shipping
  }

  it("a lottery needs the birth month first; it is declared once; goods do not need it", async () => {
    const ctx = ctxOn();
    const kuji = await digitalKuji();
    const u = await buyer(null);
    const none = await checkout(ctx, u, kuji, 1);
    expect(none.status).toBe(409);
    expect(none.body.error.reason).toBe("age_required");
    expect((await checkout(ctx, u, await goods(2), 1)).status).toBe(200);
    expect(await status(ctx, u)).toEqual({ birthMonth: null, minor: false, monthlyLimitJpy: null, spentThisMonthJpy: 0, remainingJpy: null });

    const { y, m } = jst();
    const future = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
    expect((await declare(ctx, u, future)).status).toBe(400);
    expect((await declare(ctx, u, "1990-13")).status).toBe(400);
    expect((await declare(ctx, u, "1990-04")).status).toBe(200);
    expect((await declare(ctx, u, "1990-04")).status).toBe(200); // the same month again is fine
    const changed = await declare(ctx, u, "2012-04");
    expect(changed.status).toBe(409);
    expect(changed.body.error.reason).toBe("age_locked");
    expect((await status(ctx, u)).birthMonth).toBe("1990-04");
    expect((await checkout(ctx, u, kuji, 10)).status).toBe(200); // adults: no cap
    // Flags off: 404.
    const off = await shopBuyer(makeDeps({ ...ON, shopLotteryEnabled: false }).deps)(new Request("https://api.test/v1/shop/buyer", { headers: await bearer(u) }));
    expect(off.status).toBe(404);
  });

  it("under 16: 5,000 yen a month including open checkouts; refunds and lapsed checkouts free it again", async () => {
    const ctx = ctxOn();
    const kuji = await digitalKuji();
    const u = await buyer(yearsAgo(10));
    expect(await status(ctx, u)).toMatchObject({ minor: true, monthlyLimitJpy: 5000, spentThisMonthJpy: 0, remainingJpy: 5000 });
    const a = await checkout(ctx, u, kuji, 4); // 2,800 yen, open
    expect(a.status).toBe(200);
    const over = await checkout(ctx, u, kuji, 4); // 5,600 > 5,000
    expect(over.status).toBe(409);
    expect(over.body.error.reason).toBe("minor_limit");
    expect((await checkout(ctx, u, kuji, 3)).status).toBe(200); // 4,900
    expect((await status(ctx, u)).remainingJpy).toBe(100);
    await pay(ctx, u, a.body.orderId, { shipping: null });
    expect((await status(ctx, u)).spentThisMonthJpy).toBe(4900);
    expect((await checkout(ctx, u, kuji, 1)).body.error.reason).toBe("minor_limit");

    // A refund no longer counts.
    const pi = (await order(a.body.orderId)).external_tx_id;
    await db.query("select apply_shop_refund('stripe','sandbox',$1,'full','test')", [pi]);
    expect((await status(ctx, u)).spentThisMonthJpy).toBe(2100);
    // A checkout that lapsed no longer counts either.
    await db.query("update shop_orders set reserved_until = now() - interval '1 minute' where user_id = $1 and state in ('created','pending')", [u]);
    expect((await status(ctx, u)).spentThisMonthJpy).toBe(0);
    // Paid last month (Japan time) does not count.
    await db.query("update shop_orders set state = 'paid', paid_at = date_trunc('month', now() at time zone 'Asia/Tokyo') at time zone 'Asia/Tokyo' - interval '1 second' where user_id = $1", [u]);
    expect((await status(ctx, u)).spentThisMonthJpy).toBe(0);
  });

  it("16 and 17: 10,000 yen; concurrent checkouts never pass the cap together", async () => {
    const ctx = ctxOn();
    const kuji = await digitalKuji();
    const u = await buyer(yearsAgo(17));
    expect(await status(ctx, u)).toMatchObject({ minor: true, monthlyLimitJpy: 10000 });
    const rs = await Promise.all([1, 2, 3].map(() => checkout(ctx, u, kuji, 6))); // 4,200 each
    expect(rs.filter((r) => r.status === 200)).toHaveLength(2);
    expect(rs.filter((r) => r.status === 409 && r.body.error.reason === "minor_limit")).toHaveLength(1);
  });

  it("age counts from the month after the birth month (conservative); support can clear a wrong declaration", async () => {
    const age = async (birth: string, at: string) => (await db.query("select public.buyer_age($1::date, $2::timestamptz) a", [birth, at])).rows[0].a;
    expect(await age("2008-12-01", "2026-12-31T14:00:00Z")).toBe(17); // 23:00 JST on 31 Dec: still in the birth month
    expect(await age("2008-12-01", "2026-12-31T15:00:00Z")).toBe(18); // 00:00 JST on 1 Jan
    expect(await age("2026-12-01", "2026-12-17T00:00:00Z")).toBe(0);

    const ctx = ctxOn();
    const u = await buyer(yearsAgo(10));
    const api = adminApi({ db, verifyJwt: ctx.deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store: createFileStore({ root: "/tmp", baseUrl: "https://s.test", secret: "s" }), shopEnabled: true });
    const clear = async (actor: string, body: unknown) => (await api(new Request(`https://api.test/v1/admin/shop/buyers/${u}/clear-birth-month`, {
      method: "POST", headers: { authorization: `Bearer ${await tokenFor(actor, { aal: "aal2" })}`, "content-type": "application/json" }, body: JSON.stringify(body),
    }), ["shop", "buyers", u, "clear-birth-month"])).status;
    expect(await clear(EDITOR, { reason: "生年月の入力ミス" })).toBe(403);
    expect(await clear(SUPPORT, { reason: "x" })).toBe(400);
    expect(await clear(SUPPORT, { reason: "生年月の入力ミス" })).toBe(200);
    expect(await clear(SUPPORT, { reason: "生年月の入力ミス" })).toBe(404);
    expect((await status(ctx, u)).birthMonth).toBeNull();
    const logged = (await db.query("select detail from audit_logs where action = 'shop.birth_month_cleared' and entity_id = $1", [u])).rows;
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged[0].detail)).not.toMatch(/\d{4}-\d{2}/); // the month itself is not logged
    expect((await declare(ctx, u, "1990-04")).status).toBe(200);
  });

  it("the server's caps are the ones the screens and the terms state", async () => {
    const rows = (await db.query("select max_age, monthly_jpy from shop_minor_limits order by max_age")).rows;
    expect(rows.map((r) => ({ maxAge: r.max_age, jpy: r.monthly_jpy }))).toEqual([...SHOP_MINOR_MONTHLY_LIMITS]);
  });

  it("account deletion removes the birth month with the profile", async () => {
    const u = await buyer(yearsAgo(30));
    await db.query("select public.begin_account_deletion($1)", [u]);
    expect((await db.query("select count(*)::int n from profiles where id = $1 and birth_month is not null", [u])).rows[0].n).toBe(0);
  });
});

describe("shop: fulfilment and personal data", () => {
  it("roles: editors build items, admins publish, support sees addresses", async () => {
    const ctx = ctxOn();
    const api = adminApi({ db, verifyJwt: ctx.deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store: createFileStore({ root: "/tmp", baseUrl: "https://s.test", secret: "s" }), shopEnabled: true });
    const call = async (user: string, method: string, path: string, body?: unknown) => {
      const res = await api(new Request(`https://api.test/v1/admin/${path}`, {
        method, headers: { authorization: `Bearer ${await tokenFor(user, { aal: "aal2" })}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
      }), path.split("?")[0]!.split("/"));
      return { status: res.status, body: await res.json() };
    };
    const created = await call(EDITOR, "POST", "shop/items", {
      slug: slug("cms"), kind: "goods", lotteryMode: null, title: "CMSテスト", description: "", notes: "", castId: null, productId: null,
      priceJpy: 1500, shippingJpy: 500, maxPerOrder: 3, shipsNote: "", saleStartsAt: null, saleEndsAt: null,
    });
    expect(created.status).toBe(201);
    expect((await call(EDITOR, "POST", `shop/items/${created.body.id}/publish`)).status).toBe(403);
    expect((await call(SUPPORT, "POST", "shop/items", { slug: slug("x") })).status).toBe(403);

    const item = await goods(2);
    const u = await newUser();
    const r = await checkout(ctx, u, item);
    await pay(ctx, u, r.body.orderId);
    expect((await call(EDITOR, "GET", "shop/orders?filter=to_ship")).status).toBe(403);
    const list = await call(SUPPORT, "GET", `shop/orders?filter=to_ship&item=${item}`);
    expect(list.status).toBe(200);
    expect(list.body.orders[0]).toMatchObject({ id: r.body.orderId, shipping: SHIP, fulfilment: "to_ship" });
    // Each filter's count (the CMS chips read 「発送待ち（1）」), scoped like the list.
    expect(list.body.counts).toEqual({ to_ship: 1, hold: 0, shipped: 0, review: 0, all: 1 });
    expect((await call(SUPPORT, "POST", `shop/orders/${r.body.orderId}/hold`, { hold: true })).status).toBe(200);
    expect((await call(SUPPORT, "GET", `shop/orders?filter=hold&item=${item}`)).body.counts).toEqual({ to_ship: 0, hold: 1, shipped: 0, review: 1, all: 1 }); // a hold also asks for review
    expect((await call(SUPPORT, "POST", `shop/orders/${r.body.orderId}/hold`, { hold: false })).status).toBe(200);
    expect((await call(SUPPORT, "POST", `shop/orders/${r.body.orderId}/ship`, {})).status).toBe(200);
    expect((await call(SUPPORT, "GET", `shop/orders?filter=to_ship&item=${item}`)).body.counts).toEqual({ to_ship: 0, hold: 0, shipped: 1, review: 0, all: 1 });
    expect((await call(SUPPORT, "POST", `shop/orders/${r.body.orderId}/ship`, {})).status).toBe(409);
    const audit = await db.query("select count(*)::int n from audit_logs where action = 'shop.shipped' and entity_id = $1", [r.body.orderId]);
    expect(audit.rows[0].n).toBe(1);
  });

  it("tracking numbers (B40): recorded when shipped, shown to the buyer with the carrier's page, corrected later", async () => {
    const ctx = ctxOn();
    const api = adminApi({ db, verifyJwt: ctx.deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store: createFileStore({ root: "/tmp", baseUrl: "https://s.test", secret: "s" }), shopEnabled: true });
    const call = async (user: string, path: string, body: unknown) => {
      const res = await api(new Request(`https://api.test/v1/admin/${path}`, {
        method: "POST", headers: { authorization: `Bearer ${await tokenFor(user, { aal: "aal2" })}`, "content-type": "application/json" }, body: JSON.stringify(body),
      }), path.split("/"));
      return { status: res.status, body: await res.json() };
    };
    const mine = async (u: string, id: string) => (await getShopOrder(ctx.deps)(new Request(`https://api.test/v1/shop/orders/${id}`, { headers: await bearer(u) }), id)).json();
    const item = await goods(3);
    const u = await newUser();
    const r = await checkout(ctx, u, item);
    await pay(ctx, u, r.body.orderId);
    const id = r.body.orderId as string;
    expect((await mine(u, id)).tracking).toBeNull();

    // Not yet shipped: nothing to correct.
    expect((await call(SUPPORT, `shop/orders/${id}/tracking`, { carrier: "yamato", trackingNumber: "123456789012" })).status).toBe(409);
    // A number needs its carrier; only digits, letters and hyphens; editors cannot ship.
    expect((await call(SUPPORT, `shop/orders/${id}/ship`, { trackingNumber: "123456789012" })).status).toBe(400);
    expect((await call(SUPPORT, `shop/orders/${id}/ship`, { carrier: "yamato", trackingNumber: "<script>" })).status).toBe(400);
    expect((await call(SUPPORT, `shop/orders/${id}/ship`, { carrier: "ups", trackingNumber: "123456789012" })).status).toBe(400);
    expect((await call(EDITOR, `shop/orders/${id}/ship`, { carrier: "yamato", trackingNumber: "123456789012" })).status).toBe(403);
    expect((await order(id)).fulfilment).toBe("to_ship");
    await expect(db.query("select public.admin_mark_shipped($1,$2,null,null,'1234567890')", [SUPPORT, id])).rejects.toThrow(/needs its carrier/);

    // Spaces (also full-width) are removed; the internal note never reaches the buyer.
    expect((await call(SUPPORT, `shop/orders/${id}/ship`, { carrier: "yamato", trackingNumber: "1234 5678\u30009012", note: "倉庫B から" })).status).toBe(200);
    const shipped = await mine(u, id);
    expect(shipped).toMatchObject({ fulfilment: "shipped", tracking: { carrier: "yamato", carrierLabel: "ヤマト運輸", number: "123456789012" } });
    expect(shipped.tracking.trackingPage).toMatch(/^https:\/\//);
    expect(JSON.stringify(shipped)).not.toContain("倉庫B");

    // Corrected later (audited with the previous number); the carrier can be one without a page.
    expect((await call(SUPPORT, `shop/orders/${id}/tracking`, { carrier: "other", trackingNumber: "AB-1234" })).status).toBe(200);
    expect((await mine(u, id)).tracking).toEqual({ carrier: "other", carrierLabel: "その他", number: "AB-1234", trackingPage: null });
    const audit = (await db.query("select detail from audit_logs where action = 'shop.tracking' and entity_id = $1", [id])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].detail).toMatchObject({ previous: "123456789012", tracking: "AB-1234" });
    // Shipped without a number (e.g. a letter service): the buyer sees no tracking.
    expect((await call(SUPPORT, `shop/orders/${id}/tracking`, { carrier: null, trackingNumber: null })).status).toBe(200);
    expect((await mine(u, id)).tracking).toBeNull();
    expect((await call(EDITOR, `shop/orders/${id}/tracking`, { carrier: null, trackingNumber: null })).status).toBe(403);
  });

  it("account deletion erases addresses of sent orders, keeps those still to ship", async () => {
    const ctx = ctxOn();
    const item = await goods(3);
    const u = await newUser();
    const a = await checkout(ctx, u, item);
    await pay(ctx, u, a.body.orderId);
    await db.query("select public.admin_mark_shipped($1,$2,null)", [SUPPORT, a.body.orderId]);
    const b = await checkout(ctx, u, item);
    await pay(ctx, u, b.body.orderId);
    await db.query("insert into account_deletions(user_id) values ($1)", [u]);
    expect((await order(a.body.orderId)).shipping).toBeNull();
    expect((await order(b.body.orderId)).shipping).toEqual(SHIP);
    // Once the account is gone, shipping the last parcel erases its address too.
    await db.query("delete from profiles where id = $1", [u]);
    await db.query("delete from auth.users where id = $1", [u]);
    await db.query("select public.admin_mark_shipped($1,$2,null)", [SUPPORT, b.body.orderId]);
    expect((await order(b.body.orderId)).shipping).toBeNull();
  });

  it("the buyer's order list shows only their own orders", async () => {
    const ctx = ctxOn();
    const item = await goods(2);
    const u = await newUser();
    const r = await checkout(ctx, u, item);
    await pay(ctx, u, r.body.orderId);
    const mine = await (await listShopOrders(ctx.deps)(new Request("https://api.test/v1/shop/orders", { headers: await bearer(u) }))).json();
    expect(mine.orders.map((o: { orderId: string }) => o.orderId)).toEqual([r.body.orderId]);
    const other = await (await listShopOrders(ctx.deps)(new Request("https://api.test/v1/shop/orders", { headers: await bearer(await newUser()) }))).json();
    expect(other.orders).toEqual([]);
  });
});

describe("shop: shipped notices (ADR-0031 §7)", () => {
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
  const asleep = () => {
    const h = new Date().getUTCHours();
    return { quietStart: `${pad(h - 1)}:00`, quietEnd: `${pad(h + 2)}:00`, timeZone: "UTC" };
  };
  const nctx = makeDeps({ ...ON, notificationsEnabled: true });
  async function settings(u: string, body: Record<string, unknown>) {
    const r = await putNotificationSettings(nctx.deps)(new Request("https://api.test/v1/notifications/settings", {
      method: "PUT", headers: { ...(await bearer(u)), "content-type": "application/json" },
      body: JSON.stringify({ enabled: true, showDetails: false, ...awake(), ...body }),
    }));
    expect(r.status).toBe(200);
    return r.json();
  }
  async function device(u: string) {
    const t = `ExponentPushToken[${randomUUID().replace(/-/g, "").slice(0, 22)}]`;
    const r = await registerPushDevice(nctx.deps)(new Request("https://api.test/v1/push/devices", {
      method: "PUT", headers: { ...(await bearer(u)), "content-type": "application/json" }, body: JSON.stringify({ token: t, platform: "android" }),
    }));
    expect(r.status).toBe(200);
    return t;
  }
  /** A buyer with a paid goods order waiting for shipment. */
  async function buyer(opts: { notify?: Record<string, unknown> | null; device?: boolean } = {}) {
    const u = await newUser();
    if (opts.notify !== null) await settings(u, opts.notify ?? {});
    const token = opts.device === false ? null : await device(u);
    const ctx = ctxOn();
    const item = await goods(5);
    const c = await checkout(ctx, u, item);
    await pay(ctx, u, c.body.orderId);
    return { u, token, orderId: c.body.orderId as string };
  }
  const ship = (orderId: string) => db.query("select public.admin_mark_shipped($1,$2,null,'yamato','123456789012')", [SUPPORT, orderId]);
  const notices = async (orderId: string) =>
    (await db.query<{ state: string; reason: string | null; scheduled_at: Date; attempts: number }>(
      "select state, reason, scheduled_at, attempts from shop_notifications where order_id = $1", [orderId])).rows;
  // The DB stamps a queued notice with now() in microseconds, the worker's clock is a JS Date in milliseconds:
  // a run started right after the event can see the notice as due a fraction of a millisecond later and skip it.
  // The real worker picks it up five minutes later; tests run one second ahead so the result does not depend on timing.
  const run = (sender: PushSender, over: { now?: Date; shopEnabled?: boolean; notificationsEnabled?: boolean } = {}) =>
    runNotifications({ db, notificationsEnabled: over.notificationsEnabled ?? true, shopEnabled: over.shopEnabled ?? true, pushSender: sender }, { now: over.now ?? new Date(Date.now() + 1_000) });

  it("sends one generic push per shipment to the buyer's devices, never again (tracking edits included)", async () => {
    const b = await buyer();
    expect(await notices(b.orderId)).toEqual([]);
    await ship(b.orderId);
    expect(await notices(b.orderId)).toMatchObject([{ state: "queued" }]);
    const sender = new Sender();
    await run(sender);
    const mine = sender.sent.filter((m) => m.to === b.token);
    expect(mine).toEqual([{ to: b.token, title: "発送のお知らせ", body: "ご注文の商品を発送しました", data: { url: `/shop/order/${b.orderId}` }, channelId: "shop-updates" }]);
    // Nothing personal in the payload: no item name, address or tracking number.
    expect(JSON.stringify(mine)).not.toMatch(/アクリル|千代田|123456789012|yamato/);
    expect(await notices(b.orderId)).toMatchObject([{ state: "sent", attempts: 1 }]);
    // Correcting the tracking number later queues nothing; a second run sends nothing.
    await db.query("select public.admin_set_tracking($1,$2,'sagawa','999988887777')", [SUPPORT, b.orderId]);
    const again = new Sender();
    await run(again);
    expect(again.sent.filter((m) => m.to === b.token)).toEqual([]);
    expect(await notices(b.orderId)).toHaveLength(1);
  });

  it("names the item only when details are on; groups two shipments into one push", async () => {
    const b = await buyer({ notify: { showDetails: true } });
    const ctx = ctxOn();
    const second = await checkout(ctx, b.u, await goods(5));
    await pay(ctx, b.u, second.body.orderId);
    await ship(b.orderId);
    await ship(second.body.orderId);
    const sender = new Sender();
    const r = await run(sender);
    const mine = sender.sent.filter((m) => m.to === b.token);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ body: "「テスト用アクリルスタンド」ほか1件を発送しました", data: { url: "/shop/orders" } });
    expect(r.shopUsers).toBeGreaterThanOrEqual(1);
  });

  it("needs notifications on, shop updates on and a device; turning off later cancels", async () => {
    const off = await buyer({ notify: null });
    const noShop = await buyer({ notify: { shopUpdates: false } });
    const noDevice = await buyer({ device: false });
    for (const b of [off, noShop, noDevice]) {
      await ship(b.orderId);
      expect(await notices(b.orderId)).toEqual([]);
    }
    // Saved settings without shopUpdates (older app) keep the saved value.
    expect((await settings(noShop.u, {})).shopUpdates).toBe(false);

    const later = await buyer();
    await ship(later.orderId);
    expect(await notices(later.orderId)).toMatchObject([{ state: "queued" }]);
    await settings(later.u, { shopUpdates: false });
    expect(await notices(later.orderId)).toMatchObject([{ state: "cancelled", reason: "disabled" }]);

    // Refunded after shipping (e.g. lost parcel) but before the run: not sent.
    const refunded = await buyer();
    await ship(refunded.orderId);
    const pi = (await order(refunded.orderId)).external_tx_id;
    await db.query("select apply_shop_refund('stripe','sandbox',$1,'full','test')", [pi]);
    const sender = new Sender();
    await run(sender);
    expect(await notices(refunded.orderId)).toMatchObject([{ state: "cancelled", reason: "not_wanted" }]);
    expect(sender.sent.filter((m) => m.to === refunded.token)).toEqual([]);
  });

  it("waits for quiet hours to end, drops stale notices, never resends after a lost worker", async () => {
    const night = await buyer({ notify: asleep() });
    await ship(night.orderId);
    const sender = new Sender();
    await run(sender);
    expect(sender.sent.filter((m) => m.to === night.token)).toEqual([]);
    const [n] = await notices(night.orderId);
    expect(n).toMatchObject({ state: "queued" });
    expect(n!.scheduled_at.getTime()).toBeGreaterThan(Date.now());

    const stale = await buyer();
    await ship(stale.orderId);
    await db.query("update shop_notifications set created_at = now() - interval '73 hours' where order_id = $1", [stale.orderId]);
    await run(new Sender());
    expect(await notices(stale.orderId)).toMatchObject([{ state: "cancelled", reason: "expired" }]);

    const lost = await buyer();
    await ship(lost.orderId);
    await db.query("update shop_notifications set state = 'sending', updated_at = now() - interval '31 minutes' where order_id = $1", [lost.orderId]);
    const s2 = new Sender();
    await run(s2);
    expect(await notices(lost.orderId)).toMatchObject([{ state: "unknown", reason: "worker_lost" }]);
    expect(s2.sent.filter((m) => m.to === lost.token)).toEqual([]);
  });

  it("is not sent while the shop or notifications are off", async () => {
    const a = await buyer();
    await ship(a.orderId);
    await run(new Sender(), { shopEnabled: false });
    expect(await notices(a.orderId)).toMatchObject([{ state: "cancelled", reason: "feature_disabled" }]);
    const b = await buyer();
    await ship(b.orderId);
    await run(new Sender(), { notificationsEnabled: false });
    expect(await notices(b.orderId)).toMatchObject([{ state: "cancelled", reason: "feature_disabled" }]);
  });

  it("account deletion removes the notices", async () => {
    const b = await buyer();
    await ship(b.orderId);
    expect(await notices(b.orderId)).toHaveLength(1);
    await db.query("insert into account_deletions(user_id) values ($1)", [b.u]);
    expect(await notices(b.orderId)).toEqual([]);
  });

  it("e-mails a buyer without a push (ADR-0033): item and order link only, never the address or tracking number", async () => {
    const sent: EmailMessage[] = [];
    const mail = { name: "test", send: async (m: EmailMessage) => (sent.push(m), { status: "ok" as const, id: `m-${randomUUID()}` }) };
    const mailRun = (now: Date, shopEnabled = true) =>
      runEmailNotices({ db, emailEnabled: true, giftsEnabled: true, shopEnabled, sender: mail, webBaseUrl: "https://web.test", brandName: "テストブランド" }, { now });
    const emails = async (orderId: string) =>
      (await db.query<{ state: string; reason: string | null }>("select state, reason from email_notifications where kind = 'shop_shipped' and ref_id = $1", [orderId])).rows;
    const web = await buyer({ notify: null, device: false });
    const app = await buyer();
    await ship(web.orderId);
    await ship(app.orderId);
    await run(new Sender());
    await mailRun(new Date(Date.now() + 11 * 60_000));
    const got = sent.filter((m) => m.to === `${web.u}@test.invalid`);
    expect(got).toHaveLength(1);
    expect(got[0]!.subject).toBe("【テストブランド】ご注文の商品を発送しました");
    expect(got[0]!.text).toContain(`https://web.test/shop/orders/${web.orderId}`);
    expect(got[0]!.text).toContain("「テスト用アクリルスタンド」を発送しました");
    expect(got[0]!.text).not.toMatch(/千代田|テスト 太郎|123456789012|yamato/);
    expect(sent.filter((m) => m.to === `${app.u}@test.invalid`)).toEqual([]);
    expect(await emails(app.orderId)).toMatchObject([{ state: "cancelled", reason: "pushed" }]);
    // Tracking edits queue nothing more; while the shop is off nothing is sent.
    await db.query("select public.admin_set_tracking($1,$2,'sagawa','999988887777')", [SUPPORT, web.orderId]);
    expect(await emails(web.orderId)).toMatchObject([{ state: "sent" }]);
    const off = await buyer({ notify: null, device: false });
    await ship(off.orderId);
    await mailRun(new Date(Date.now() + 11 * 60_000), false);
    expect(await emails(off.orderId)).toMatchObject([{ state: "cancelled", reason: "feature_disabled" }]);
  });
});

describe("shop: cart (B41)", () => {
  async function cart(ctx: ReturnType<typeof makeDeps>, user: string, lines: { itemId: string; quantity: number }[], key = `cart-${randomUUID()}`) {
    const res = await shopCartCheckout(ctx.deps)(post("/v1/shop/cart/checkout", { lines, idempotencyKey: key }, await bearer(user)));
    return { status: res.status, body: await res.json() };
  }
  async function payCart(ctx: ReturnType<typeof makeDeps>, user: string, cartId: string, opts: { amount?: number; eventId?: string } = {}) {
    const s = [...ctx.stripe.sessions.values()].find((x) => x.shopCartId === cartId)!;
    const pi = s.paymentIntentId ?? `pi_${randomUUID()}`;
    const amount = opts.amount ?? Number((await db.query("select amount_minor from shop_carts where id = $1", [cartId])).rows[0].amount_minor);
    ctx.stripe.sessions.set(s.id, { ...s, paymentStatus: "paid", status: "complete", userId: user, amountTotal: amount, paymentIntentId: pi, shipping: SHIP });
    const ev = { id: opts.eventId ?? `evt_${randomUUID()}`, type: "checkout.session.completed", livemode: false, created: 1, data: { object: { id: s.id, payment_status: "paid", metadata: { shop_cart_id: cartId } } } };
    await stripeWebhook(ctx.deps)(post("/x", ev, { "stripe-signature": "valid" }));
    await drainBillingInbox(ctx.deps);
    return { pi, sessionId: s.id };
  }
  const cartRow = async (id: string) => (await db.query("select * from shop_carts where id = $1", [id])).rows[0];
  const lines = async (cartId: string) => (await db.query("select * from shop_orders where cart_id = $1 order by created_at, id", [cartId])).rows;

  it("one session, one shipping fee (the highest), every line paid together; a duplicate webhook changes nothing", async () => {
    const ctx = ctxOn();
    const a = await goods(5, 2000, 800);
    const b = await goods(5, 3000, 1200);
    const u = await newUser();
    const r = await cart(ctx, u, [{ itemId: a, quantity: 2 }, { itemId: b, quantity: 1 }]);
    expect(r.status).toBe(200);
    expect(r.body.orderIds).toHaveLength(2);
    expect(ctx.stripe.cartCreated.at(-1)).toMatchObject({
      shopCartId: r.body.cartId, shippingJpy: 1200,
      lines: [{ title: "テスト用アクリルスタンド", unitAmountJpy: 2000, quantity: 2 }, { title: "テスト用アクリルスタンド", unitAmountJpy: 3000, quantity: 1 }],
    });
    expect(Number((await cartRow(r.body.cartId)).amount_minor)).toBe(2000 * 2 + 3000 + 1200);
    const [la, lb] = await lines(r.body.cartId);
    expect(la).toMatchObject({ item_id: a, shipping_jpy: 0, amount_minor: "4000", state: "pending", stock_state: "reserved" });
    expect(lb).toMatchObject({ item_id: b, shipping_jpy: 1200, amount_minor: "4200", state: "pending", stock_state: "reserved" });
    expect(await stockLeft(a)).toBe(3);
    expect(await stockLeft(b)).toBe(4);

    const { pi } = await payCart(ctx, u, r.body.cartId, { eventId: "evt_cart_dup_" + r.body.cartId });
    for (const o of await lines(r.body.cartId)) {
      expect(o).toMatchObject({ state: "paid", stock_state: "committed", fulfilment: "to_ship", shipping: SHIP, external_tx_id: null });
    }
    expect((await cartRow(r.body.cartId)).external_tx_id).toBe(pi);
    // The same event again, and a different delivery of the same payment.
    await payCart(ctx, u, r.body.cartId, { eventId: "evt_cart_dup_" + r.body.cartId });
    await payCart(ctx, u, r.body.cartId);
    expect(await stockLeft(a)).toBe(3);
    expect((await lines(r.body.cartId)).every((o) => o.state === "paid")).toBe(true);

    // The buyer's order shows what was paid together.
    const view = await (await getShopOrder(ctx.deps)(new Request(`https://api.test/v1/shop/orders/${la.id}`, { headers: await bearer(u) }), la.id)).json();
    expect(view.cart).toEqual({
      cartId: r.body.cartId, amount: 8200, shippingJpy: 1200,
      orders: [{ orderId: la.id, itemId: a, title: "テスト用アクリルスタンド", quantity: 2 }, { orderId: lb.id, itemId: b, title: "テスト用アクリルスタンド", quantity: 1 }],
    });
    // A line is never paid on its own.
    await expect(db.query("select * from apply_verified_shop_payment('stripe','sandbox',$1,$2,4000,'jpy',now(),$3)", [u, `pi_${randomUUID()}`, la.id]))
      .rejects.toThrow(/belongs to a cart/);
  });

  it("validates lines; the same key returns the same cart; a sold-out line holds nothing", async () => {
    const ctx = ctxOn();
    const a = await goods(5);
    const b = await goods(1);
    const u = await newUser();
    expect((await cart(ctx, u, [{ itemId: a, quantity: 1 }, { itemId: a, quantity: 2 }])).status).toBe(400);
    expect((await cart(ctx, u, Array.from({ length: 11 }, () => ({ itemId: randomUUID(), quantity: 1 })))).status).toBe(400);
    expect((await cart(ctx, u, [])).status).toBe(400);
    expect((await cart(ctx, u, [{ itemId: a, quantity: 6 }])).status).toBe(400); // over max_per_order (5)
    const kuji = await lottery([{ rank: "A", qty: 3 }]);
    expect((await cart(ctx, u, [{ itemId: a, quantity: 1 }, { itemId: kuji, quantity: 1 }])).body.error.reason).toBe("not_for_sale");
    expect((await cart(ctx, u, [{ itemId: a, quantity: 1 }, { itemId: randomUUID(), quantity: 1 }])).body.error.reason).toBe("not_for_sale");
    const sold = await cart(ctx, u, [{ itemId: a, quantity: 2 }, { itemId: b, quantity: 2 }]);
    expect(sold.status).toBe(409);
    expect(sold.body.error.reason).toBe("sold_out");
    expect(await stockLeft(a)).toBe(5);
    expect(await stockLeft(b)).toBe(1);

    const key = `cart-${randomUUID()}`;
    const first = await cart(ctx, u, [{ itemId: a, quantity: 1 }, { itemId: b, quantity: 1 }], key);
    const again = await cart(ctx, u, [{ itemId: a, quantity: 1 }, { itemId: b, quantity: 1 }], key);
    expect(again.body).toEqual(first.body);
    expect(await stockLeft(a)).toBe(4);
    expect(ctx.stripe.cartCreated.filter((c) => c.shopCartId === first.body.cartId)).toHaveLength(1);
    expect((await cart(ctx, u, [{ itemId: a, quantity: 2 }, { itemId: b, quantity: 1 }], key)).status).toBe(409);
    // Off with the goods flag.
    expect((await cart(ctxOn({ shopGoodsEnabled: false }), u, [{ itemId: a, quantity: 1 }])).status).toBe(404);
  });

  it("a cart counts as one open checkout; an expired or failed session gives every line back", async () => {
    const ctx = ctxOn();
    const items = await Promise.all([goods(9), goods(9), goods(9), goods(9)]);
    const u = await newUser();
    const big = await cart(ctx, u, items.map((itemId) => ({ itemId, quantity: 1 })));
    expect(big.status).toBe(200);
    expect((await checkout(ctx, u, items[0]!)).status).toBe(200);
    expect((await checkout(ctx, u, items[1]!)).status).toBe(200);
    expect((await cart(ctx, u, [{ itemId: items[2]!, quantity: 1 }])).body.error.reason).toBe("too_many_open_orders");

    await stripeEvent(ctx, "checkout.session.expired", { id: "cs_x", metadata: { shop_cart_id: big.body.cartId } });
    expect((await lines(big.body.cartId)).every((o) => o.state === "canceled" && o.stock_state === "released")).toBe(true);
    expect(await stockLeft(items[3]!)).toBe(9);

    ctx.stripe.failNextShop = true;
    const down = await cart(ctx, u, [{ itemId: items[3]!, quantity: 2 }]);
    expect(down.status).toBe(503);
    expect(await stockLeft(items[3]!)).toBe(9);
  });

  it("refunds: full closes every line (stock back, never paid again); partial flags them; a refund before the payment waits", async () => {
    const ctx = ctxOn();
    const a = await goods(5);
    const b = await goods(5);
    const u = await newUser();
    const r = await cart(ctx, u, [{ itemId: a, quantity: 1 }, { itemId: b, quantity: 1 }]);
    // The refund event comes first (out of order): retried until the payment is known.
    const pi = `pi_${randomUUID()}`;
    const s = [...ctx.stripe.sessions.values()].find((x) => x.shopCartId === r.body.cartId)!;
    ctx.stripe.sessions.set(s.id, { ...s, paymentIntentId: pi });
    const refundId = `evt_cart_early_${randomUUID()}`;
    await stripeEvent(ctx, "charge.refunded", { id: "ch_c", payment_intent: pi, refunded: true, amount: 4800, amount_refunded: 4800 }, refundId);
    expect((await db.query("select status from billing_events where event_id = $1", [refundId])).rows[0].status).toBe("retry");
    expect((await lines(r.body.cartId)).every((o) => o.state === "pending")).toBe(true);
    await payCart(ctx, u, r.body.cartId);
    await db.query("update billing_events set next_attempt_at = now() where event_id = $1", [refundId]);
    await drainBillingInbox(ctx.deps);
    for (const o of await lines(r.body.cartId)) expect(o).toMatchObject({ state: "refunded", fulfilment: "canceled", stock_state: "returned" });
    expect(await stockLeft(a)).toBe(5);
    // A late duplicate of the payment never brings it back.
    await payCart(ctx, u, r.body.cartId);
    expect((await lines(r.body.cartId)).every((o) => o.state === "refunded")).toBe(true);
    expect((await db.query("select outcome from apply_shop_refund('stripe','sandbox',$1,'full','again')", [pi])).rows.map((x) => x.outcome))
      .toEqual(["already_terminal", "already_terminal"]);

    const r2 = await cart(ctx, u, [{ itemId: a, quantity: 1 }, { itemId: b, quantity: 1 }]);
    const p2 = await payCart(ctx, u, r2.body.cartId);
    await stripeEvent(ctx, "charge.refunded", { id: "ch_p", payment_intent: p2.pi, refunded: false, amount: 4800, amount_refunded: 2000 });
    for (const o of await lines(r2.body.cartId)) expect(o).toMatchObject({ state: "partially_refunded", needs_review: true, fulfilment: "to_ship" });
    expect((await cartRow(r2.body.cartId)).needs_review).toBe(true);
  });

  it("an amount that does not match pays nothing; another user's session is rejected", async () => {
    const ctx = ctxOn();
    const a = await goods(5);
    const b = await goods(5);
    const u = await newUser();
    const r = await cart(ctx, u, [{ itemId: a, quantity: 1 }, { itemId: b, quantity: 1 }]);
    await payCart(ctx, u, r.body.cartId, { amount: 100 });
    for (const o of await lines(r.body.cartId)) expect(o).toMatchObject({ state: "pending", needs_review: true, review_note: "amount mismatch" });
    const r2 = await cart(ctx, u, [{ itemId: a, quantity: 1 }]);
    await payCart(ctx, await newUser(), r2.body.cartId);
    expect((await lines(r2.body.cartId))[0].state).toBe("pending");
  });

  it("housekeeping pays a cart whose webhook was missed; staff ship a cart as one parcel", async () => {
    const ctx = ctxOn();
    const a = await goods(5);
    const b = await goods(5);
    const u = await newUser();
    const r = await cart(ctx, u, [{ itemId: a, quantity: 1 }, { itemId: b, quantity: 1 }]);
    const s = [...ctx.stripe.sessions.values()].find((x) => x.shopCartId === r.body.cartId)!;
    ctx.stripe.sessions.set(s.id, { ...s, paymentStatus: "paid", status: "complete", userId: u, amountTotal: 4800, paymentIntentId: `pi_${randomUUID()}`, shipping: SHIP });
    await db.query("update shop_carts set updated_at = now() - interval '11 minutes' where id = $1", [r.body.cartId]);
    const hk = await shopHousekeeping(ctx.deps, "sandbox");
    expect(hk.paid).toBeGreaterThanOrEqual(1);
    expect((await lines(r.body.cartId)).every((o) => o.state === "paid" && o.fulfilment === "to_ship")).toBe(true);

    const api = adminApi({ db, verifyJwt: ctx.deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store: createFileStore({ root: "/tmp", baseUrl: "https://s.test", secret: "s" }), shopEnabled: true });
    const call = async (user: string, path: string, body: unknown) => {
      const res = await api(new Request(`https://api.test/v1/admin/${path}`, {
        method: "POST", headers: { authorization: `Bearer ${await tokenFor(user, { aal: "aal2" })}`, "content-type": "application/json" }, body: JSON.stringify(body),
      }), path.split("/"));
      return { status: res.status, body: await res.json() };
    };
    expect((await call(EDITOR, `shop/carts/${r.body.cartId}/ship`, { carrier: "yamato", trackingNumber: "123456789012" })).status).toBe(403);
    const shipped = await call(SUPPORT, `shop/carts/${r.body.cartId}/ship`, { carrier: "yamato", trackingNumber: "123456789012" });
    expect(shipped).toMatchObject({ status: 200, body: { shipped: 2 } });
    for (const o of await lines(r.body.cartId)) expect(o).toMatchObject({ fulfilment: "shipped", carrier: "yamato", tracking_number: "123456789012" });
    expect((await call(SUPPORT, `shop/carts/${r.body.cartId}/ship`, {})).status).toBe(409);
    expect((await call(SUPPORT, `shop/carts/${randomUUID()}/ship`, {})).status).toBe(404);
  });
});
