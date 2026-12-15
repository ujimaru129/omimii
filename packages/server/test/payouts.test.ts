import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PayoutImportResult, PayoutIssue, PayoutReportSummary, RoyaltyCastRow, RoyaltyStatement } from "@mimii/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { adminApi, createFileStore } from "../src/index";
import { db, makeDeps, newUser, tokenFor } from "./helpers";

// Payout reports (ADR-0017): import → reconcile with orders → actual fees in the royalty statement;
// adjustments and carrying a negative month. Uses production and months in 2022 so that other
// files' orders (2020 royalties, sandbox "now") do not mix in; closing runs in a rolled-back transaction.

const { deps } = makeDeps();
const store = createFileStore({ root: mkdtempSync(join(tmpdir(), "pay-")), baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
const admin = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "production", publicBaseUrl: "https://public.test", store });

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
let fin: string, ed: string, sup: string;
let cast: string, castN: string, prod: string, sku: string;
const pi = (n: string) => `pi_${n}_${tag}`;
const gpa = `GPA.${tag}-0000-0000-00001`;
const appleSku = `omi_pay_${tag}`;

async function order(provider: "apple" | "google" | "stripe", tx: string, amount: number, paidAt: string, skuId: string | null = null) {
  const r = await db.query<{ id: string }>(
    `insert into orders(product_id, sku_id, provider, external_tx_id, state, amount_minor, currency, environment, paid_at)
     values ($1,$2,$3,$4,'paid',$5,'JPY','production',$6) returning id`,
    [prod, skuId, provider, tx, amount, paidAt],
  );
  return r.rows[0]?.id as string;
}

const stripeCsv = (rows: string[][]) =>
  [["balance_transaction_id", "created_utc", "currency", "gross", "fee", "net", "reporting_category", "customer_email", "payment_intent_id"], ...rows]
    .map((r) => r.join(","))
    .join("\r\n");

const statement = async (month: string) => (await cms("GET", `royalties/statement?month=${month}`, fin)).body as RoyaltyStatement;
const rowOf = (s: RoyaltyStatement, c: string) => s.casts.find((r) => r.castId === c) as RoyaltyCastRow;
const issues = async (q = "") => (await cms("GET", `payouts/issues${q}`, fin)).body.items as PayoutIssue[];
const mine = (all: PayoutIssue[]) => all.filter((i) => (i.ref ?? i.sku ?? "").includes(tag));

const ids: Record<string, string> = {};
let stripeReport: PayoutReportSummary;

beforeAll(async () => {
  [fin, ed, sup] = [await staff("finance"), await staff("editor"), await staff("support")];
  const mk = async (slug: string) => (await db.query<{ id: string }>("insert into casts(slug, name) values ($1,$2) returning id", [`${slug}-${tag}`, `精算${slug}${tag}`])).rows[0]?.id as string;
  cast = await mk("pay-a");
  castN = await mk("pay-n");
  prod = (await db.query<{ id: string }>(
    "insert into products(slug, title, cast_id, kind, price_jpy, published_at) values ($1,$2,$3,'short',1650,'2022-01-01T00:00:00+09:00') returning id",
    [`pay-p-${tag}`, `精算作品${tag}`, cast],
  )).rows[0]?.id as string;
  const track = (await db.query("insert into tracks(cast_id,title,duration_ms,artwork_approved) values ($1,'精算',600000,true) returning id", [cast])).rows[0].id;
  await db.query("insert into product_tracks values ($1,$2,1)", [prod, track]);
  sku = (await db.query<{ id: string }>("insert into skus(product_id, provider, external_id, active) values ($1,'apple',$2,true) returning id", [prod, appleSku])).rows[0]?.id as string;
  await db.query(
    `insert into cast_contracts(cast_id, adult_verified, starts_at, continuing_access, terms_ref, royalty_bps, royalty_base)
     values ($1, true, '2021-01-01T00:00:00+09:00', true, $2, 3000, 'net'), ($3, true, '2021-01-01T00:00:00+09:00', true, $2, 3000, 'net')`,
    [cast, `K-${tag}`, castN],
  );
  ids.a = await order("stripe", pi("A"), 1650, "2022-03-03T10:00:00+09:00");
  ids.b = await order("stripe", pi("B"), 1650, "2022-03-04T10:00:00+09:00");
  ids.c = await order("stripe", pi("C"), 1100, "2022-03-05T10:00:00+09:00");
  ids.d = await order("stripe", pi("D"), 1650, "2022-03-15T10:00:00+09:00"); // not in the report
  ids.g = await order("google", gpa, 1650, "2022-03-06T10:00:00+09:00");
  ids.p1 = await order("apple", `2000000${tag}1`, 1650, "2022-03-10T10:00:00+09:00", sku);
  ids.p2 = await order("apple", `2000000${tag}2`, 1650, "2022-03-11T10:00:00+09:00", sku);
});

describe("payout report import", () => {
  const file = stripeCsv([
    [`txn_A_${tag}`, "2022-03-03 01:00:00", "jpy", "1650.00", "59.00", "1591.00", "charge", "buyer-a@example.test", pi("A")],
    [`txn_B_${tag}`, "2022-03-04 01:00:00", "jpy", "1650.00", "59.00", "1591.00", "charge", "buyer-b@example.test", pi("B")],
    [`txn_Br_${tag}`, "2022-03-20 01:00:00", "jpy", "-1650.00", "0.00", "-1650.00", "refund", "buyer-b@example.test", pi("B")],
    [`txn_C_${tag}`, "2022-03-05 01:00:00", "jpy", "1000.00", "36.00", "964.00", "charge", "", pi("C")],
    [`txn_X_${tag}`, "2022-03-28 01:00:00", "jpy", "550.00", "20.00", "530.00", "charge", "", pi("X")],
    [`txn_P_${tag}`, "2022-03-31 01:00:00", "jpy", "-5000.00", "0.00", "-5000.00", "payout", "", ""],
  ]);

  it("is finance only; editors and support get 403", async () => {
    for (const u of [ed, sup]) {
      expect((await cms("GET", "payouts/reports", u)).status).toBe(403);
      expect((await cms("POST", "payouts/reports", u, { provider: "stripe", filename: "r.csv", content: file })).status).toBe(403);
      expect((await cms("POST", "royalties/adjustments", u, { month: "2022-03", castId: cast, agencyId: null, amount: 100, reason: "テストの調整" })).status).toBe(403);
    }
    const denied = await db.query("select count(*)::int n from audit_logs where actor = $1 and action = 'payout.import' and outcome = 'denied'", [ed]);
    expect(denied.rows[0]?.n).toBe(1);
  });

  it("rejects a file it cannot read and names the missing columns", async () => {
    const bad = await cms("POST", "payouts/reports", fin, { provider: "stripe", filename: "wrong.csv", content: "id,amount\n1,2" });
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/^missing_columns: balance_transaction_id, currency/);
  });

  it("imports a Stripe report without buyer data and reconciles it with orders", async () => {
    const r = await cms("POST", "payouts/reports", fin, { provider: "stripe", filename: `stripe-2022-03-${tag}.csv`, content: file });
    expect(r.status).toBe(201);
    const res = r.body as PayoutImportResult;
    stripeReport = res.report;
    expect(res).toMatchObject({ inserted: 5, duplicates: 0 });
    expect(res.report).toMatchObject({ provider: "stripe", periodStart: "2022-03-03", periodEnd: "2022-03-28", lines: 5, skipped: { other_type: 1 }, gross: 3200, fee: 174, payout: 3026 });
    const stored = await db.query("select row_to_json(l)::text t from payout_lines l where report_id = $1", [res.report.id]);
    expect(stored.rows.map((x) => x.t).join()).not.toMatch(/example\.test/);

    const found = mine(await issues());
    const by = (kind: string) => found.filter((i) => i.kind === kind);
    expect(by("not_found").map((i) => i.ref)).toEqual([pi("X")]);
    expect(by("amount_mismatch")).toEqual([expect.objectContaining({ ref: pi("C"), orderId: ids.c, reportAmount: 1000, orderAmount: 1100 })]);
    expect(by("refund_missing")).toEqual([expect.objectContaining({ ref: pi("B"), orderId: ids.b, orderState: "paid" })]);
    expect(by("not_in_report")).toEqual([expect.objectContaining({ ref: pi("D"), orderId: ids.d })]);
    // a report never revokes access by itself
    expect((await db.query("select state, refunded_at from orders where id = $1", [ids.b])).rows[0]).toEqual({ state: "paid", refunded_at: null });
  });

  it("uses the actual fee where the amounts agree and the estimate elsewhere", async () => {
    const s = await statement("2022-03");
    const lines = rowOf(s, cast).lines.filter((l) => l.provider === "stripe");
    const actual = lines.find((l) => l.feeSource === "actual");
    const estimate = lines.find((l) => l.feeSource === "estimate");
    // A and B: 1650 − 150 − 59 = 1441 each
    expect(actual).toMatchObject({ sales: 2, gross: 3300, tax: 300, fee: 118, net: 2882, royaltyE4: 2882 * 3000 });
    // C (amount differs) and D (not in report): 3.6% estimate
    expect(estimate).toMatchObject({ sales: 2, gross: 2750, fee: 59 + 39 });
    expect(s.coverage.find((c) => c.provider === "stripe")).toEqual({ provider: "stripe", sales: 4, actual: 2 });
    expect(s.payoutIssues).toBeGreaterThanOrEqual(4);
  });

  it("refuses the same file twice and does not count lines from overlapping files twice", async () => {
    const again = await cms("POST", "payouts/reports", fin, { provider: "stripe", filename: "again.csv", content: file });
    expect(again.status).toBe(409);
    expect(again.body.error.reason).toBe("report_duplicate");
    const sameLines = await cms("POST", "payouts/reports", fin, { provider: "stripe", filename: "same.csv", content: `${file}\r\n` + "\r\n" });
    expect(sameLines.status).toBe(409); // different bytes, but every line was imported already
    const overlap = stripeCsv([
      [`txn_A_${tag}`, "2022-03-03 01:00:00", "jpy", "1650.00", "59.00", "1591.00", "charge", "", pi("A")],
      [`txn_E_${tag}`, "2022-04-02 01:00:00", "jpy", "1650.00", "59.00", "1591.00", "charge", "", pi("E")],
    ]);
    const r = await cms("POST", "payouts/reports", fin, { provider: "stripe", filename: "overlap.csv", content: overlap });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ inserted: 1, duplicates: 1 });
    expect(rowOf(await statement("2022-03"), cast).lines.find((l) => l.provider === "stripe" && l.feeSource === "actual")?.fee).toBe(118);
    // the mistaken import can be deleted while no closed month uses it
    expect((await cms("DELETE", `payouts/reports/${r.body.report.id}`, fin)).status).toBe(204);
    expect((await db.query("select count(*)::int n from audit_logs where action = 'payout.delete' and entity_id = $1", [r.body.report.id])).rows[0]?.n).toBe(1);
  });

  it("a checked issue stays listed as checked; a refund confirmed by the provider resolves refund_missing", async () => {
    const x = mine(await issues()).find((i) => i.kind === "not_found") as PayoutIssue;
    expect((await cms("POST", `payouts/lines/${x.id}/ack`, fin, { note: "短い" })).status).toBe(400);
    expect((await cms("POST", `payouts/lines/${x.id}/ack`, ed, { note: "サポートで確認済み" })).status).toBe(403);
    expect((await cms("POST", `payouts/lines/${x.id}/ack`, fin, { note: "テスト購入。返金済みで対応不要" })).status).toBe(200);
    const after = mine(await issues()).find((i) => i.id === x.id);
    expect(after?.acknowledged).toMatchObject({ note: "テスト購入。返金済みで対応不要" });
    expect(after?.acknowledged?.byEmail).toMatch(/@test\.invalid$/);

    // a refund in the report never revokes by itself: finance flags the order, checks the provider,
    // then decides on the order screen (existing review flow, audited)
    const rm = mine(await issues()).find((i) => i.kind === "refund_missing") as PayoutIssue;
    expect((await cms("POST", `payouts/lines/${rm.id}/flag`, ed)).status).toBe(403);
    expect((await cms("POST", `payouts/lines/${x.id}/flag`, fin)).status).toBe(404); // not a refund line
    const flagged = await cms("POST", `payouts/lines/${rm.id}/flag`, fin);
    expect(flagged.body).toEqual({ orderId: ids.b });
    expect((await db.query("select state, needs_review, review_note from orders where id = $1", [ids.b])).rows[0])
      .toEqual({ state: "paid", needs_review: true, review_note: "payout report refund 2022-03-03..2022-03-28 1650 JPY" });
    expect(mine(await issues()).find((i) => i.id === rm.id)).toMatchObject({ kind: "refund_missing", orderNeedsReview: true });
    const revoke = await cms("POST", `orders/${ids.b}/review`, fin, { decision: "revoke", note: "Stripe の管理画面で全額返金を確認" });
    expect(revoke.status).toBe(200);
    expect(mine(await issues()).some((i) => i.kind === "refund_missing")).toBe(false);
    const nothing = await cms("POST", `payouts/lines/${rm.id}/flag`, fin); // already revoked: nothing to flag
    expect(nothing.status).toBe(409);
    expect(nothing.body.error.reason).toBe("nothing_to_flag");
    // and the refund is deducted with the same (actual) fee as the sale
    const now = (await cms("GET", "royalties/months", fin)).body.currentMonth as string;
    const refund = rowOf(await statement(now), cast).lines.find((l) => l.kind === "refund");
    expect(refund).toMatchObject({ feeSource: "actual", gross: -1650, fee: -59, net: -1441 });
  });

  it("Google: rows of one order are summed; the fee is actual", async () => {
    const content = [
      "Description,Transaction Date,Transaction Time,Tax Type,Transaction Type,Refund Type,Product Title,Product id,Product Type,Sku Id,Hardware,Buyer Country,Buyer State,Buyer Postal Code,Buyer Currency,Amount (Buyer Currency),Currency Conversion Rate,Merchant Currency,Amount (Merchant Currency)",
      `${gpa},"Mar 6, 2022",1:00:00 AM PST,,Charge,,x,app.example,inapp,${appleSku},phone,JP,,100-0001,JPY,1650,1,JPY,1650`,
      `${gpa},"Mar 6, 2022",1:00:00 AM PST,,Google fee,,x,app.example,inapp,${appleSku},phone,JP,,100-0001,JPY,-247.5,1,JPY,-247.5`,
    ].join("\n");
    const r = await cms("POST", "payouts/reports", fin, { provider: "google", filename: "earnings_202203.csv", content });
    expect(r.status).toBe(201);
    const g = rowOf(await statement("2022-03"), cast).lines.find((l) => l.provider === "google");
    expect(g).toMatchObject({ feeSource: "actual", fee: 248, net: 1500 - 248 });
    expect(mine(await issues()).filter((i) => i.provider === "google")).toEqual([]);
  });

  it("App Store: per product and price; unit counts are compared, overlapping periods are refused", async () => {
    const head = ["Start Date", "End Date", "Vendor Identifier", "Quantity", "Partner Share", "Extended Partner Share", "Partner Share Currency", "Sales or Return", "Customer Price", "Customer Currency"];
    const line = (start: string, end: string, qty: number) => [start, end, appleSku, String(qty), "1403", String(1403 * qty), "JPY", "S", "1650", "JPY"].join("\t");
    const content = [head.join("\t"), line("02/27/2022", "04/02/2022", 3), "Total_Rows\t1"].join("\n");
    const r = await cms("POST", "payouts/reports", fin, { provider: "apple", filename: "fin_0322_JP.txt", content });
    expect(r.status).toBe(201);
    const apple = rowOf(await statement("2022-03"), cast).lines.find((l) => l.provider === "apple");
    expect(apple).toMatchObject({ feeSource: "actual", sales: 2, fee: 2 * 247 });
    const count = mine(await issues()).find((i) => i.provider === "apple");
    expect(count).toMatchObject({ kind: "count_mismatch", sku: appleSku, reportCount: 3, orderCount: 2, reportAmount: 1650 });

    const overlap = await cms("POST", "payouts/reports", fin, { provider: "apple", filename: "fin_0422_JP.txt", content: [head.join("\t"), line("03/27/2022", "04/30/2022", 1)].join("\n") });
    expect(overlap.status).toBe(409);
    expect(overlap.body.error.reason).toBe("report_overlap");
  });
});

describe("adjustments and closing", () => {
  it("finance adds and removes manual adjustments in an open month; the statement shows them", async () => {
    const bad = await cms("POST", "royalties/adjustments", fin, { month: "2022-03", castId: cast, agencyId: null, amount: 0, reason: "ゼロは不可" });
    expect(bad.status).toBe(400);
    const future = await cms("POST", "royalties/adjustments", fin, { month: "2099-01", castId: cast, agencyId: null, amount: 100, reason: "未来の月" });
    expect(future.status).toBe(400);
    // Before the next month to close (ADR-0017 §7): otherwise, before the first close, an old month
    // would move the first open month back years.
    const firstOpen = (await db.query("select to_char(royalty_first_open_month('production'), 'YYYY-MM') m")).rows[0].m;
    const old = await cms("POST", "royalties/adjustments", fin, { month: "1999-01", castId: cast, agencyId: null, amount: 100, reason: "古すぎる月" });
    // royalties.test.ts closes production months in 2020; when it ran first, 1999-01 is refused as closed.
    const closed = Number((await db.query("select count(*) n from royalty_closings where environment = 'production'")).rows[0].n) > 0;
    expect(old.status).toBe(closed ? 409 : 400);
    expect(old.body.error.message).toMatch(closed ? /closed/ : /before the next month to close/);
    expect((await db.query("select to_char(royalty_first_open_month('production'), 'YYYY-MM') m")).rows[0].m).toBe(firstOpen);
    const before = rowOf(await statement("2022-03"), cast).royalty;
    const add = await cms("POST", "royalties/adjustments", fin, { month: "2022-03", castId: cast, agencyId: null, amount: 1000, reason: "収録の追加分（契約書 K-2 による）" });
    expect(add.status).toBe(201);
    const s = await statement("2022-03");
    expect(s.canAdjust).toBe(true);
    expect(rowOf(s, cast)).toMatchObject({ adjustment: 1000, royalty: before + 1000 });
    expect(rowOf(s, cast).adjustments[0]).toMatchObject({ kind: "manual", amount: 1000, reason: "収録の追加分（契約書 K-2 による）" });
    expect((await cms("DELETE", `royalties/adjustments/${add.body.id}`, fin)).status).toBe(204);
    expect(rowOf(await statement("2022-03"), cast).adjustment).toBe(0);
    const logs = await db.query("select action from audit_logs where entity_id = $1 order by id", [add.body.id]);
    expect(logs.rows.map((x) => x.action)).toEqual(["royalty.adjust", "royalty.adjust_delete"]);
  });

  it("closing freezes actual fees, locks the report and carries a negative total into the next month", async () => {
    const c = await db.connect();
    try {
      await c.query("begin");
      // Pretend every month before 2022-03 is closed so 2022-03 is next (rolled back below).
      await c.query("insert into royalty_closings(environment, month, closed_by, settings) values ('production','2022-02-01',$1,'{}')", [fin]);
      await c.query("select admin_add_royalty_adjustment($1,'production','2022-03-01',$2,null,-500,'前月の過払いの戻し')", [fin, castN]);
      await c.query("select admin_close_royalty_month($1,'production','2022-03-01')", [fin]);

      const frozen = await c.query("select fee_source, fee_report_id, fee from royalty_entries where order_id = $1 and kind = 'sale'", [ids.a]);
      expect(frozen.rows[0]).toEqual({ fee_source: "actual", fee_report_id: stripeReport.id, fee: "59" });
      const carry = await c.query("select month::text, amount, kind, reason, source_month::text from royalty_adjustments where cast_id = $1 and kind = 'carry'", [castN]);
      expect(carry.rows).toEqual([{ month: "2022-04-01", amount: "-500", kind: "carry", reason: "2022年3月の返金超過を繰越", source_month: "2022-03-01" }]);
      expect((await c.query("select count(*)::int n from royalty_adjustments where cast_id = $1 and kind = 'carry'", [cast])).rows[0]?.n).toBe(0);

      const fail = async (sql: string, params: unknown[]) => {
        await c.query("savepoint s");
        try {
          await c.query(sql, params);
          return null;
        } catch (e) {
          return (e as Error).message;
        } finally {
          await c.query("rollback to savepoint s");
        }
      };
      expect(await fail("select admin_delete_payout_report($1,'production',$2)", [fin, stripeReport.id])).toMatch(/^report_locked/);
      expect(await fail("select admin_add_royalty_adjustment($1,'production','2022-03-01',$2,null,100,'締めた月への追加')", [fin, cast])).toMatch(/^month_closed/);
      const carryId = (await c.query("select id from royalty_adjustments where cast_id = $1 and kind = 'carry'", [castN])).rows[0]?.id;
      expect(await fail("select admin_delete_royalty_adjustment($1,'production',$2)", [fin, carryId])).toMatch(/carried balance cannot be deleted/);
    } finally {
      await c.query("rollback");
      c.release();
    }
  });
});
