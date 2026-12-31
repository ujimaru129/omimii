import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RoyaltyCastRow, RoyaltyStatement, SettlementSettings } from "@mimii/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminApi, createFileStore } from "../src/index";
import { db, makeDeps, newUser, tokenFor } from "./helpers";

// Monthly royalty statements: live estimate → close (frozen) → late events and refunds go to later months.
// Uses the production environment and months in 2020 so other test files' orders (now, sandbox) never mix in.

const { deps } = makeDeps();
const store = createFileStore({ root: mkdtempSync(join(tmpdir(), "roy-")), baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
const admin = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "production", publicBaseUrl: "https://public.test", store });
const sandboxAdmin = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store });

async function cms(method: string, path: string, user: string, body?: unknown, api = admin) {
  const [p, qs] = path.split("?");
  const res = await api(
    new Request(`https://api.test/v1/admin/${path}`, {
      method,
      headers: { authorization: `Bearer ${await tokenFor(user, { aal: "aal2" })}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    (p ?? "").split("/"),
  );
  void qs;
  const bytes = new Uint8Array(await res.arrayBuffer());
  // keep the BOM (Response.text() would strip it)
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  const isCsv = (res.headers.get("content-type") ?? "").startsWith("text/csv");
  return { status: res.status, body: isCsv ? text : text ? JSON.parse(text) : null, headers: res.headers };
}

async function staff(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}

const tag = randomUUID().slice(0, 8);
let fin: string, ad: string, ed: string;
let castA: string, castB: string, prodA: string, prodB: string, agency: string;
let original: SettlementSettings;

async function order(product: string, provider: "apple" | "google" | "stripe", amount: number, paidAt: string, currency = "JPY") {
  const tx = `roy-${tag}-${randomUUID()}`;
  const r = await db.query<{ id: string }>(
    `insert into orders(product_id, provider, external_tx_id, state, amount_minor, currency, environment, paid_at)
     values ($1,$2,$3,'paid',$4,$5,'production',$6) returning id`,
    [product, provider, tx, amount, currency, paidAt],
  );
  return { id: r.rows[0]?.id as string, tx, provider };
}

const statement = async (month: string, user = fin) => (await cms("GET", `royalties/statement?month=${month}`, user)).body as RoyaltyStatement;
const row = (s: RoyaltyStatement, cast: string) => s.casts.find((c) => c.castId === cast) as RoyaltyCastRow;

beforeAll(async () => {
  [fin, ad, ed] = [await staff("finance"), await staff("admin"), await staff("editor")];
  original = (await cms("GET", "royalties/settings", fin)).body;
  const mk = async (slug: string, name: string) =>
    (await db.query<{ id: string }>("insert into casts(slug, name) values ($1,$2) returning id", [`${slug}-${tag}`, name])).rows[0]?.id as string;
  castA = await mk("roy-a", `ロイヤリティ花子${tag}`);
  castB = await mk("roy-b", `ロイヤリティ太郎${tag}`);
  const prod = async (cast: string, slug: string, published: string) =>
    (await db.query<{ id: string }>(
      "insert into products(slug, title, cast_id, kind, price_jpy, published_at) values ($1,$2,$3,'short',1100,$4) returning id",
      [`${slug}-${tag}`, `作品${slug}`, cast, published],
    )).rows[0]?.id as string;
  prodA = await prod(castA, "roy-pa", "2020-01-10T00:00:00+09:00");
  prodB = await prod(castB, "roy-pb", "2020-01-05T00:00:00+09:00");
});

afterAll(async () => {
  await cms("PUT", "royalties/settings", fin, original);
});

describe("payees, contacts and contract royalty terms", () => {
  it("finance registers agencies and contacts; contracts carry rate, period, base and withholding", async () => {
    // editors cannot see payees or contacts (403, audited)
    expect((await cms("GET", "payees", ed)).status).toBe(403);
    expect((await cms("POST", "agencies", ed, { name: "x" })).status).toBe(403);

    const created = await cms("POST", "agencies", fin, { name: `=テスト事務所${tag}`, contactName: "経理 担当", contactEmail: "pay@agency.test" });
    expect(created.status).toBe(201);
    agency = created.body.id;
    expect((await cms("POST", "agencies", fin, { name: `=テスト事務所${tag}` })).status).toBe(409);
    expect((await cms("PATCH", `agencies/${agency}`, fin, { contactEmail: "not-an-email" })).status).toBe(400);
    expect((await cms("PATCH", `agencies/${agency}`, fin, { contactName: "精算 担当" })).status).toBe(200);
    expect((await cms("PUT", `casts/${castB}/payment-contact`, fin, { contactName: "本人", contactEmail: "taro@example.test" })).status).toBe(200);
    // contact values are not copied into the audit log
    const logs = await db.query("select detail::text d from audit_logs where action in ('agency.update','cast.payment_contact','agency.create') and actor = $1", [fin]);
    expect(logs.rows.map((r) => r.d).join()).not.toMatch(/taro@example|pay@agency/);

    // contracts: admin only (finance can view but not sign)
    const base = { adultVerified: true, startsAt: "2019-12-01T00:00:00+09:00", endsAt: null, continuingAccess: true, termsRef: `K-${tag}` };
    expect((await cms("POST", "contracts", fin, { ...base, castId: castA, agencyId: agency, royaltyBps: 3000, royaltyMonths: 2 })).status).toBe(403);
    expect((await cms("POST", "contracts", ad, { ...base, castId: castA, agencyId: agency, royaltyBps: 3000, royaltyMonths: 0 })).status).toBe(400);
    expect((await cms("POST", "contracts", ad, { ...base, castId: castA, agencyId: agency, royaltyBps: 3000, royaltyMonths: 2, royaltyBase: "net" })).status).toBe(201);
    expect((await cms("POST", "contracts", ad, { ...base, castId: castB, agencyId: null, royaltyBps: 2000, royaltyMonths: null, withholding: true })).status).toBe(201);

    const detail = await cms("GET", `casts/${castA}`, ad);
    expect(detail.body.contracts[0]).toMatchObject({ agencyId: agency, agencyName: `=テスト事務所${tag}`, royaltyBps: 3000, royaltyMonths: 2, royaltyBase: "net", withholding: false });
    expect((await cms("GET", `casts/${castA}`, ed)).body.contracts).toBeNull();

    const payees = (await cms("GET", "payees", fin)).body.items as { kind: string; id: string; contactName: string | null; casts: { id: string }[]; contract: unknown }[];
    expect(payees.find((p) => p.id === agency)).toMatchObject({ kind: "agency", contactName: "精算 担当", casts: [{ id: castA }] });
    expect(payees.find((p) => p.id === castB)).toMatchObject({ kind: "cast", contactName: "本人", contract: { rateBps: 2000, royaltyMonths: null, withholding: true } });
  });
});

describe("monthly statement", () => {
  let refundable: { tx: string; provider: string };

  it("computes each line from the contract with formulas, rounding once per talent", async () => {
    await order(prodA, "apple", 1100, "2020-01-15T12:00:00+09:00");
    await order(prodA, "stripe", 1100, "2020-01-20T12:00:00+09:00");
    await order(prodA, "apple", 1100, "2020-03-20T12:00:00+09:00"); // after the 2-month royalty period (ends 2020-03-10)
    await order(prodB, "google", 2_200_000, "2020-01-25T12:00:00+09:00");
    refundable = await order(prodB, "apple", 1100, "2020-01-26T12:00:00+09:00");
    const partial = await order(prodA, "apple", 1100, "2020-01-31T23:30:00+09:00"); // still January in JST
    await db.query("select * from apply_refund('apple','production',$1,'partial','partial refund')", [partial.tx]);
    await order(prodA, "apple", 10, "2020-01-31T12:00:00+09:00", "USD");

    expect((await cms("GET", "royalties/statement?month=2020-01", ed)).status).toBe(403);
    const s = await statement("2020-01");
    expect(s).toMatchObject({ month: "2020-01", environment: "production", state: "open", firstOpenMonth: "2020-01", closeBlocked: null });
    const a = row(s, castA);
    expect(a.payee).toMatchObject({ kind: "agency", id: agency, contactName: "精算 担当", contactEmail: "pay@agency.test" });
    // apple: the paid sale, the partially refunded sale (counted, flagged) and a USD sale (excluded, flagged)
    const apple = a.lines.find((l) => l.provider === "apple");
    expect(apple).toMatchObject({ sales: 3, gross: 2200, tax: 200, fee: 330, net: 1670, base: 1670, rateBps: 3000, inPeriod: true, royaltyE4: 1670 * 3000 });
    expect(apple?.review).toEqual(expect.arrayContaining(["partial_refund", "currency"]));
    const stripe = a.lines.find((l) => l.provider === "stripe");
    // 1100 → tax 100, fee floor(1100×3.6%) = 39, net 961 × 30% = 288.3
    expect(stripe).toMatchObject({ sales: 1, gross: 1100, tax: 100, fee: 39, net: 961, royaltyE4: 961 * 3000 });
    // 501 + 288.3 = 789.3 → 789; agency, so no withholding
    expect(a).toMatchObject({ royaltyE4: 1670 * 3000 + 961 * 3000, royalty: 789, withholding: false, withholdingAmount: 0, payment: 789 });
    expect(a.review).toEqual(expect.arrayContaining(["partial_refund", "currency"]));

    const b = row(s, castB);
    expect(b.payee).toMatchObject({ kind: "cast", id: castB, contactEmail: "taro@example.test" });
    // 2,200,000 → net 1,670,000 × 20% = 334,000; + 1100 → 835 × 20% = 167 → 334,167; withholding 10.21% = 34,118
    expect(b).toMatchObject({ royalty: 334_167, withholding: true, withholdingAmount: Math.floor(334_167 * 0.1021), payment: 334_167 - Math.floor(334_167 * 0.1021) });

    // March: the sale is outside the royalty period → 0, shown as such
    const mar = row(await statement("2020-03"), castA);
    expect(mar.lines[0]).toMatchObject({ inPeriod: false, royaltyE4: 0, sales: 1 });
    expect(mar.royalty).toBe(0);
  });

  it("closes months in order, only after they end, and freezes the numbers", async () => {
    expect((await cms("POST", "royalties/close", ed, { month: "2020-01" })).status).toBe(403);
    const skip = await cms("POST", "royalties/close", fin, { month: "2020-02" });
    expect(skip.status).toBe(409);
    expect(skip.body.error.message).toMatch(/not_next_month/);
    // the current month has not ended (sandbox's first open month is this month)
    const sandboxMonths = (await cms("GET", "royalties/months", fin, undefined, sandboxAdmin)).body as { firstOpenMonth: string; currentMonth: string };
    const current = sandboxMonths.currentMonth;
    // Closings are global per environment, so this needs every other test file to leave sandbox closings alone.
    // Other test files may have booked sandbox events in the previous month (near a month boundary in JST),
    // so the first open month can be earlier than the current one; it can never be later.
    expect(sandboxMonths.firstOpenMonth <= current, "a sandbox royalty month after the current one is open").toBe(true);
    await db.query("insert into orders(product_id, provider, external_tx_id, state, amount_minor, environment, paid_at) values ($1,'apple',$2,'paid',100,'sandbox',now())", [prodA, `roy-sb-${tag}`]);
    const notEnded = await cms("POST", "royalties/close", fin, { month: current }, sandboxAdmin);
    expect(notEnded.status).toBe(409);
    expect(notEnded.body.error.message).toMatch(sandboxMonths.firstOpenMonth === current ? /month_not_ended/ : /not_next_month/);

    const before = await statement("2020-01");
    const closed = await cms("POST", "royalties/close", fin, { month: "2020-01" });
    expect(closed.status).toBe(200);
    expect(closed.body.entries).toBe(6); // six January sales (incl. partial-refund and USD)
    expect((await cms("POST", "royalties/close", fin, { month: "2020-01" })).status).toBe(409);
    const after = await statement("2020-01");
    expect(after).toMatchObject({ state: "closed", closeBlocked: "closed", firstOpenMonth: "2020-02" });
    expect(after.closedByEmail).toMatch(/@test\.invalid$/);
    expect(row(after, castA)).toEqual(row(before, castA));
    expect(row(after, castB)).toEqual(row(before, castB));

    // new estimate rates change open months only
    const changed = { ...original, feeBps: { ...original.feeBps, apple: 3000 } };
    expect((await cms("PUT", "royalties/settings", ed, changed)).status).toBe(403);
    expect((await cms("PUT", "royalties/settings", fin, changed)).status).toBe(200);
    expect(row(await statement("2020-01"), castA)).toEqual(row(before, castA));
    expect((await statement("2020-01")).settings.feeBps.apple).toBe(original.feeBps.apple);
    expect(row(await statement("2020-03"), castA).lines[0]?.fee).toBe(330);
  });

  it("a late sale for a closed month and a refund after close are counted later, never rewriting the closed month", async () => {
    await order(prodB, "apple", 1100, "2020-01-28T12:00:00+09:00"); // arrives after January was closed
    const feb = await statement("2020-02");
    const late = row(feb, castB).lines[0];
    // carried into the first open month, at the current estimate (apple 30%): 1000 − 330 = 670 × 20%
    expect(late).toMatchObject({ sales: 1, carried: 1, fee: 330, net: 670, royaltyE4: 670 * 2000 });
    expect(row(await statement("2020-01"), castB).sales).toBe(2);

    // refund of a January sale: reverses the frozen January numbers in the month the refund happened
    await db.query("select * from apply_refund('apple','production',$1,'full','customer refund')", [refundable.tx]);
    expect(row(await statement("2020-01"), castB).refunds).toBe(0);
    const now = (await cms("GET", "royalties/months", fin)).body.currentMonth as string;
    const r = row(await statement(now), castB);
    expect(r.lines[0]).toMatchObject({ sales: 0, refunds: 1, gross: -1100, fee: -165, net: -835, royaltyE4: -835 * 2000 });
    expect(r).toMatchObject({ royalty: -167, withholdingAmount: 0, payment: 0, carryOut: -167, review: ["negative"] }); // not paid: carried at close (ADR-0017)
  });

  it("exports CSV for the search result or one talent (BOM, CRLF, formula-safe text)", async () => {
    expect((await cms("GET", "royalties/statement.csv?month=2020-01", ed)).status).toBe(403);
    const all = await cms("GET", `royalties/statement.csv?month=2020-01&q=${encodeURIComponent(`ろいやりてぃ ${tag}`)}`, fin);
    expect(all.status).toBe(200);
    expect(all.headers.get("content-disposition")).toMatch(/royalty-2020-01-final\.csv/);
    const csv = all.body as string;
    expect(csv.startsWith("\uFEFF対象月,状態,行種別")).toBe(true);
    expect(csv).toContain("\r\n");
    expect(csv).toContain(`'=テスト事務所${tag}`); // agency name starting with "=" is neutralised
    expect(csv).toContain(`ロイヤリティ花子${tag}`);
    expect(csv).toContain(`ロイヤリティ太郎${tag}`);
    expect(csv).toMatch(/2020-01,確定,タレント計,.*,789,0,789,/);
    expect(csv).toContain("× 30% = 分配額 ¥501");

    const one = (await cms("GET", `royalties/statement.csv?month=2020-01&castId=${castB}`, fin)).body as string;
    expect(one).toContain(`ロイヤリティ太郎${tag}`);
    expect(one).not.toContain(`ロイヤリティ花子${tag}`);
    const audit = await db.query("select detail from audit_logs where actor = $1 and action = 'royalty.export' order by id desc limit 1", [fin]);
    expect(audit.rows[0]?.detail).toMatchObject({ cast_id: castB, state: "closed" });
  });
});
