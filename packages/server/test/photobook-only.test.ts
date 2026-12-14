import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { adminApi, checkout, createFileStore, createLogPushSender, getPhotobook, listCatalog, listPhotobooks, loadProduct, runNotifications } from "../src/index";
import { db, makeDeps, newUser, post, tokenFor } from "./helpers";

// Phase2 P2-6: photobook-only products (kind 'photobook', ADR-0020). No voice tracks, so no
// purchase_grants rows: the verified paid order is the right to view. Synthetic data only.

const CAST = randomUUID();
const CAST_SLUG = `pbo-cast-${CAST.slice(0, 8)}`;
await db.query("insert into casts(id, slug, name, image_approved, published) values ($1, $2, '写真集のみテスト用キャスト', true, true)", [CAST, CAST_SLUG]);
await db.query(
  `insert into cast_contracts(cast_id, adult_verified, starts_at, continuing_access, terms_ref, royalty_bps)
   values ($1, true, '2026-01-01T00:00:00+09', true, 'TEST-ONLY-NOT-A-CONTRACT', 3500)`,
  [CAST],
);

const root = mkdtempSync(join(tmpdir(), "pbo-"));
const store = createFileStore({ root, baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
const { deps: base } = makeDeps();
const deps = { ...base, photobookEnabled: true };
const off = { ...base, photobookEnabled: false };

const api = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store, photobookEnabled: true, requireDualApproval: false });
async function cms(method: string, path: string, user: string, body?: unknown) {
  const res = await api(
    new Request(`https://api.test/v1/admin/${path}`, {
      method,
      headers: { authorization: `Bearer ${await tokenFor(user, { aal: "aal2" })}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    path.split("/"),
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
async function staff(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}
const EDITOR = await staff("editor");
const ADMIN = await staff("admin");

async function readyTrack(): Promise<string> {
  const id = randomUUID();
  await db.query("insert into tracks(id, cast_id, title, duration_ms, artwork_approved, status) values ($1,$2,'テストのボイス',600000,true,'draft')", [id, CAST]);
  return id;
}

/** A draft product of the given kind with no tracks. Prices differ per talent, so they vary here too. */
async function product(kind = "photobook", price = 1980): Promise<{ id: string; slug: string }> {
  const id = randomUUID();
  const slug = `pbo-${id.slice(0, 8)}`;
  await db.query("insert into products(id, slug, title, cast_id, kind, price_jpy, status) values ($1,$2,'写真集のみテスト',$3,$4,$5,'draft')", [id, slug, CAST, kind, price]);
  return { id, slug };
}
const skuOf = (slug: string) => `jp.example.photobook.${slug.replace(/-/g, "_")}`;
async function addSkus(p: { id: string; slug: string }) {
  await db.query(
    `insert into skus(product_id, provider, external_id, environment, active)
     values ($1,'apple',$2,'any',true), ($1,'google',$2,'any',true), ($1,'stripe','price_'||$3,'sandbox',true)`,
    [p.id, skuOf(p.slug), p.slug.replace(/-/g, "_")],
  );
}
async function processedPhoto(productId: string): Promise<string> {
  const id = randomUUID();
  const pos = (await db.query<{ n: number }>("select coalesce(max(position),0)+1 as n from photos where product_id = $1", [productId])).rows[0]!.n;
  const prefix = `photos/${productId}/${id}`;
  await db.query(
    `insert into photos(id, product_id, position, alt_text, master_key, master_bytes, master_sha256, state, width, height,
                        view_key, thumb_key, sample_staging_key, view_bytes)
     values ($1,$2,$3,'海辺で振り返る（テスト用の説明）',$4,1000,$5,'ready',1600,2400,$6,$7,$8,500)`,
    [id, productId, pos, `photo-masters/${productId}/${id}.jpg`, "b".repeat(64), `${prefix}/view.jpg`, `${prefix}/thumb.jpg`, `${prefix}/sample.jpg`],
  );
  for (const name of ["view", "thumb", "sample"]) {
    const file = join(root, "f.jpg");
    writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2]));
    await store.upload("private", `${prefix}/${name}.jpg`, file, "image/jpeg");
  }
  return id;
}
const blockers = async (id: string) => (await db.query<{ b: string }>("select b from publish_blockers($1,'sandbox') b", [id])).rows.map((r) => r.b).sort();
const version = async (id: string) => (await db.query<{ version: number }>("select version from products where id = $1", [id])).rows[0]!.version;

async function readyPhotobook(price = 1980): Promise<{ id: string; slug: string; photos: string[] }> {
  const p = await product("photobook", price);
  const photos = [await processedPhoto(p.id), await processedPhoto(p.id)];
  for (const ph of photos) expect((await cms("POST", `photos/${ph}/review`, EDITOR, { approved: true })).status).toBe(200);
  expect((await cms("POST", `photos/${photos[0]}/sample`, EDITOR, { sample: true })).status).toBe(200);
  expect((await cms("POST", `products/${p.id}/photo-rights`, ADMIN, {
    holder: "テスト写真事務所（架空）", termsRef: "TEST-ONLY-PHOTO-RIGHTS", startsAt: "2026-01-01T00:00:00+09:00", endsAt: null, continuingAccess: true,
  })).status).toBe(201);
  await addSkus(p);
  return { ...p, photos };
}
async function publishedPhotobook(price = 1980) {
  const p = await readyPhotobook(price);
  expect((await cms("POST", `products/${p.id}/publish`, EDITOR, { expectedVersion: await version(p.id) })).status).toBe(200);
  return p;
}
async function buy(user: string, slug: string, env = "sandbox", tx = `tx-pbo-${randomUUID()}`) {
  const r = await db.query("select * from apply_verified_purchase('apple',$4,$1,$2,$3,1980,'JPY',now())", [user, skuOf(slug), tx, env]);
  expect(r.rows[0].outcome).toBe("granted");
  return tx;
}
const auth = async (u: string) => ({ authorization: `Bearer ${await tokenFor(u)}` });
async function get(h: (req: Request) => Promise<Response>, path: string, user?: string) {
  const res = await h(new Request(`https://api.test${path}`, { headers: user ? await auth(user) : {} }));
  return { status: res.status, body: await res.json() };
}
const openBook = (user: string, id: string, d = deps) => get((req) => getPhotobook(d)(req, id), `/v1/photobooks/${id}`, user);

describe("photobook-only products: composition and publish gate", () => {
  it("never has tracks; a product with tracks cannot become photobook-only; photos keep it a photobook kind", async () => {
    const p = await product();
    const track = await readyTrack();
    await expect(db.query("insert into product_tracks(product_id, track_id, position) values ($1,$2,1)", [p.id, track])).rejects.toThrow(/no tracks/);
    const put = await cms("PUT", `products/${p.id}/tracks`, EDITOR, { expectedVersion: await version(p.id), trackIds: [track] });
    expect(put.status).toBe(400);

    const withVoice = await product("premium");
    await db.query("insert into product_tracks(product_id, track_id, position) values ($1,$2,1)", [withVoice.id, track]);
    const toPhotobook = await cms("PATCH", `products/${withVoice.id}`, EDITOR, { expectedVersion: await version(withVoice.id), kind: "photobook" });
    expect(toPhotobook.status).toBe(400);

    // premium ↔ photobook is fine while nothing is frozen; leaving the photobook kinds is not (it has photos)
    const empty = await product("premium");
    await processedPhoto(empty.id);
    expect((await cms("PATCH", `products/${empty.id}`, EDITOR, { expectedVersion: await version(empty.id), kind: "photobook" })).status).toBe(200);
    expect((await cms("PATCH", `products/${empty.id}`, EDITOR, { expectedVersion: await version(empty.id), kind: "short" })).status).toBe(409);
  });

  it("SKUs need no tracks; the audio conditions do not apply, every photo condition does", async () => {
    const p = await product();
    await addSkus(p); // allowed without tracks; freezes the product (no kind change, no tracks ever)
    expect((await db.query("select composition_frozen_at is not null as f from products where id = $1", [p.id])).rows[0].f).toBe(true);
    expect(await blockers(p.id)).toEqual(["photo_rights_missing", "photobook_no_photos", "photobook_no_sample"]);
    const ph = await processedPhoto(p.id);
    expect(await blockers(p.id)).toEqual(["photo_rights_missing", "photobook_no_sample", "photobook_photo_unapproved"]);
    await cms("POST", `photos/${ph}/review`, EDITOR, { approved: true });
    await cms("POST", `photos/${ph}/sample`, EDITOR, { sample: true });
    await cms("POST", `products/${p.id}/photo-rights`, ADMIN, { holder: "架空", termsRef: "TEST-ONLY", startsAt: "2026-01-01T00:00:00+09:00", endsAt: null, continuingAccess: true });
    expect(await blockers(p.id)).toEqual([]);
    // Other kinds still need tracks: a short without tracks cannot get a SKU.
    const short = await product("short");
    await expect(addSkus(short)).rejects.toThrow(/without tracks/);

    // Behind FEATURE_PHOTOBOOK_VIEWER like premium.
    const flagOff = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store, photobookEnabled: false, requireDualApproval: false });
    const res = await flagOff(new Request(`https://api.test/v1/admin/products/${p.id}`, { headers: { authorization: `Bearer ${await tokenFor(EDITOR, { aal: "aal2" })}` } }), ["products", p.id]);
    expect((await res.json()).blockers).toEqual(["photobook_not_enabled"]);
  });
});

describe("photobook-only products: storefront", () => {
  it("catalog and product page: no audio, photo count, the first sample is the cover; hidden while the flag is off", async () => {
    const p = await publishedPhotobook(2200);
    const cat = await get(listCatalog(deps), `/v1/catalog?cast=${CAST_SLUG}&kind=photobook`);
    const item = cat.body.items.find((x: { id: string }) => x.id === p.id);
    expect(item).toMatchObject({
      kind: "photobook", trackCount: 0, durationMs: 0, photoCount: 2, webPriceJpy: 2200,
      artworkUrl: `https://previews.test/artwork/photobooks/${p.id}/${p.photos[0]}.jpg`,
    });
    // A listening-time filter never matches a product without audio.
    const short = await get(listCatalog(deps), `/v1/catalog?cast=${CAST_SLUG}&duration=lte15`);
    expect(short.body.items.map((x: { id: string }) => x.id)).not.toContain(p.id);

    const page = await loadProduct(deps, p.slug, null);
    expect(page).toMatchObject({ kind: "photobook", tracks: [], durationMs: 0, previewUrl: null, purchasable: true, ownedTrackIds: [] });
    expect(page?.artworkUrl).toBe(item.artworkUrl);
    expect(page?.photobook?.photoCount).toBe(2);
    expect(JSON.stringify(page)).not.toMatch(/photos\/|photo-masters\//);

    expect(await loadProduct(off, p.id, null)).toBeNull();
    const hidden = await get(listCatalog(off), `/v1/catalog?cast=${CAST_SLUG}`);
    expect(hidden.body.items.map((x: { id: string }) => x.id)).not.toContain(p.id);
    const other = await newUser();
    const refused = await checkout(off)(post("/v1/checkout", { productId: p.id, idempotencyKey: `idem-off-${other}` }, await auth(other)));
    expect(refused.status).toBe(409);
    expect((await refused.json()).error.reason).toBe("not_for_sale");
  });
});

describe("photobook-only products: buying and viewing (only apply_verified_purchase opens it)", () => {
  it("an unpaid web order opens nothing; the verified purchase does; it is then owned", async () => {
    const p = await publishedPhotobook();
    const u = await newUser();
    const c = await checkout(deps)(post("/v1/checkout", { productId: p.id, idempotencyKey: `idem-${u}` }, await auth(u)));
    expect(c.status).toBe(200); // an order without tracks can be created
    expect((await db.query("select state from orders where user_id = $1", [u])).rows.map((r) => r.state)).toEqual(["pending"]); // Stripe session open, not paid
    expect((await openBook(u, p.id)).status).toBe(403);

    await buy(u, p.slug);
    expect((await db.query("select count(*)::int n from purchase_grants where user_id = $1", [u])).rows[0].n).toBe(0); // no tracks, no grants
    const book = await openBook(u, p.id);
    expect(book.status).toBe(200);
    expect(book.body.photos.map((x: { id: string }) => x.id)).toEqual(p.photos);
    const list = await get(listPhotobooks(deps), "/v1/photobooks", u);
    expect(list.body.items).toEqual([expect.objectContaining({ productId: p.id, photoCount: 2 })]);
    const page = await loadProduct(deps, p.id, u);
    expect(page?.photobook?.owned).toBe(true);
    expect(page?.purchasable).toBe(false);
    const again = await checkout(deps)(post("/v1/checkout", { productId: p.id, idempotencyKey: `idem2-${u}` }, await auth(u)));
    expect(again.status).toBe(409);
    expect((await again.json()).error.reason).toBe("already_owned");
    // Another user, and the same user's purchase in the other billing environment, see nothing
    expect((await openBook(await newUser(), p.id)).status).toBe(403);
    const prod = await newUser();
    await buy(prod, p.slug, "production");
    expect((await openBook(prod, p.id)).status).toBe(403);
  });

  it("refund closes it; duplicate and late events never reopen it; partial refund keeps it under review", async () => {
    const p = await publishedPhotobook();
    const u = await newUser();
    const tx = await buy(u, p.slug);
    await db.query("select * from apply_refund('apple','sandbox',$1,'partial','partial refund')", [tx]);
    expect((await openBook(u, p.id)).status).toBe(200);
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [tx]);
    expect((await openBook(u, p.id)).status).toBe(403);
    expect((await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [tx])).rows[0].outcome).toBe("already_terminal");
    const late = await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,1980,'JPY',now())", [u, skuOf(p.slug), tx]);
    expect(late.rows[0].outcome).toBe("ignored_terminal");
    expect((await openBook(u, p.id)).status).toBe(403);

    // revoke (support / store revocation) closes it the same way
    const v = await newUser();
    const tx2 = await buy(v, p.slug);
    await db.query("select * from apply_refund('apple','sandbox',$1,'revoke','chargeback')", [tx2]);
    expect((await openBook(v, p.id)).status).toBe(403);
  });

  it("royalties use the cast's contract rate (talent ↔ management contract), like every other product", async () => {
    const p = await publishedPhotobook();
    const u = await newUser();
    await buy(u, p.slug);
    const ev = (await db.query("select kind, rate_bps, gross from royalty_live_events('sandbox') where product_id = $1", [p.id])).rows;
    expect(ev).toEqual([{ kind: "sale", rate_bps: 3500, gross: "1980" }]);
  });

  it("new releases are announced only while the photobook flag is on", async () => {
    const p = await readyPhotobook();
    expect((await cms("POST", `products/${p.id}/publish`, EDITOR, { expectedVersion: await version(p.id) })).status).toBe(200);
    await runNotifications({ db, notificationsEnabled: true, photobookEnabled: false, pushSender: createLogPushSender() });
    expect((await db.query("select state, reason from notification_events where product_id = $1", [p.id])).rows[0]).toEqual({ state: "skipped", reason: "kind_hidden" });
  });
});
