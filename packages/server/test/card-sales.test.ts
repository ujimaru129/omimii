import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AdminCardBatch, type AdminCardSale, type RoyaltyStatement, deriveCardCode } from "@mimii/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { adminApi, createFileStore, redeemCard } from "../src/index";
import { SEED, db, makeDeps, newUser, post, tokenFor } from "./helpers";

// Card sales (ADR-0040 §15): royalties are paid on every card sold (by hand or through shops), recorded in
// the CMS; the redemption of such a card is not counted again. Sandbox, with products of their own.

const SECRET = new Uint8Array(32).fill(43);
const { deps } = makeDeps({ downloadCardsEnabled: true, cardCodeSecret: SECRET });
const store = createFileStore({ root: mkdtempSync(join(tmpdir(), "card-sales-")), baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
const admin = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store,
  downloadCardsEnabled: true, cardCodeSecret: SECRET, webBaseUrl: "https://web.test" });

async function cms(method: string, path: string, user: string, body?: unknown) {
  const [p] = path.split("?");
  const res = await admin(
    new Request(`https://api.test/v1/admin/${path}`, {
      method,
      headers: { authorization: `Bearer ${await tokenFor(user, { aal: "aal2" })}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    (p ?? "").split("/"),
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
async function staff(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}

const tag = randomUUID().slice(0, 8);
const today = () => new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10);
const month = () => today().slice(0, 7);
let fin: string, sup: string, ed: string, cast: string;

async function product(castId = cast): Promise<string> {
  const id = randomUUID();
  await db.query(
    "insert into products(id, slug, title, cast_id, kind, price_jpy, status) values ($1,$2,$3,$4,'short',1100,'draft')",
    [id, `cs-${id.slice(0, 8)}`, `カード販売の作品${id.slice(0, 4)}`, castId],
  );
  await db.query("insert into product_tracks(product_id, track_id, position) select $1, track_id, position from product_tracks where product_id = $2", [id, SEED.short(1, 1)]);
  await db.query("update products set status = 'published', published_at = now() where id = $1", [id]);
  return id;
}
async function issue(quantity: number, unitPriceJpy = 1000, castId = cast): Promise<AdminCardBatch> {
  const r = await cms("POST", "cards/batches", fin, { productId: await product(castId), label: "販売テスト", quantity, unitPriceJpy, expiresAt: null });
  expect(r.status).toBe(201);
  return r.body as AdminCardBatch;
}
const sale = (b: AdminCardBatch, over: Record<string, unknown> = {}, user = fin) =>
  cms("POST", `cards/batches/${b.id}/sales`, user, { kind: "sale", channel: "direct", soldOn: today(), quantity: 1, unitAmountJpy: 1100, ...over });
const events = async (id: string) =>
  (await db.query("select * from royalty_live_events('sandbox') where order_id = $1 order by kind desc", [id])).rows;

beforeAll(async () => {
  [fin, sup, ed] = [await staff("finance"), await staff("support"), await staff("editor")];
  cast = (await db.query<{ id: string }>("insert into casts(slug, name) values ($1,$2) returning id", [`cs-${tag}`, `カード販売の人${tag}`])).rows[0]?.id as string;
  await db.query(
    "insert into cast_contracts(cast_id, adult_verified, starts_at, terms_ref, royalty_bps) values ($1, true, '2020-01-01', 'IT', 2000)",
    [cast],
  );
});

describe("recording card sales", () => {
  it("finance records sales and returns, never more than the cards that can be sold", async () => {
    const b = await issue(5);
    expect(b).toMatchObject({ sold: 0, soldAmount: 0, sellable: 5 });
    expect((await cms("GET", `cards/batches/${b.id}/sales`, sup)).status).toBe(403);
    expect((await sale(b, {}, ed)).status).toBe(403);
    expect((await sale(b, {}, sup)).status).toBe(403);

    const first = await sale(b, { quantity: 3 });
    expect(first.status).toBe(201);
    expect(first.body.batch).toMatchObject({ sold: 3, soldAmount: 3300 });
    expect(first.body.sale).toMatchObject({ kind: "sale", channel: "direct", soldOn: today(), quantity: 3, amount: 3300, locked: false });

    const tooMany = await sale(b, { quantity: 3, channel: "shop" });
    expect(tooMany).toMatchObject({ status: 409, body: { error: { reason: "more_than_issued" } } });
    // A card voided on its own (a misprint) cannot be sold.
    const card = (await db.query("select id from card_codes where batch_id = $1 and serial = 5", [b.id])).rows[0].id;
    expect((await cms("POST", `cards/${card}/void`, sup, { reason: "印刷ミスのため" })).status).toBe(200);
    expect((await sale(b, { quantity: 2 })).body.error.reason).toBe("more_than_issued");
    const last = await sale(b, { quantity: 1, channel: "shop", unitAmountJpy: 770, counterparty: "テスト書店" });
    expect(last.status).toBe(201);
    // The batch list says the same as the check: 5 issued − 1 voided = 4 can sell, 4 sold, none left.
    expect(last.body.batch).toMatchObject({ sellable: 4, sold: 4 });

    expect((await sale(b, { kind: "return", quantity: 5 })).body.error.reason).toBe("more_than_sold");
    const ret = await sale(b, { kind: "return", channel: "shop", quantity: 1, unitAmountJpy: 770, counterparty: "テスト書店", note: "売れ残り" });
    expect(ret.status).toBe(201);
    expect(ret.body.batch).toMatchObject({ sold: 3, soldAmount: 3300 });
    expect(ret.body.sale).toMatchObject({ kind: "return", amount: -770, counterparty: "テスト書店", note: "売れ残り" });

    // Dates: not in the future, not before the batch was issued.
    const tomorrow = new Date(Date.now() + 33 * 3_600_000).toISOString().slice(0, 10);
    expect((await sale(b, { soldOn: tomorrow })).status).toBe(400);
    expect((await sale(b, { soldOn: "2001-01-01" })).status).toBe(400);
    expect((await sale(b, { quantity: 0 })).status).toBe(400);
    expect((await sale(b, { counterparty: "書店\u0007" })).status).toBe(400);
    expect((await sale(b, { channel: "web" })).status).toBe(400);

    const list = (await cms("GET", `cards/batches/${b.id}/sales`, fin)).body.items as AdminCardSale[];
    expect(list.map((x) => [x.kind, x.quantity, x.amount])).toEqual(
      expect.arrayContaining([["sale", 3, 3300], ["sale", 1, 770], ["return", 1, -770]]),
    );
    expect(list).toHaveLength(3);
    const audit = await db.query("select action from audit_logs where actor = $1 and entity_id = $2 and action like 'card.sale%' order by created_at", [fin, b.id]);
    expect(audit.rows.map((r) => r.action)).toEqual(["card.sale", "card.sale", "card.sale_return"]);
  });

  it("deletes a mistaken record, but not a sale whose return would be left over", async () => {
    const b = await issue(2);
    const s = (await sale(b, { quantity: 2 })).body.sale as AdminCardSale;
    const r = (await sale(b, { kind: "return", quantity: 2 })).body.sale as AdminCardSale;
    expect((await cms("DELETE", `cards/sales/${s.id}`, sup)).status).toBe(403);
    expect((await cms("DELETE", `cards/sales/${s.id}`, fin)).body.error.reason).toBe("returns_exceed_sales");
    expect((await cms("DELETE", `cards/sales/${r.id}`, fin)).body.batch).toMatchObject({ sold: 2 });
    expect((await cms("DELETE", `cards/sales/${s.id}`, fin)).body.batch).toMatchObject({ sold: 0, soldAmount: 0 });
    expect((await cms("DELETE", `cards/sales/${s.id}`, fin)).status).toBe(404);
    expect((await cms("DELETE", "cards/sales/not-a-uuid", fin)).status).toBe(404);
    const audit = await db.query("select detail from audit_logs where actor = $1 and action = 'card.sale_delete' and entity_id = $2", [fin, b.id]);
    expect(audit.rows.map((x) => x.detail.kind).sort()).toEqual(["return", "sale"]);
  });

  it("a voided batch takes no new sale, but a shop can still return cards", async () => {
    const b = await issue(3);
    await sale(b, { quantity: 2, channel: "shop" });
    expect((await cms("POST", `cards/batches/${b.id}/void`, sup, { reason: "盗難のため" })).status).toBe(200);
    expect((await sale(b)).body.error.reason).toBe("batch_void");
    // Voiding the whole batch voids its unused cards, but they are not "voided one by one": sellable stays 3.
    const listed = ((await cms("GET", "cards", fin)).body.batches as { id: string; sellable: number; voided: number }[]).find((x) => x.id === b.id);
    expect(listed).toMatchObject({ sellable: 3, voided: 3 });
    expect((await sale(b, { kind: "return", channel: "shop", quantity: 1 })).status).toBe(201);
  });
});

describe("royalties on cards sold", () => {
  it("counts a sold card when sold, on the list price, not again when it is redeemed; a return is taken back", async () => {
    const b = await issue(4, 1100); // list price 1,100 yen (tax included)
    // Sold through a shop at 770 a card: the royalty is still on the list price, and 770 is on no statement.
    const s = (await sale(b, { quantity: 2, channel: "shop", unitAmountJpy: 770, counterparty: "テスト書店" })).body.sale as AdminCardSale;
    expect(s).toMatchObject({ amount: 1540, royaltyBps: null });
    expect(await events(s.id)).toMatchObject([{
      kind: "sale", provider: "card", cast_id: cast, gross: "2200", tax: "200", fee: "0", net: "2000", base: "2000",
      rate_bps: 2000, royalty_base: "gross", royalty_e4: "4000000", in_period: true, review: null, fee_source: "estimate",
    }]);
    // No fee on a card sale (the old card fee setting is not used).
    await db.query("update settlement_settings set fee_card_bps = 1000 where id");
    try {
      expect(await events(s.id)).toMatchObject([{ fee: "0", base: "2000" }]);
    } finally {
      await db.query("update settlement_settings set fee_card_bps = 0 where id");
    }

    const u = await newUser();
    const res = await redeemCard(deps)(post("/v1/cards/redeem", { code: await deriveCardCode(SECRET, b.id, 1) }, { authorization: `Bearer ${await tokenFor(u)}` }));
    expect((await res.json()).outcome).toBe("redeemed");
    const order = (await db.query("select order_id from card_codes where batch_id = $1 and serial = 1", [b.id])).rows[0].order_id;
    expect(order).toBeTruthy();
    expect(await events(order)).toEqual([]); // the grant is made, the royalty is not counted twice

    // The talent's card rate (set on the royalty screen) applies to the records without a rate of their own;
    // a record may carry its own rate (another shop, another wholesale price).
    expect((await cms("PUT", "royalties/card-rates", fin, { castId: cast, cardRoyaltyBps: 1500 })).status).toBe(200);
    try {
      expect(await events(s.id)).toMatchObject([{ rate_bps: 1500, royalty_e4: "3000000" }]);
      const own = (await sale(b, { quantity: 1, channel: "shop", unitAmountJpy: 600, royaltyBps: 3000 })).body.sale as AdminCardSale;
      expect(own.royaltyBps).toBe(3000);
      expect(await events(own.id)).toMatchObject([{ gross: "1100", base: "1000", rate_bps: 3000, royalty_e4: "3000000" }]);
      const r = (await sale(b, { kind: "return", channel: "shop", quantity: 1, unitAmountJpy: 770 })).body.sale as AdminCardSale;
      expect(await events(r.id)).toMatchObject([{ kind: "refund", gross: "-1100", tax: "-100", base: "-1000", rate_bps: 1500, royalty_e4: "-1500000" }]);

      const st = (await cms("GET", `royalties/statement?month=${month()}`, fin)).body as RoyaltyStatement;
      const row = st.casts.find((c) => c.castId === cast);
      const lines = row?.lines.filter((l) => l.provider === "card" && l.productId === b.productId) ?? [];
      expect(lines).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: "sale", sales: 1, gross: 2200, rateBps: 1500 }),
        expect.objectContaining({ kind: "sale", sales: 1, gross: 1100, rateBps: 3000 }),
        expect.objectContaining({ kind: "refund", refunds: 1, gross: -1100, rateBps: 1500 }),
      ]));
      // What the shops paid is not on the statement.
      expect(JSON.stringify(lines)).not.toMatch(/1540|770|600/);
    } finally {
      await db.query("update cast_contracts set card_royalty_bps = null where cast_id = $1", [cast]);
    }
  });

  it("sets a talent's card rate on the royalty screen: finance only, on the current contract", async () => {
    expect((await cms("PUT", "royalties/card-rates", sup, { castId: cast, cardRoyaltyBps: 1000 })).status).toBe(403);
    expect((await cms("PUT", "royalties/card-rates", ed, { castId: cast, cardRoyaltyBps: 1000 })).status).toBe(403);
    expect((await cms("GET", "royalties/card-rates", sup)).status).toBe(403);
    expect((await cms("PUT", "royalties/card-rates", fin, { castId: cast, cardRoyaltyBps: 10001 })).status).toBe(400);
    const lonely = (await db.query<{ id: string }>("insert into casts(slug, name) values ($1,$2) returning id", [`cs-nc-${tag}`, `契約なし${tag}`])).rows[0]?.id;
    expect((await cms("PUT", "royalties/card-rates", fin, { castId: lonely, cardRoyaltyBps: 1000 })).body.error.reason).toBe("no_contract");
    try {
      const r = await cms("PUT", "royalties/card-rates", fin, { castId: cast, cardRoyaltyBps: 1250 });
      expect(r.body.items.find((x: { castId: string }) => x.castId === cast)).toMatchObject({ royaltyBps: 2000, cardRoyaltyBps: 1250 });
      const audit = await db.query("select detail from audit_logs where actor = $1 and action = 'contract.card_rate' order by created_at desc limit 1", [fin]);
      expect(audit.rows[0]?.detail).toMatchObject({ cast_id: cast, after: 1250 });
      // The recording form shows the rate that will apply.
      const b = await issue(1);
      expect((await cms("GET", `cards/batches/${b.id}/sales`, fin)).body.rate).toEqual({ royaltyBps: 2000, cardRoyaltyBps: 1250 });
      expect((await sale(b, { royaltyBps: 10001 })).status).toBe(400);
    } finally {
      await db.query("update cast_contracts set card_royalty_bps = null where cast_id = $1", [cast]);
    }
  });

  it("counts a record on the day booked (the statement), keeps the day sold, and takes no sale after the cards expired", async () => {
    const b = await issue(10, 1100);
    const daysAgo = (n: number) => new Date(Date.now() + 9 * 3_600_000 - n * 86_400_000).toISOString().slice(0, 10);
    await db.query("update card_batches set created_at = now() - interval '40 days' where id = $1", [b.id]);
    // A shop's statement that came late: sold 35 days ago, booked today (the default).
    const late = await sale(b, { channel: "shop", soldOn: daysAgo(35), quantity: 2, counterparty: "遅れた書店" });
    expect(late.status).toBe(201);
    expect(late.body.sale).toMatchObject({ soldOn: daysAgo(35), bookedOn: today() });
    const ev = await events(late.body.sale.id);
    expect(ev).toHaveLength(1);
    const nat = (await db.query("select to_char(natural_month, 'YYYY-MM') as m from royalty_live_events('sandbox') where order_id = $1", [late.body.sale.id])).rows[0].m;
    expect(nat).toBe(month());
    const sum = (await cms("GET", `cards/sales/summary?month=${month()}`, fin)).body;
    expect(sum.rows).toEqual(expect.arrayContaining([expect.objectContaining({ counterparty: "遅れた書店", sold: 2 })]));
    // A day booked in the past keeps its own month; never sold after booked, never booked in the future.
    const booked = await sale(b, { soldOn: daysAgo(3), bookedOn: daysAgo(2) });
    expect(booked.body.sale).toMatchObject({ soldOn: daysAgo(3), bookedOn: daysAgo(2) });
    expect((await sale(b, { soldOn: daysAgo(1), bookedOn: daysAgo(2) })).status).toBe(400);
    const tomorrow = new Date(Date.now() + 33 * 3_600_000).toISOString().slice(0, 10);
    expect((await sale(b, { soldOn: today(), bookedOn: tomorrow })).status).toBe(400);
    // Expired 10 days ago: a card left unsold was never delivered. A sale before the expiry still counts when its
    // statement comes; a sale after it is refused; a return is still taken.
    await db.query("update card_batches set expires_at = now() - interval '10 days' where id = $1", [b.id]);
    expect((await sale(b, { soldOn: daysAgo(5) })).body.error).toMatchObject({ reason: "batch_expired" });
    expect((await sale(b, { soldOn: daysAgo(15) })).status).toBe(201);
    expect((await sale(b, { kind: "return", channel: "shop", soldOn: daysAgo(5), counterparty: "遅れた書店" })).status).toBe(201);
    const list = (await cms("GET", `cards/batches/${b.id}/sales`, fin)).body.items as AdminCardSale[];
    expect(list[list.length - 1]).toMatchObject({ bookedOn: daysAgo(2) });
  });

  it("never books a record in a closed royalty month", async () => {
    const b = await issue(1, 1100);
    const c = await db.connect();
    try {
      await c.query("begin");
      const last = (await c.query("select (date_trunc('month', (now() at time zone 'Asia/Tokyo'))::date - interval '1 month')::date as m")).rows[0].m;
      const lastDay = (await c.query("select to_char($1::date + 3, 'YYYY-MM-DD') as d", [last])).rows[0].d as string;
      await c.query("update card_batches set created_at = $2::date - interval '10 days' where id = $1", [b.id, last]);
      await c.query("insert into royalty_closings(environment, month, closed_by, settings) values ('sandbox', $1::date, $2, '{}') on conflict do nothing", [last, fin]);
      await c.query("savepoint s");
      await expect(c.query("select public.admin_record_card_sale($1,'sandbox',$2,'sale','direct',$3::date,1,1100,null,null,null,$3::date)", [fin, b.id, lastDay]))
        .rejects.toThrow(/month_closed/);
      await c.query("rollback to savepoint s");
      // Sold in the closed month, booked today: counted now.
      const id = (await c.query("select public.admin_record_card_sale($1,'sandbox',$2,'sale','direct',$3::date,1,1100,null,null,null,null) as id", [fin, b.id, lastDay])).rows[0].id;
      const at = (await c.query("select to_char(booked_on, 'YYYY-MM') as m from card_sales where id = $1", [id])).rows[0].m;
      expect(at).toBe(month());
    } finally {
      await c.query("rollback");
      c.release();
    }
  });

  it("a record in a closed month is frozen: kept in that month, not counted again, not deleted", async () => {
    const b = await issue(1, 1100);
    const c = await db.connect();
    try {
      await c.query("begin");
      // Make last month the first open one, and the batch old enough to have sold in it.
      const last = (await c.query("select (date_trunc('month', (now() at time zone 'Asia/Tokyo'))::date - interval '1 month')::date as m")).rows[0].m;
      const lastDay = (await c.query("select to_char($1::date + 3, 'YYYY-MM-DD') as d", [last])).rows[0].d as string;
      await c.query("update card_batches set created_at = $2::date - interval '10 days' where id = $1", [b.id, last]);
      await c.query("insert into royalty_closings(environment, month, closed_by, settings) values ('sandbox', $1::date - interval '1 month', $2, '{}')", [last, fin]);
      const id = (await c.query(
        "select public.admin_record_card_sale($1,'sandbox',$2,'sale','direct',$3::date,1,1100,null,null,null,$3::date) as id", [fin, b.id, lastDay],
      )).rows[0].id;
      await c.query("select public.admin_close_royalty_month($1,'sandbox',$2::date)", [fin, last]);
      const frozen = (await c.query("select order_id, card_sale_id, kind, gross from royalty_entries where card_sale_id = $1", [id])).rows;
      expect(frozen).toMatchObject([{ order_id: null, card_sale_id: id, kind: "sale", gross: "1100" }]);
      const inMonth = (await c.query("select order_id from royalty_events('sandbox', $1::date) where order_id = $2", [last, id])).rows;
      expect(inMonth).toHaveLength(1);
      const open = (await c.query("select 1 from royalty_open_events('sandbox', date_trunc('month', now())::date, date_trunc('month', now())::date) where order_id = $1", [id])).rows;
      expect(open).toHaveLength(0);
      await c.query("savepoint del");
      await expect(c.query("select public.admin_delete_card_sale($1,'sandbox',$2)", [fin, id])).rejects.toThrow(/month_closed/);
      await c.query("rollback to savepoint del");
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});

describe("card sales by shop", () => {
  it("sums each shop's sales and returns for a month, one name per shop, and writes the CSV", async () => {
    const [b1, b2] = [await issue(10), await issue(10)];
    const shop = `テスト書店${tag}`;
    // The same shop typed three ways: half-width katakana and stray spaces become one name (NFKC, trimmed).
    const half = shop.replace("テスト", "ﾃｽﾄ");
    for (const [b, over] of [
      [b1, { channel: "shop", quantity: 2, unitAmountJpy: 770, counterparty: shop }],
      [b1, { channel: "shop", quantity: 1, unitAmountJpy: 770, counterparty: ` ${half} ` }],
      [b1, { kind: "return", channel: "shop", quantity: 1, unitAmountJpy: 770, counterparty: shop }],
      [b1, { quantity: 1, unitAmountJpy: 1100 }],
      [b2, { channel: "shop", quantity: 2, unitAmountJpy: 800, counterparty: shop }],
    ] as const) expect((await sale(b, over)).status).toBe(201);

    expect((await cms("GET", "cards/sales/summary", sup)).status).toBe(403);
    expect((await cms("GET", "cards/sales/summary?month=2026-13", fin)).status).toBe(400);
    const sum = (await cms("GET", `cards/sales/summary?month=${month()}`, fin)).body;
    expect(sum.month).toBe(month());
    expect(sum.months).toContain(month());
    const mine = sum.rows.filter((x: { batchId: string }) => x.batchId === b1.id || x.batchId === b2.id);
    // Shops first; within a shop, by the work's title.
    const shopRows = [[b1, 3, 1, 2, 1540], [b2, 2, 0, 2, 1600]] as const;
    const sorted = [...shopRows].sort((a, b) => (a[0].productTitle < b[0].productTitle ? -1 : 1));
    expect(mine.map((x: Record<string, unknown>) => [x.channel, x.counterparty, x.batchRef, x.sold, x.returned, x.net, x.amount])).toEqual([
      ...sorted.map(([b, ...n]) => ["shop", shop, b.ref, ...n]),
      ["direct", null, b1.ref, 1, 0, 1, 1100],
    ]);
    expect(sum.total.amount).toBe(sum.rows.reduce((t: number, x: { amount: number }) => t + x.amount, 0));
    // Nothing for a month with no records; "all" has everything.
    expect((await cms("GET", "cards/sales/summary?month=2001-01", fin)).body.rows).toEqual([]);
    const all = (await cms("GET", "cards/sales/summary?month=all", fin)).body;
    expect(all.rows.filter((x: { batchId: string }) => x.batchId === b1.id)).toHaveLength(2);

    // Names recorded before are offered when recording, once each.
    const names = (await cms("GET", `cards/batches/${b2.id}/sales`, fin)).body.counterparties as string[];
    expect(names.filter((n) => n === shop)).toHaveLength(1);
    expect(names).not.toContain(half);

    const res = await admin(
      new Request(`https://api.test/v1/admin/cards/sales/summary?month=${month()}&format=csv`, {
        headers: { authorization: `Bearer ${await tokenFor(fin, { aal: "aal2" })}` },
      }),
      ["cards", "sales", "summary"],
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain(`card-sales-${month()}.csv`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]); // BOM, so Excel reads it as UTF-8
    const lines = new TextDecoder().decode(bytes).trim().split("\r\n");
    expect(lines[0]).toBe("期間,売り先,お店・イベント名,作品,ロット,ロット名,販売（枚）,返品（枚）,差し引き（枚）,金額（税込・円）");
    expect(lines).toContain(`${month()},お店（卸・委託）,${shop},${b1.productTitle},${b1.ref},販売テスト,3,1,2,1540`);
    expect(lines.at(-1)).toMatch(new RegExp(`^${month()},合計,,,,,`));
    const audit = await db.query("select detail from audit_logs where actor = $1 and action = 'card.sale_export' order by created_at desc limit 1", [fin]);
    expect(audit.rows[0]?.detail).toMatchObject({ month: month(), environment: "sandbox" });
  });
});

describe("the sales screen", () => {
  it("counts cards sold (recorded) in cards at the list price, never the redemption; a shop's return is a refund", async () => {
    const own = (await db.query<{ id: string }>("insert into casts(slug, name) values ($1,$2) returning id", [`cs-sv-${tag}`, `売上画面の人${tag}`])).rows[0]?.id as string;
    const b = await issue(5, 1100, own);
    expect((await sale(b, { quantity: 3, channel: "shop", unitAmountJpy: 700 })).status).toBe(201);
    expect((await sale(b, { kind: "return", channel: "shop", quantity: 1, unitAmountJpy: 700 })).status).toBe(201);
    const u = await newUser();
    await redeemCard(deps)(post("/v1/cards/redeem", { code: await deriveCardCode(SECRET, b.id, 1) }, { authorization: `Bearer ${await tokenFor(u)}` }));
    const r = (await cms("GET", `sales?from=${today()}&to=${today()}&castId=${own}`, fin)).body;
    expect(r.totals).toMatchObject({ gross: 3300, orders: 3, refunds: 1, refundAmount: 1100, netOfRefunds: 2200 });
    expect(r.byProvider).toEqual([{ provider: "card", gross: 3300, orders: 3 }]);
    expect(r.daily.at(-1)).toMatchObject({ day: today(), gross: 3300, orders: 3, refundAmount: 1100 });
    expect(r.byCast).toMatchObject([{ castId: own, gross: 3300, orders: 3, refunds: 1, refundAmount: 1100 }]);
    expect(JSON.stringify(r)).not.toMatch(/2100|700/); // the shop's price is not on the sales screen

    const res = await admin(
      new Request(`https://api.test/v1/admin/reports/sales.csv?from=${today()}&to=${today()}&castId=${own}`, {
        headers: { authorization: `Bearer ${await tokenFor(fin, { aal: "aal2" })}` },
      }),
      ["reports", "sales.csv"],
    );
    const lines = (await res.text()).trim().split("\r\n").slice(1);
    expect(lines.filter((l) => l.includes("カードの販売（記録）"))).toEqual([expect.stringMatching(/,ダウンロードカード,3300,JPY,カードの販売（記録）,3$/)]);
    expect(lines.filter((l) => l.includes("カードの返品（記録）"))).toEqual([expect.stringMatching(/^[^,]+,返金,.*,ダウンロードカード,-1100,JPY,カードの返品（記録）,1$/)]);
    expect(lines).toHaveLength(2); // the sale and the return; the redemption is not a sale
  });
});

