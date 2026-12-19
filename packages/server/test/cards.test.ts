import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AdminCardBatch, cardCodeHash, deriveCardCode, formatCardCode } from "@mimii/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { adminApi, checkCard, createFileStore, redeemCard } from "../src/index";
import { SEED, activeTracks, db, makeDeps, newUser, post, tokenFor } from "./helpers";

// Download cards (ADR-0040): issued in the CMS, redeemed on the Web, the grant made by apply_verified_purchase
// inside redeem_card(). Every product here is made for this file, so no other test's orders mix in.

const SECRET = new Uint8Array(32).fill(41);
const { deps } = makeDeps({ downloadCardsEnabled: true, cardCodeSecret: SECRET });
const off = makeDeps({ downloadCardsEnabled: false, cardCodeSecret: SECRET }).deps;
const prod = makeDeps({ downloadCardsEnabled: true, cardCodeSecret: SECRET, environment: "production" }).deps;
const store = createFileStore({ root: mkdtempSync(join(tmpdir(), "cards-")), baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
const adminOf = (over: Record<string, unknown> = {}) =>
  adminApi({ db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store, downloadCardsEnabled: false,
    cardCodeSecret: SECRET, webBaseUrl: "https://web.test", ...over });
const admin = adminOf();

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
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
  const isCsv = (res.headers.get("content-type") ?? "").startsWith("text/csv");
  return { status: res.status, body: isCsv ? text : text ? JSON.parse(text) : null };
}
async function staff(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}
const auth = async (u: string) => ({ authorization: `Bearer ${await tokenFor(u)}` });
const check = async (code: string, user?: string, d = deps) =>
  (await checkCard(d)(post("/v1/cards/check", { code }, user ? await auth(user) : {}))).json();
const redeem = async (code: string, user: string, d = deps) => {
  const res = await redeemCard(d)(post("/v1/cards/redeem", { code }, await auth(user)));
  return { status: res.status, body: await res.json() };
};

let fin: string, sup: string, ed: string, castId: string;

/** A published product of its own: an audio work with the tracks of a seed product, or a photobook. */
async function product(kind: "short" | "photobook" = "short", status = "published"): Promise<string> {
  const id = randomUUID();
  await db.query(
    "insert into products(id, slug, title, cast_id, kind, price_jpy, status) values ($1,$2,$3,$4,$5,1100,'draft')",
    [id, `card-${id.slice(0, 8)}`, `カードの作品${id.slice(0, 4)}`, castId, kind],
  );
  if (kind === "short") {
    await db.query("insert into product_tracks(product_id, track_id, position) select $1, track_id, position from product_tracks where product_id = $2", [id, SEED.short(1, 1)]);
  }
  if (status !== "draft") await db.query("update products set status = $2, published_at = now() where id = $1", [id, status]);
  return id;
}
async function issue(productId: string, quantity = 3, over: Record<string, unknown> = {}): Promise<AdminCardBatch> {
  const r = await cms("POST", "cards/batches", fin, { productId, label: "テストのロット", quantity, unitPriceJpy: 1000, expiresAt: null, ...over });
  expect(r.status).toBe(201);
  return r.body as AdminCardBatch;
}
const codeOf = async (b: AdminCardBatch, serial: number) => deriveCardCode(SECRET, b.id, serial);
const cardRow = async (b: AdminCardBatch, serial: number) =>
  (await db.query("select * from card_codes where batch_id = $1 and serial = $2", [b.id, serial])).rows[0];
const owns = async (u: string, p: string, env = "sandbox") =>
  (await db.query<{ o: boolean }>("select card_product_owned($1,$2,$3) as o", [u, p, env])).rows[0]!.o;

beforeAll(async () => {
  [fin, sup, ed] = [await staff("finance"), await staff("support"), await staff("editor")];
  castId = (await db.query("select cast_id from products where id = $1", [SEED.short(1, 1)])).rows[0].cast_id;
});

describe("download cards: issuing (ADR-0040)", () => {
  it("finance issues a batch and exports the printer's list; codes are never stored; other roles cannot", async () => {
    const p = await product();
    expect((await cms("POST", "cards/batches", ed, { productId: p, label: "x", quantity: 1, unitPriceJpy: 0, expiresAt: null })).status).toBe(403);
    expect((await cms("POST", "cards/batches", sup, { productId: p, label: "x", quantity: 1, unitPriceJpy: 0, expiresAt: null })).status).toBe(403);
    expect((await cms("POST", "cards/batches", fin, { productId: p, label: "x", quantity: 5001, unitPriceJpy: 0, expiresAt: null })).status).toBe(400);
    expect((await cms("POST", "cards/batches", fin, { productId: p, label: "x", quantity: 1, unitPriceJpy: 0, expiresAt: "2001-01-01T00:00:00Z" })).status).toBe(400);
    const b = await issue(p, 3, { expiresAt: new Date(Date.now() + 180 * 86400_000).toISOString() });
    expect(b).toMatchObject({ quantity: 3, unitPriceJpy: 1000, productId: p, redeemed: 0, voidedAt: null });
    expect(b.ref).toMatch(/^[0-9A-HJKMNP-TV-Z]{6}$/);

    expect((await cms("GET", `cards/batches/${b.id}/csv`, sup)).status).toBe(403);
    const csv = await cms("GET", `cards/batches/${b.id}/csv`, fin);
    expect(csv.status).toBe(200);
    const text = csv.body as string;
    expect(text.startsWith("\uFEFF")).toBe(true);
    const lines = text.slice(1).trim().split("\r\n");
    expect(lines).toHaveLength(4);
    const code1 = formatCardCode(await codeOf(b, 1));
    expect(lines[1]).toContain(`${b.ref}-0001,${code1},https://web.test/redeem#${code1}`);
    expect(lines[1]).toContain("未使用");

    // Only the hash is in the database; the export is in the audit log without the codes.
    const stored = JSON.stringify((await db.query("select * from card_codes where batch_id = $1", [b.id])).rows);
    expect(stored).not.toContain(code1.replace(/-/g, ""));
    expect((await cardRow(b, 1)).code_hash).toBe(await cardCodeHash(await codeOf(b, 1)));
    const logged = await db.query("select action, detail from audit_logs where entity_id = $1 order by created_at", [b.id]);
    expect(logged.rows.map((r) => r.action)).toEqual(["card.issue", "card.export"]);
    expect(JSON.stringify(logged.rows)).not.toContain(code1.replace(/-/g, ""));

    // A different secret cannot produce a list that does not match the cards already printed.
    const other = adminOf({ cardCodeSecret: new Uint8Array(32).fill(42) });
    const bad = await cms("GET", `cards/batches/${b.id}/csv`, fin, undefined, other);
    expect(bad.status).toBe(409);
    expect(bad.body.error.reason).toBe("secret_changed");
    // Without a secret nothing can be issued.
    expect((await cms("POST", "cards/batches", fin, { productId: p, label: "x", quantity: 1, unitPriceJpy: 0, expiresAt: null }, adminOf({ cardCodeSecret: undefined }))).status).toBe(503);

    const list = await cms("GET", "cards", sup);
    expect(list.body).toMatchObject({ enabled: false, configured: true, redeemPageUrl: "https://web.test/redeem" });
    expect(list.body.batches.some((x: AdminCardBatch) => x.id === b.id)).toBe(true);
  });
});

describe("download cards: redeeming on the Web", () => {
  it("is off unless the feature is on", async () => {
    const res = await checkCard(off)(post("/v1/cards/check", { code: "0000-0000-0000-0000" }));
    expect(res.status).toBe(404);
    expect((await redeemCard(off)(post("/v1/cards/redeem", { code: "0000-0000-0000-0000" }, await auth(await newUser())))).status).toBe(404);
  });

  it("an audio card: check without signing in, redeem once, the tracks are the buyer's; nobody else can use it", async () => {
    const p = await product();
    const b = await issue(p);
    const code = formatCardCode(await codeOf(b, 1)).toLowerCase();
    expect(await check(code)).toMatchObject({ state: "ready", product: { id: p, kind: "short" } });
    expect((await redeemCard(deps)(post("/v1/cards/redeem", { code }))).status).toBe(401);

    const u = await newUser();
    const r = await redeem(code, u);
    expect(r).toMatchObject({ status: 200, body: { outcome: "redeemed", product: { id: p } } });
    expect(await owns(u, p)).toBe(true);
    const tracks = (await db.query("select track_id from product_tracks where product_id = $1 order by 1", [p])).rows.map((x) => x.track_id);
    expect((await activeTracks(u)).filter((t) => tracks.includes(t)).sort()).toEqual(tracks.sort());
    const card = await cardRow(b, 1);
    expect(card).toMatchObject({ state: "redeemed", redeemed_by: u });
    const order = (await db.query("select * from orders where id = $1", [card.order_id])).rows[0];
    expect(order).toMatchObject({ provider: "card", external_tx_id: `card:${card.id}`, state: "paid", amount_minor: "1000", environment: "sandbox", user_id: u });

    // Again by the same person: the same order, nothing new. By someone else: used, and which work is not shown.
    expect((await redeem(code, u)).body).toMatchObject({ outcome: "redeemed_by_you", product: { id: p } });
    expect(await check(code, u)).toMatchObject({ state: "redeemed_by_you" });
    const v = await newUser();
    expect((await redeem(code, v)).body).toEqual({ outcome: "used", product: null });
    expect(await check(code, v)).toEqual({ state: "used", product: null, expiresAt: null });
    expect(await owns(v, p)).toBe(false);
    expect((await db.query("select count(*)::int n from orders where provider = 'card' and product_id = $1", [p])).rows[0].n).toBe(1);

    // A card order has no payment provider to ask again.
    expect(await cms("POST", `orders/${card.order_id}/recheck`, sup)).toMatchObject({ status: 409 });
  });

  it("a redeemed card only grants the work: it is not a sale or a royalty (cards count when sold)", async () => {
    const p = await product();
    const b = await issue(p, 1, { unitPriceJpy: 1100 });
    await redeem(await codeOf(b, 1), await newUser());
    const order = (await cardRow(b, 1)).order_id;
    expect(order).toBeTruthy();
    expect((await db.query("select * from royalty_live_events('sandbox') where order_id = $1", [order])).rows).toEqual([]);
  });

  it("a photobook card gives the photobook", async () => {
    const p = await product("photobook");
    const b = await issue(p, 1);
    const u = await newUser();
    expect((await redeem(await codeOf(b, 1), u)).body.outcome).toBe("redeemed");
    expect((await db.query("select has_photobook_access($1,$2,'sandbox') ok", [u, p])).rows[0].ok).toBe(true);
  });

  it("someone who already has the work keeps the card unused, so it can be given away", async () => {
    const p = await product();
    const b = await issue(p, 2);
    const u = await newUser();
    await redeem(await codeOf(b, 1), u);
    const second = await codeOf(b, 2);
    expect(await check(second, u)).toMatchObject({ state: "already_owned", product: { id: p } });
    expect((await redeem(second, u)).body.outcome).toBe("already_owned");
    expect((await cardRow(b, 2)).state).toBe("active");
    expect((await redeem(second, await newUser())).body.outcome).toBe("redeemed");
  });

  it("refuses unknown, malformed, expired, voided and not-yet-published cards, and cards of the other environment", async () => {
    const u = await newUser();
    expect(await check("not a code")).toEqual({ state: "not_found", product: null, expiresAt: null });
    expect((await redeem("ZZZZ-ZZZZ-ZZZZ-ZZZZ", u)).body).toEqual({ outcome: "not_found", product: null });

    const p = await product();
    const b = await issue(p, 3);
    expect((await redeem(await codeOf(b, 1), u, prod)).body.outcome).toBe("not_found");
    expect(await check(await codeOf(b, 1), undefined, prod)).toMatchObject({ state: "not_found" });

    await db.query("update card_batches set expires_at = now() - interval '1 minute' where id = $1", [b.id]);
    expect(await check(await codeOf(b, 1))).toEqual({ state: "expired", product: null, expiresAt: null });
    expect((await redeem(await codeOf(b, 1), u)).body.outcome).toBe("expired");
    await db.query("update card_batches set expires_at = null where id = $1", [b.id]);

    expect((await cms("POST", `cards/${(await cardRow(b, 2)).id}/void`, sup, { reason: "短い" })).status).toBe(400);
    expect((await cms("POST", `cards/${(await cardRow(b, 2)).id}/void`, ed, { reason: "紛失の届け出" })).status).toBe(403);
    const voided = await cms("POST", `cards/${(await cardRow(b, 2)).id}/void`, sup, { reason: "紛失の届け出（店頭）" });
    expect(voided.body).toMatchObject({ state: "voided", usable: false, voidReason: "紛失の届け出（店頭）" });
    expect((await redeem(await codeOf(b, 2), u)).body.outcome).toBe("void");

    const draft = await product("short", "draft");
    const early = await issue(draft, 1);
    expect(await check(await codeOf(early, 1))).toMatchObject({ state: "not_available", product: null });
    expect((await redeem(await codeOf(early, 1), u)).body.outcome).toBe("not_available");
    expect((await cardRow(early, 1)).state).toBe("active");
  });

  it("voiding a batch stops its unused cards; the ones already redeemed stay with their owners", async () => {
    const p = await product();
    const b = await issue(p, 3);
    const u = await newUser();
    await redeem(await codeOf(b, 1), u);
    const r = await cms("POST", `cards/batches/${b.id}/void`, sup, { reason: "印刷ミスのため回収" });
    expect(r.body).toMatchObject({ redeemed: 1, voided: 2, voidReason: "印刷ミスのため回収" });
    expect((await cms("POST", `cards/batches/${b.id}/void`, sup, { reason: "印刷ミスのため回収" })).status).toBe(409);
    expect((await redeem(await codeOf(b, 2), await newUser())).body.outcome).toBe("void");
    expect(await owns(u, p)).toBe(true);
    const csv = (await cms("GET", `cards/batches/${b.id}/csv`, fin)).body as string;
    expect(csv).toContain("使用済み");
    expect(csv).toContain("無効");
  });

  it("the print file (format=print) is ASCII without a BOM, one unused card a row, with the serial and a QR column", async () => {
    const p = await product();
    // Ends 2027-06-16 23:59:59 JST = 14:59:59 UTC; a moment later would be the 17th in Japan.
    const b = await issue(p, 3, { expiresAt: "2027-06-16T14:59:59.000Z" });
    await redeem(await codeOf(b, 2), await newUser());
    expect((await cms("GET", `cards/batches/${b.id}/csv?format=print`, sup)).status).toBe(403);
    const r = await cms("GET", `cards/batches/${b.id}/csv?format=print`, fin);
    expect(r.status).toBe(200);
    const text = r.body as string;
    expect(text.startsWith("\uFEFF")).toBe(false);
    expect(/^[\x20-\x7E\r\n]*$/.test(text)).toBe(true);
    const lines = text.trim().split("\r\n");
    expect(lines[0]).toBe("card_no,lot,serial,code,url,#qr,expires");
    // Card 2 is already used: not printed.
    expect(lines).toHaveLength(3);
    const code3 = formatCardCode(await codeOf(b, 3));
    const url3 = `https://web.test/redeem#${code3}`;
    expect(lines[2]).toBe(`${b.ref}-0003,${b.ref},0003,${code3},${url3},${url3},2027/06/16`);
    const logged = await db.query("select detail from audit_logs where entity_id = $1 and action = 'card.export'", [b.id]);
    expect(logged.rows[0].detail).toMatchObject({ format: "print", rows: 2 });
    expect(JSON.stringify(logged.rows)).not.toContain(code3.replace(/-/g, ""));
    // A batch without an expiry leaves the column empty; a voided batch prints nothing.
    const open = await issue(p, 1);
    expect(((await cms("GET", `cards/batches/${open.id}/csv?format=print`, fin)).body as string).trim().split("\r\n")[1]).toMatch(/,$/);
    await cms("POST", `cards/batches/${open.id}/void`, sup, { reason: "印刷ミスのため回収" });
    expect(((await cms("GET", `cards/batches/${open.id}/csv?format=print`, fin)).body as string).trim().split("\r\n")).toHaveLength(1);
    // The list keeps the same day in Japan time.
    expect((await cms("GET", `cards/batches/${b.id}/csv`, fin)).body as string).toContain(",2027-06-16,");
  });

  it("two people with the same card at once: exactly one gets it", async () => {
    const p = await product();
    const b = await issue(p, 1);
    const code = await codeOf(b, 1);
    const [a, c] = [await newUser(), await newUser()];
    const outs = (await Promise.all([redeem(code, a), redeem(code, c)])).map((r) => r.body.outcome).sort();
    expect(outs).toEqual(["redeemed", "used"]);
    const same = await newUser();
    const b2 = await issue(p, 1);
    const twice = (await Promise.all([redeem(await codeOf(b2, 1), same), redeem(await codeOf(b2, 1), same)])).map((r) => r.body.outcome).sort();
    expect(twice).toEqual(["redeemed", "redeemed_by_you"]);
    expect((await db.query("select count(*)::int n from orders where provider = 'card' and user_id = $1", [same])).rows[0].n).toBe(1);
  });

  it("a stolen card already redeemed: finance takes the work back, and it never comes back", async () => {
    const p = await product();
    const b = await issue(p, 1);
    const code = await codeOf(b, 1);
    const thief = await newUser();
    await redeem(code, thief);
    const card = await cardRow(b, 1);
    expect((await cms("POST", `cards/${card.id}/void`, sup, { reason: "盗難の届け出" })).status).toBe(409);
    expect((await cms("POST", `cards/${card.id}/revoke`, sup, { reason: "盗難の届け出" })).status).toBe(403);
    const r = await cms("POST", `cards/${card.id}/revoke`, fin, { reason: "盗難の届け出（警察に相談済み）" });
    expect(r.body).toMatchObject({ state: "revoked", usable: false });
    expect(await owns(thief, p)).toBe(false);
    expect((await db.query("select state from orders where id = $1", [card.order_id])).rows[0].state).toBe("revoked");
    // Never resurrected: not by redeeming again, not by a replayed purchase.
    expect((await redeem(code, thief)).body.outcome).toBe("void");
    expect((await redeem(code, await newUser())).body.outcome).toBe("void");
    const replay = await db.query("select * from apply_verified_purchase('card','sandbox',$1,$2,$3,1000,'JPY',now())", [thief, `card-${p}`, `card:${card.id}`]);
    expect(replay.rows[0].outcome).toBe("ignored_terminal");
    expect(await owns(thief, p)).toBe(false);
    expect((await cms("POST", `cards/${card.id}/revoke`, fin, { reason: "二回目の取り消し" })).status).toBe(409);
    const actions = (await db.query("select action from audit_logs where entity_id = $1 order by created_at", [card.id])).rows.map((x) => x.action);
    expect(actions).toEqual(["card.revoke"]);
  });

  it("support finds a card by its printed number or by the code", async () => {
    const p = await product();
    const b = await issue(p, 2);
    await redeem(await codeOf(b, 2), await newUser());
    const byNumber = await cms("GET", `cards/lookup?q=${encodeURIComponent(`${b.ref.toLowerCase()} 2`)}`, sup);
    expect(byNumber.body).toMatchObject({ number: `${b.ref}-0002`, state: "redeemed", usable: false, batchLabel: "テストのロット", batchRef: b.ref, expiresAt: null, expired: false, batchVoidedAt: null });
    expect(byNumber.body.redeemedByEmail).toMatch(/@test\.invalid$/);
    const byCode = await cms("GET", `cards/lookup?q=${encodeURIComponent(formatCardCode(await codeOf(b, 1)))}`, sup);
    expect(byCode.body).toMatchObject({ number: `${b.ref}-0001`, state: "active", usable: true });
    expect((await cms("GET", "cards/lookup?q=nothing", sup)).status).toBe(404);
    expect((await cms("GET", `cards/lookup?q=${b.ref}-0001`, ed)).status).toBe(403);
    // The lot's expiry is in the answer (support can tell an expired card at once).
    const due = new Date(Date.now() + 30 * 86400_000).toISOString();
    const b2 = await issue(p, 1, { expiresAt: due });
    const withExpiry = await cms("GET", `cards/lookup?q=${b2.ref}-0001`, sup);
    expect(withExpiry.body).toMatchObject({ batchRef: b2.ref, expired: false, usable: true });
    expect(new Date(withExpiry.body.expiresAt).getTime()).toBe(new Date(due).getTime());
    await db.query("update card_batches set expires_at = now() - interval '1 day' where id = $1", [b2.id]);
    expect((await cms("GET", `cards/lookup?q=${b2.ref}-0001`, sup)).body).toMatchObject({ state: "active", expired: true, usable: false });
  });
});
