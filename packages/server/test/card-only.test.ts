import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AdminCardBatch, CatalogQuery, deriveCardCode } from "@mimii/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { adminApi, createFileStore, isCardOnlySlug, loadProduct, queryCatalog, redeemCard } from "../src/index";
import { SEED, db, makeDeps, newUser, post, tokenFor } from "./helpers";

// Card-only products (ADR-0040 §10): sold only on download cards. Not listed, not bought in the store,
// the page only for owners; switched both ways at any time and owners keep access either way.

const SECRET = new Uint8Array(32).fill(43);
const { deps } = makeDeps({ downloadCardsEnabled: true, cardCodeSecret: SECRET });
const store = createFileStore({ root: mkdtempSync(join(tmpdir(), "card-only-")), baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
const admin = adminApi({
  db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store, requireDualApproval: false,
  downloadCardsEnabled: true, cardCodeSecret: SECRET, webBaseUrl: "https://web.test",
});

async function cms(method: string, path: string, user: string, body?: unknown) {
  const res = await admin(
    new Request(`https://api.test/v1/admin/${path}`, {
      method,
      headers: { authorization: `Bearer ${await tokenFor(user, { aal: "aal2" })}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    (path.split("?")[0] ?? "").split("/"),
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
async function staff(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}

let ed: string, fin: string, sup: string, castId: string;
beforeAll(async () => {
  [ed, fin, sup] = [await staff("editor"), await staff("finance"), await staff("support")];
  castId = (await db.query("select cast_id from products where id = $1", [SEED.short(1, 1)])).rows[0].cast_id;
});

/** A draft audio product with ready tracks (those of a seed product), no store SKUs. */
async function draft(cardOnly: boolean): Promise<{ id: string; slug: string; title: string }> {
  const id = randomUUID();
  const slug = `only-${id.slice(0, 8)}`;
  const title = `カード限定の作品${id.slice(0, 6)}`;
  await db.query(
    "insert into products(id, slug, title, cast_id, kind, price_jpy, status, card_only) values ($1,$2,$3,$4,'short',1100,'draft',$5)",
    [id, slug, title, castId, cardOnly],
  );
  await db.query("insert into product_tracks(product_id, track_id, position) select $1, track_id, position from product_tracks where product_id = $2", [id, SEED.short(1, 1)]);
  return { id, slug, title };
}
const version = async (id: string) => (await db.query<{ v: number }>("select version as v from products where id = $1", [id])).rows[0]!.v;
const publish = (id: string) => version(id).then((v) => cms("POST", `products/${id}/publish`, ed, { expectedVersion: v }));
const setCardOnly = async (id: string, cardOnly: boolean, user = ed) => cms("POST", `products/${id}/card-only`, user, { cardOnly, expectedVersion: await version(id) });
const onSale = async (id: string) => (await db.query<{ s: boolean }>("select product_on_sale($1) as s", [id])).rows[0]!.s;
const listed = async (title: string) => (await queryCatalog(db, CatalogQuery.parse({ q: title }), {})).items.length;
const owns = async (u: string, p: string) => (await db.query<{ o: boolean }>("select card_product_owned($1,$2,'sandbox') as o", [u, p])).rows[0]!.o;

/** Issue a card for the product and redeem card `serial` as a new user, who then owns the work. */
async function owner(productId: string, batch?: AdminCardBatch): Promise<{ user: string; batch: AdminCardBatch }> {
  const b = batch ?? (await cms("POST", "cards/batches", fin, { productId, label: "限定のロット", quantity: 3, unitPriceJpy: 1500, expiresAt: null })).body as AdminCardBatch;
  const serial = (await db.query<{ n: number }>("select count(*)::int n from card_codes where batch_id = $1 and state = 'redeemed'", [b.id])).rows[0]!.n + 1;
  const user = await newUser();
  const res = await redeemCard(deps)(post("/v1/cards/redeem", { code: await deriveCardCode(SECRET, b.id, serial) }, { authorization: `Bearer ${await tokenFor(user)}` }));
  expect(((await res.json()) as { outcome: string }).outcome).toBe("redeemed");
  return { user, batch: b };
}

async function storeSkus(productId: string) {
  for (const [provider, env] of [["apple", "any"], ["google", "any"], ["stripe", "sandbox"]] as const) {
    await db.query("insert into skus(product_id, provider, external_id, environment, active) values ($1,$2,$3,$4,true)",
      [productId, provider, `only.${provider}.${productId.slice(0, 8)}`, env]);
  }
}

describe("card-only products (ADR-0040 §10)", () => {
  it("publish without store SKUs, and what a card gives is fixed when published", async () => {
    const p = await draft(true);
    const blockers = (await db.query<{ b: string }>("select b from publish_blockers($1,'sandbox') b", [p.id])).rows.map((r) => r.b);
    expect(blockers).toEqual([]);
    // The same product sold in the store would need its SKUs first.
    const store = (await db.query<{ b: string }>("select b from publish_blockers_store($1,'sandbox') b", [p.id])).rows.map((r) => r.b);
    expect(store).toEqual(expect.arrayContaining(["sku_inactive_apple", "sku_inactive_google", "sku_inactive_stripe", "composition_not_frozen"]));

    expect((await publish(p.id)).status).toBe(200);
    expect((await db.query("select composition_frozen_at from products where id = $1", [p.id])).rows[0].composition_frozen_at).not.toBeNull();
    await expect(db.query("delete from product_tracks where product_id = $1", [p.id])).rejects.toThrow(/frozen/i);
  });

  it("is not in the store: not listed, no page for anyone else, cannot be bought or given; the owner sees it", async () => {
    const p = await draft(true);
    expect((await publish(p.id)).status).toBe(200);
    const stranger = await newUser();

    expect(await listed(p.title)).toBe(0);
    expect(await onSale(p.id)).toBe(false);
    expect(await loadProduct(deps, p.slug, null)).toBeNull();
    expect(await loadProduct(deps, p.id, stranger)).toBeNull();
    expect(await isCardOnlySlug(deps, p.slug)).toBe(true);
    expect(await isCardOnlySlug(deps, "no-such-slug")).toBe(false);
    await expect(db.query("select * from create_checkout_order($1,$2,'idem-card-only-1','sandbox')", [stranger, p.id])).rejects.toThrow(/not_for_sale/);
    await expect(db.query("select * from create_gift_order($1,$2,'gift-cardonly1','sandbox','名前','','thanks')", [stranger, p.id])).rejects.toThrow(/not_for_sale/);

    const { user } = await owner(p.id);
    const seen = await loadProduct(deps, p.slug, user);
    expect(seen).toMatchObject({ id: p.id, purchasable: false, webPrice: null, skuIds: { apple: null, google: null } });
    expect(seen?.ownedTrackIds.length).toBeGreaterThan(0);
    expect(await loadProduct(deps, p.slug, stranger)).toBeNull();
  });

  it("switches both ways at any time; owners keep the work; into the store only with store SKUs", async () => {
    const p = await draft(true);
    await publish(p.id);
    const { user, batch } = await owner(p.id);

    // Into the store: refused until the store SKUs exist (as publishing would be).
    const refused = await setCardOnly(p.id, false);
    expect(refused).toMatchObject({ status: 409 });
    expect(JSON.stringify(refused.body)).toMatch(/sku_inactive_apple/);
    await storeSkus(p.id);
    expect((await setCardOnly(p.id, false)).status).toBe(200);
    expect(await onSale(p.id)).toBe(true);
    expect(await listed(p.title)).toBe(1);
    expect(await loadProduct(deps, p.slug, null)).toMatchObject({ id: p.id, purchasable: true });
    expect(await owns(user, p.id)).toBe(true);

    // Back to cards only: gone from the store again; the owner keeps it, cards still work.
    expect((await setCardOnly(p.id, true)).status).toBe(200);
    expect(await onSale(p.id)).toBe(false);
    expect(await listed(p.title)).toBe(0);
    expect(await loadProduct(deps, p.slug, null)).toBeNull();
    expect(await owns(user, p.id)).toBe(true);
    const second = await owner(p.id, batch);
    expect(await owns(second.user, p.id)).toBe(true);

    // A store product can become card-only too (a draft switches freely, no SKUs needed).
    const q = await draft(false);
    expect((await setCardOnly(q.id, true)).status).toBe(200);
    expect((await setCardOnly(q.id, false)).status).toBe(200);
  });

  it("only editors switch it, against the version they saw; the switch is recorded", async () => {
    const p = await draft(false);
    expect((await setCardOnly(p.id, true, sup)).status).toBe(403);
    expect((await setCardOnly(p.id, true, fin)).status).toBe(403);
    const stale = await version(p.id);
    expect((await setCardOnly(p.id, true)).status).toBe(200);
    expect((await cms("POST", `products/${p.id}/card-only`, ed, { cardOnly: false, expectedVersion: stale })).status).toBe(409);
    const audit = await db.query("select actor, detail from audit_logs where action = 'product.card_only' and entity_id = $1", [p.id]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0]).toMatchObject({ actor: ed, detail: { card_only: true, status: "draft" } });
    const detail = await cms("GET", `products/${p.id}`, ed);
    expect(detail.body).toMatchObject({ cardOnly: true });
  });
});
