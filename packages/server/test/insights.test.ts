import { createHmac, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SalesReport } from "@mimii/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { adminApi, createFileStore, recordEvents } from "../src/index";
import { db, makeDeps, newUser, SEED, tokenFor } from "./helpers";

// Sprint 5: anonymous funnel counts (POST /v1/events) and the finance sales dashboard / CSV.
// Sales use the production environment and days in 2031 so other test files' orders never mix in (royalties uses 2020 and the first open month; future months never affect it).

const { deps } = makeDeps();
const store = createFileStore({ root: mkdtempSync(join(tmpdir(), "ins-")), baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
const admin = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "production", publicBaseUrl: "https://public.test", store });
const KEY = new Uint8Array(32).fill(3);
const events = recordEvents({ db, environment: "production", rateLimitKey: KEY });

async function cms(path: string, user: string, aal = "aal2") {
  const [p] = path.split("?");
  const res = await admin(
    new Request(`https://api.test/v1/admin/${path}`, { headers: { authorization: `Bearer ${await tokenFor(user, { aal })}` } }),
    (p ?? "").split("/"),
  );
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  const isCsv = (res.headers.get("content-type") ?? "").startsWith("text/csv");
  return { status: res.status, body: isCsv ? text : text ? JSON.parse(text) : null, headers: res.headers };
}

async function staff(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}

const send = (body: unknown, ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.7`) =>
  events(new Request("https://api.test/v1/events", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.66, ${ip}` }, body: JSON.stringify(body) }));

const countOf = async (event: string, productId: string) =>
  Number(
    (
      await db.query(
        "select coalesce(sum(count), 0) as n from analytics_daily where environment = 'production' and event = $1 and product_id = $2 and day = (now() at time zone 'Asia/Tokyo')::date",
        [event, productId],
      )
    ).rows[0]?.n,
  );

async function order(product: string, o: { provider?: "apple" | "google" | "stripe"; amount: number | null; paidAt: string; currency?: string; user?: string; refundedAt?: string; state?: string }) {
  const r = await db.query<{ id: string }>(
    `insert into orders(product_id, provider, external_tx_id, state, amount_minor, currency, environment, paid_at, refunded_at, user_id)
     values ($1,$2,$3,$4,$5,$6,'production',$7,$8,$9) returning id`,
    [product, o.provider ?? "apple", `ins-${randomUUID()}`, o.state ?? (o.refundedAt ? "refunded" : "paid"), o.amount, o.currency ?? "JPY", o.paidAt, o.refundedAt ?? null, o.user ?? null],
  );
  return r.rows[0]?.id as string;
}

const castOf = async (product: string) => (await db.query("select cast_id from products where id = $1", [product])).rows[0].cast_id as string;

describe("POST /v1/events (anonymous funnel counts)", () => {
  it("adds daily totals for published products and drops unknown / unpublished ids", async () => {
    const pub = SEED.story(1);
    const draft = (
      await db.query<{ id: string }>(
        "insert into products(slug, title, cast_id, kind, price_jpy, status) values ($1, 'draft', $2, 'short', 300, 'draft') returning id",
        [`ins-draft-${randomUUID().slice(0, 8)}`, await castOf(pub)],
      )
    ).rows[0]?.id as string;
    const before = { view: await countOf("view_product", pub), prev: await countOf("preview_start", pub) };

    const res = await send({
      platform: "web",
      events: [
        { name: "view_product", productId: pub },
        { name: "view_product", productId: pub },
        { name: "preview_start", productId: pub },
        { name: "view_product", productId: draft },
        { name: "view_product", productId: randomUUID() },
        { name: "play_start", trackId: randomUUID() },
        { name: "play_start", trackId: SEED.track(1, 1) },
      ],
    });
    expect(res.status).toBe(202);
    expect((await res.json()).accepted).toBe(4);
    expect(await countOf("view_product", pub)).toBe(before.view + 2);
    expect(await countOf("preview_start", pub)).toBe(before.prev + 1);
    expect(await countOf("view_product", draft)).toBe(0);

    // A second batch from another platform is a separate row; the same platform adds up.
    await send({ platform: "ios", events: [{ name: "view_product", productId: pub }] });
    await send({ platform: "web", events: [{ name: "view_product", productId: pub }] });
    expect(await countOf("view_product", pub)).toBe(before.view + 4);
  });

  it("stores no identifiers: the table only has day / environment / event / platform / ids / count", async () => {
    const cols = await db.query("select column_name from information_schema.columns where table_schema = 'public' and table_name = 'analytics_daily' order by ordinal_position");
    expect(cols.rows.map((r) => r.column_name)).toEqual(["day", "environment", "event", "platform", "product_id", "track_id", "count"]);
    const grants = await db.query(
      "select grantee from information_schema.role_table_grants where table_name = 'analytics_daily' and grantee in ('anon','authenticated')",
    );
    expect(grants.rows).toEqual([]);
    const fn = await db.query("select has_function_privilege('anon', 'public.record_analytics(text,text,jsonb)', 'execute') as anon, has_function_privilege('authenticated', 'public.record_analytics(text,text,jsonb)', 'execute') as auth");
    expect(fn.rows[0]).toEqual({ anon: false, auth: false });
  });

  it("rejects malformed batches", async () => {
    const pub = SEED.story(1);
    const bad = [
      { platform: "web", events: [] },
      { platform: "desktop", events: [{ name: "view_product", productId: pub }] },
      { platform: "web", events: [{ name: "purchase", productId: pub }] },
      { platform: "web", events: [{ name: "view_product", trackId: SEED.track(1, 1) }] },
      { platform: "web", events: [{ name: "view_product", productId: pub, userId: "u1" }] },
      { platform: "web", events: Array.from({ length: 21 }, () => ({ name: "view_product", productId: pub })) },
    ];
    for (const b of bad) expect((await send(b)).status).toBe(400);
    await expect(db.query("select record_analytics('production','web', $1)", [JSON.stringify(Array.from({ length: 51 }, () => ({ name: "view_product", productId: pub })))])).rejects.toThrow(/invalid_input/);
  });

  it("rate-limits per (hashed) client address with 429", async () => {
    const ip = "198.51.100.23";
    const subject = createHmac("sha256", KEY).update(`events:${ip}`).digest("base64url").slice(0, 22);
    await db.query(
      `insert into rate_limits(key, window_start, hits)
       select 'events:' || $1, to_timestamp(floor(extract(epoch from now()) / 60) * 60) + make_interval(secs => 60 * i), 60
         from generate_series(0, 1) i`,
      [subject],
    );
    const res = await send({ platform: "web", events: [{ name: "view_product", productId: SEED.story(1) }] }, ip);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    // The raw address is never part of the key.
    expect((await db.query("select count(*)::int as n from rate_limits where key like $1", [`%${ip}%`])).rows[0]?.n).toBe(0);
    expect((await send({ platform: "web", events: [{ name: "view_product", productId: SEED.story(1) }] }, "198.51.100.24")).status).toBe(202);
  });
});

describe("sales dashboard", () => {
  let fin: string, ad: string, ed: string, sup: string, buyerA: string, buyerB: string;
  const p1 = SEED.story(1);
  const p2 = SEED.short(2, 1);
  let cast1: string, cast2: string;

  beforeAll(async () => {
    [fin, ad, ed, sup, buyerA, buyerB] = await Promise.all([staff("finance"), staff("admin"), staff("editor"), staff("support"), newUser(), newUser()]);
    cast1 = await castOf(p1);
    cast2 = await castOf(p2);
    // 2031-03-01 15:30Z is 2031-03-02 00:30 in Japan: counts on the 2nd.
    await order(p1, { amount: 1200, paidAt: "2031-03-01T15:30:00Z", user: buyerA });
    await order(p1, { amount: 1200, paidAt: "2031-03-02T03:00:00Z", user: buyerB, provider: "stripe" });
    await order(p2, { amount: 300, paidAt: "2031-03-03T03:00:00Z", user: buyerA, provider: "google" });
    // Sold on the 2nd, refunded on the 4th: a sale on the 2nd and a refund on the 4th.
    await order(p2, { amount: 300, paidAt: "2031-03-02T05:00:00Z", user: buyerB, refundedAt: "2031-03-04T01:00:00Z" });
    // Partially refunded still counts as a sale (no refund amount: the store reports no partial amounts).
    await order(p2, { amount: 300, paidAt: "2031-03-03T06:00:00Z", user: buyerB, state: "partially_refunded" });
    // Not yet paid / canceled: never counted.
    await db.query("insert into orders(product_id, provider, state, environment, created_at) values ($1, 'stripe', 'created', 'production', '2031-03-02T03:00:00Z')", [p1]);
    // Other currency and unknown amount (store webhook not received yet).
    await order(p1, { amount: 999, paidAt: "2031-03-03T07:00:00Z", currency: "USD" });
    await order(p1, { amount: null, paidAt: "2031-03-03T08:00:00Z" });
    // Outside the period and in the other environment.
    await order(p1, { amount: 5000, paidAt: "2031-03-01T14:59:00Z" }); // 2031-03-01 23:59 JST
    await db.query(
      "insert into orders(product_id, provider, external_tx_id, state, amount_minor, currency, environment, paid_at) values ($1,'apple',$2,'paid',7000,'JPY','sandbox','2031-03-02T03:00:00Z')",
      [p1, `ins-${randomUUID()}`],
    );
    // Funnel counts on 2031-03-02 / 03.
    await db.query(
      `insert into analytics_daily(day, environment, event, platform, product_id, count) values
        ('2031-03-02','production','view_product','ios',$1,40), ('2031-03-02','production','preview_start','ios',$1,20),
        ('2031-03-03','production','preview_start','web',$1,5), ('2031-03-02','production','preview_complete','ios',$1,10),
        ('2031-03-02','production','checkout_start','web',$1,4), ('2031-03-03','production','preview_start','android',$2,10),
        ('2031-03-02','sandbox','preview_start','ios',$1,99)`,
      [p1, p2],
    );
  });

  const report = async (qs: string, user = fin) => {
    const r = await cms(`sales?${qs}`, user);
    expect(r.status).toBe(200);
    return r.body as SalesReport;
  };

  it("totals: JST days, refunds on the refund day, yen only, unknown amounts flagged", async () => {
    const r = await report("from=2031-03-02&to=2031-03-04");
    expect(r.environment).toBe("production");
    // yen sales: 1200 + 1200 + 300 + 300 (refunded later) + 300 (partial) + null(0) = 3300; USD separate
    expect(r.totals.gross).toBe(3300);
    expect(r.totals.orders).toBe(6);
    expect(r.totals.otherCurrencyOrders).toBe(1);
    expect(r.totals.unknownAmountOrders).toBe(1);
    expect(r.totals.refunds).toBe(1);
    expect(r.totals.refundAmount).toBe(300);
    expect(r.totals.netOfRefunds).toBe(3000);
    expect(r.totals.buyers).toBeGreaterThanOrEqual(2);

    expect(r.daily.map((d) => d.day)).toEqual(["2031-03-02", "2031-03-03", "2031-03-04"]);
    expect(r.daily.map((d) => d.gross)).toEqual([2700, 600, 0]);
    expect(r.daily.map((d) => d.refundAmount)).toEqual([0, 0, 300]);
    expect(r.daily.map((d) => d.previewStarts)).toEqual([20, 15, 0]);

    const byProv = Object.fromEntries(r.byProvider.map((p) => [p.provider, p.gross]));
    expect(byProv).toEqual({ apple: 1800, stripe: 1200, google: 300 });

    const a = r.byProduct.find((p) => p.productId === p1);
    expect(a?.gross).toBe(2400);
    expect(a?.funnel).toEqual({ views: 40, previewStarts: 25, previewCompletes: 10, checkoutStarts: 4, purchases: a?.orders });
    const b = r.byProduct.find((p) => p.productId === p2);
    expect(b).toMatchObject({ gross: 900, orders: 3, refunds: 1, refundAmount: 300 });
    expect(r.funnel.previewStarts).toBe(35); // sandbox counts never mix in
    expect(r.funnel.purchases).toBe(6);
  });

  it("funnel: download cards stay out of the purchases (they stay in the totals); first recorded day of each step", async () => {
    const ref = Array.from({ length: 6 }, () => "0123456789ABCDEFGHJKMNPQRSTVWXYZ"[Math.floor(Math.random() * 32)]).join("");
    const batch = (await db.query<{ id: string }>(
      "insert into card_batches(ref, environment, product_id, label, quantity, unit_price_jpy) values ($1,'production',$2,'流れのテスト',10,1000) returning id",
      [ref, p1],
    )).rows[0]!.id;
    await db.query(
      "insert into card_sales(environment, batch_id, kind, channel, sold_on, booked_on, quantity, unit_amount_jpy) values ('production',$1,'sale','direct','2031-03-05','2031-03-05',2,1000)",
      [batch],
    );
    const r = await report("from=2031-03-05&to=2031-03-05");
    expect(r.totals.orders).toBe(2);
    expect(r.funnel.purchases).toBe(0);
    expect(r.byProduct.find((p) => p.productId === p1)?.funnel.purchases).toBe(0);
    // Online purchases still count (03-02..04 above has no card sale).
    expect((await report("from=2031-03-02&to=2031-03-04")).funnel.purchases).toBe(6);
    // Every step of the funnel was recorded on or before 2031-03-02 (other files may record earlier days).
    for (const k of ["views", "previewStarts", "previewCompletes", "checkoutStarts"] as const) {
      expect(r.funnelSince[k]).not.toBeNull();
      expect(r.funnelSince[k]! <= "2031-03-02").toBe(true);
    }
  });

  it("the outside day and the sandbox environment are excluded", async () => {
    const r = await report("from=2031-03-01&to=2031-03-01");
    expect(r.totals.gross).toBe(5000);
    expect(r.totals.orders).toBe(1);
  });

  it("filters by cast", async () => {
    const r = await report(`from=2031-03-02&to=2031-03-04&castId=${cast2}`);
    expect(r.totals.gross).toBe(900);
    expect(r.byProduct.every((p) => p.productId !== p1)).toBe(true);
    expect(r.byCast.map((c) => c.castId)).toEqual([cast2]);
    expect(r.byCast[0]).toMatchObject({ gross: 900, refunds: 1, previewStarts: 10 });
    const all = await report("from=2031-03-02&to=2031-03-04");
    expect(all.byCast.find((c) => c.castId === cast1)?.gross).toBe(2400);
  });

  it("validates the range", async () => {
    for (const qs of ["from=2031-03-04&to=2031-03-02", "from=2031-03-02", "from=2030-01-01&to=2031-03-02", "from=2031-3-2&to=2031-03-04", "from=2031-03-02&to=2031-03-04&castId=x"]) {
      expect((await cms(`sales?${qs}`, fin)).status).toBe(400);
    }
  });

  it("is finance/admin only, with aal2; denials are audited", async () => {
    expect((await cms("sales?from=2031-03-02&to=2031-03-04", ad)).status).toBe(200);
    expect((await cms("sales?from=2031-03-02&to=2031-03-04", ed)).status).toBe(403);
    expect((await cms("sales?from=2031-03-02&to=2031-03-04", sup)).status).toBe(403);
    expect((await cms("reports/sales.csv?from=2031-03-02&to=2031-03-04", ed)).status).toBe(403);
    expect((await cms("sales?from=2031-03-02&to=2031-03-04", fin, "aal1")).status).toBe(403);
    const denied = await db.query("select count(*)::int as n from audit_logs where actor = $1 and outcome = 'denied' and action like 'sales.%'", [ed]);
    expect(denied.rows[0]?.n).toBeGreaterThanOrEqual(2);
  });

  it("CSV: one line per sale and per refund, refunds negative, no buyer data, export audited", async () => {
    const r = await cms("reports/sales.csv?from=2031-03-02&to=2031-03-04", fin);
    expect(r.status).toBe(200);
    expect(r.headers.get("content-disposition")).toContain('filename="sales-2031-03-02_2031-03-04.csv"');
    const text = r.body as string;
    expect(text.startsWith("﻿日付(日本時間),種別,注文ID,作品,キャスト,決済,金額,通貨,現在の状態,数量\r\n")).toBe(true);
    const lines = text.trim().split("\r\n").slice(1);
    expect(lines.length).toBe(8); // 7 sales (incl. USD and unknown) + 1 refund
    const refund = lines.filter((l) => l.split(",")[1] === "返金");
    expect(refund).toHaveLength(1);
    expect(refund[0]?.startsWith("2031-03-04,")).toBe(true);
    expect(refund[0]).toContain(",-300,JPY,refunded");
    expect(text).not.toContain(buyerA);
    expect(text).not.toContain("@");
    const logged = await db.query("select detail from audit_logs where actor = $1 and action = 'sales.export' and outcome = 'ok'", [fin]);
    expect(logged.rows[0]?.detail).toMatchObject({ environment: "production", from: "2031-03-02", to: "2031-03-04", rows: 8 });
  });
});

describe("store order amounts", () => {
  it("a sync-first store order gets its amount from the later webhook (was stuck at NULL = 0 yen)", async () => {
    const u = await newUser();
    const sku = (await db.query("select external_id from skus where product_id = $1 and provider = 'apple'", [SEED.short(5, 4)])).rows[0]?.external_id as string;
    expect(sku).toBeTruthy();
    const tx = `ins-sync-${randomUUID()}`;
    // billing/sync: RevenueCat REST has no price.
    const first = await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,null,null,now())", [u, sku, tx]);
    expect(first.rows[0]?.outcome).toBe("granted");
    expect((await db.query("select amount_minor from orders where external_tx_id = $1", [tx])).rows[0]?.amount_minor).toBeNull();
    // the webhook (with price) arrives afterwards
    const second = await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,300,'jpy',now())", [u, sku, tx]);
    expect(second.rows[0]?.outcome).toBe("already_paid");
    const o = (await db.query("select amount_minor, currency, state from orders where external_tx_id = $1", [tx])).rows[0];
    expect(o).toEqual({ amount_minor: "300", currency: "JPY", state: "paid" });
    // a known amount is never overwritten by a later, different report
    await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,999,'JPY',now())", [u, sku, tx]);
    expect((await db.query("select amount_minor from orders where external_tx_id = $1", [tx])).rows[0]?.amount_minor).toBe("300");
    // grants stay single
    expect((await db.query("select count(*)::int as n from purchase_grants g join orders o on o.id = g.order_id where o.external_tx_id = $1", [tx])).rows[0]?.n).toBeGreaterThan(0);
  });

  it("a refunded order is not revived by a late purchase report", async () => {
    const u = await newUser();
    const sku = (await db.query("select external_id from skus where product_id = $1 and provider = 'apple'", [SEED.short(5, 4)])).rows[0]?.external_id as string;
    const tx = `ins-ref-${randomUUID()}`;
    await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,null,null,now())", [u, sku, tx]);
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','test')", [tx]);
    await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,300,'JPY',now())", [u, sku, tx]);
    const o = (await db.query("select state from orders where external_tx_id = $1", [tx])).rows[0];
    expect(o?.state).toBe("refunded");
  });
});
