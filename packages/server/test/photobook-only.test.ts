import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateOfflineLicense, evaluatePhotobookLicense, publicKeyFromSecret } from "@mimii/domain";
import { describe, expect, it } from "vitest";
import {
  adminApi, checkout, createFileStore, createLogPushSender, getPhotobook, listCatalog, listPhotobooks, loadProduct, photobookLicense, runNotifications,
} from "../src/index";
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
    path.split("?")[0]!.split("/"),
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
/** Stand-in for the media worker's photo_mark job (jobs/transcode tests make real marked files). */
async function makeCopies(product: string): Promise<number> {
  const jobs = await db.query<{ id: string; order_id: string; code: string }>(
    `select j.id, j.order_id, m.code from media_jobs j join photobook_marks m on m.order_id = j.order_id
      where j.kind = 'photo_mark' and j.state = 'queued' and m.product_id = $1`,
    [product],
  );
  for (const j of jobs.rows) {
    const att = (await db.query<{ attempts: number }>(
      "update media_jobs set state = 'processing', attempts = attempts + 1, locked_at = now() where id = $1 returning attempts", [j.id],
    )).rows[0]!.attempts;
    const photos = await db.query<{ id: string }>("select id from photos where product_id = $1 and state = 'ready' and approved", [product]);
    const copies = photos.rows.map((p) => ({ photoId: p.id, viewKey: `photos/${product}/${p.id}/m/${j.order_id}.jpg` }));
    await db.query("select finish_media_job($1,$2,true,null,$3)", [j.id, att, JSON.stringify({ code: j.code, copies })]);
  }
  return jobs.rows.length;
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
      kind: "photobook", trackCount: 0, durationMs: 0, photoCount: 2, pageCount: 2, webPriceJpy: 2200,
      artworkUrl: `https://previews.test/artwork/photobooks/${p.id}/${p.photos[0]}.jpg`,
    });
    // A listening-time filter never matches a product without audio.
    const short = await get(listCatalog(deps), `/v1/catalog?cast=${CAST_SLUG}&duration=lte15`);
    expect(short.body.items.map((x: { id: string }) => x.id)).not.toContain(p.id);

    const page = await loadProduct(deps, p.slug, null);
    expect(page).toMatchObject({ kind: "photobook", tracks: [], durationMs: 0, previewUrl: null, purchasable: true, ownedTrackIds: [] });
    expect(page?.artworkUrl).toBe(item.artworkUrl);
    expect(page?.photobook?.photoCount).toBe(2);
    expect(page?.photobook?.pageCount).toBe(2);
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

describe("photobook-only products: artwork colour (ADR-0048 §2)", () => {
  it("the cover photo's colour is the work's artColor in the catalog, product page and the buyer's photobook", async () => {
    const p = await publishedPhotobook();
    const thumb = (ph: string) => `photos/${p.id}/${ph}/thumb.jpg`;
    const set = async (ph: string, source: string, color: string | null) =>
      (await db.query<{ ok: boolean }>("select set_photo_art_color($1,$2,$3) as ok", [ph, source, color])).rows[0]!.ok;
    const item = async () => (await get(listCatalog(deps), `/v1/catalog?cast=${CAST_SLUG}&kind=photobook`)).body.items.find((x: { id: string }) => x.id === p.id);
    expect((await item()).artColor).toBeNull(); // not computed yet
    expect(await set(p.photos[0]!, `photos/${p.id}/${p.photos[0]}/view.jpg`, "#223344")).toBe(false); // only from the thumbnail
    expect(await set(p.photos[1]!, thumb(p.photos[1]!), "#554433")).toBe(true); // not the cover: no effect
    expect((await item()).artColor).toBeNull();
    expect(await set(p.photos[0]!, thumb(p.photos[0]!), "#223344")).toBe(true);
    expect((await item()).artColor).toBe("#223344");
    expect((await loadProduct(deps, p.id, null))?.artColor).toBe("#223344");

    const u = await newUser();
    await buy(u, p.slug);
    const list = await get(listPhotobooks(deps), "/v1/photobooks", u);
    expect(list.body.items).toEqual([expect.objectContaining({ productId: p.id, artColor: "#223344" })]);
    const book = await openBook(u, p.id);
    expect(book.body.artColor).toBe("#223344");
  });

  it("photo_process results store the colour of the photo they made", async () => {
    const p = await product();
    const ph = await processedPhoto(p.id);
    await db.query("update photos set state = 'queued', view_key = null, thumb_key = null, sample_staging_key = null where id = $1", [ph]);
    const job = (await db.query<{ id: string }>(
      "insert into media_jobs(kind, photo_id, state, attempts, locked_at) values ('photo_process', $1, 'processing', 1, now()) returning id", [ph],
    )).rows[0]!.id;
    const prefix = `photos/${p.id}/${ph}`;
    const result = {
      viewKey: `${prefix}/view.jpg`, sampleKey: `${prefix}/sample.jpg`, thumbKey: `${prefix}/thumb.jpg`, width: 1600, height: 2400, viewBytes: 500,
      viewSha256: "c".repeat(64), source: { format: "jpeg", width: 1600, height: 2400 }, hdr: false, warnings: [], artColor: "#3A2B1C",
    };
    // A stale attempt changes nothing.
    await db.query("select finish_media_job($1, 7, true, null, $2)", [job, JSON.stringify(result)]);
    expect((await db.query("select state, art_color from photos where id = $1", [ph])).rows[0]).toEqual({ state: "queued", art_color: null });
    await db.query("select finish_media_job($1, 1, true, null, $2)", [job, JSON.stringify(result)]);
    expect((await db.query("select state, art_color, art_color_source from photos where id = $1", [ph])).rows[0])
      .toEqual({ state: "ready", art_color: "#3A2B1C", art_color_source: `${prefix}/thumb.jpg` });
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
    expect(list.body.items).toEqual([expect.objectContaining({ productId: p.id, photoCount: 2, pageCount: 2 })]);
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

const SUPPORT = await staff("support");
describe("buyer copies with the purchase code (ADR-0021)", () => {
  it("each buyer is served only their own marked copies; staff find the order from the code; refunds remove them", async () => {
    const p = await publishedPhotobook();
    const a = await newUser();
    const b = await newUser();
    const txA = await buy(a, p.slug);
    await buy(b, p.slug);
    const orderOf = async (u: string) => (await db.query("select id from orders where user_id = $1 and product_id = $2", [u, p.id])).rows[0].id as string;
    const [oa, ob] = [await orderOf(a), await orderOf(b)];
    const marks = (await db.query("select order_id, code, state from photobook_marks where product_id = $1 order by code", [p.id])).rows;
    expect(marks).toHaveLength(2);
    expect(marks.every((m) => m.state === "queued" && /^[0-9A-HJKMNP-TV-Z]{8}$/.test(m.code))).toBe(true);
    expect(marks[0].code).not.toBe(marks[1].code);

    expect((await openBook(a, p.id)).body.status).toBe("preparing");
    expect(await makeCopies(p.id)).toBe(2);
    const keyOf = async (u: string) => {
      const book = await openBook(u, p.id);
      expect(book.body.status).toBe("ready");
      const { verifyMediaTicket } = await import("@mimii/domain");
      const t = await verifyMediaTicket(book.body.photos[0].view.stream.headers.authorization.replace("Bearer ", ""), deps.mediaTicketSecret);
      return t.ok ? t.payload.key : null;
    };
    expect(await keyOf(a)).toBe(`photos/${p.id}/${p.photos[0]}/m/${oa}.jpg`);
    expect(await keyOf(b)).toBe(`photos/${p.id}/${p.photos[0]}/m/${ob}.jpg`);

    // Staff: the code read from a leaked photo (XXXX-XXXX) finds the order; the search is audited
    // without the term; the order shows its code. Client roles never see codes.
    const code = marks.find((m) => m.order_id === oa)!.code as string;
    const shown = `${code.slice(0, 4)}-${code.slice(4)}`;
    const found = await cms("GET", `orders?q=${shown.toLowerCase()}`, SUPPORT);
    expect(found.status).toBe(200);
    expect(found.body.items.map((o: { id: string }) => o.id)).toEqual([oa]);
    const audit = (await db.query("select detail from audit_logs where actor = $1 and action = 'order.search' order by id desc limit 1", [SUPPORT])).rows[0].detail;
    expect(audit).toEqual({ kind: "mark_code", results: 1 });
    const detail = await cms("GET", `orders/${oa}`, SUPPORT);
    expect(detail.body.photobookMark).toEqual({ code: shown, state: "ready", copies: 2 });
    expect((await cms("GET", `orders?q=0000-0000`, SUPPORT)).body.items).toEqual([]);

    // Full refund: closed, and the copies are queued for deletion.
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [txA]);
    expect((await openBook(a, p.id)).status).toBe(403);
    expect((await db.query("select state from media_jobs where order_id = $1 and kind = 'photo_mark_purge'", [oa])).rows[0].state).toBe("queued");
    expect((await openBook(b, p.id)).body.status).toBe("ready"); // the other buyer is unaffected
  });

  it("a failed copy job shows 'failed' and is retried after a pause; a missing copy is made again", async () => {
    const p = await publishedPhotobook();
    const u = await newUser();
    await buy(u, p.slug);
    const order = (await db.query("select id from orders where user_id = $1", [u])).rows[0].id;
    const job = (await db.query("update media_jobs set state = 'processing', attempts = 1 where order_id = $1 and kind = 'photo_mark' returning id", [order])).rows[0].id;
    await db.query("select finish_media_job($1, 1, false, 'disk full (test)', null)", [job]);
    const failed = await openBook(u, p.id);
    expect(failed.body.status).toBe("failed");
    expect(failed.body.photos.every((x: { view: unknown }) => x.view === null)).toBe(true);
    await db.query("update media_jobs set updated_at = now() - interval '6 minutes' where id = $1", [job]);
    expect((await openBook(u, p.id)).body.status).toBe("preparing");
    expect(await makeCopies(p.id)).toBe(1);
    expect((await openBook(u, p.id)).body.status).toBe("ready");
    await db.query("delete from photobook_mark_copies where order_id = $1 and photo_id = $2", [order, p.photos[1]]);
    expect((await openBook(u, p.id)).body.status).toBe("preparing");
    expect(await makeCopies(p.id)).toBe(1);
    expect((await openBook(u, p.id)).body.status).toBe("ready");
  });

  it("the tables are not reachable by client roles", async () => {
    for (const t of ["photobook_marks", "photobook_mark_copies"]) {
      const r = await db.query("select has_table_privilege('authenticated', $1, 'select') as a, has_table_privilege('anon', $1, 'select') as b", [`public.${t}`]);
      expect(r.rows[0]).toEqual({ a: false, b: false });
    }
    for (const f of ["queue_photobook_mark(uuid, boolean)", "queue_photobook_purge(uuid)", "new_photobook_mark_code()"]) {
      const r = await db.query("select has_function_privilege('authenticated', $1, 'execute') as a", [`public.${f}`]);
      expect(r.rows[0].a).toBe(false);
    }
  });
});

// ADR-0026: offline photobooks. The app keeps the buyer's marked copies, encrypted, while it holds a
// signed license renewed online (same rules as audio downloads, ADR-0007).
async function license(user: string, id: string, device: string, d = deps) {
  const res = await photobookLicense(d)(
    new Request(`https://api.test/v1/photobooks/${id}/license`, {
      method: "POST", headers: { ...(await auth(user)), "content-type": "application/json" }, body: JSON.stringify({ deviceId: device }),
    }),
    id,
  );
  return { status: res.status, body: await res.json() };
}
const PUB = publicKeyFromSecret(deps.licenseSigningKey);
const ctx = (u: string, device: string, productId: string) => ({ userId: u, deviceId: device, nowMs: Date.now(), highWaterMs: 0, productId });
const live = async (u: string, id: string) =>
  Number((await db.query("select count(*) from photobook_licenses where user_id = $1 and product_id = $2 and revoked_at is null", [u, id])).rows[0].count);

describe("offline photobooks: licenses (ADR-0026)", () => {
  it("only the buyer, only once their copies exist; the license is bound to user, device and photobook", async () => {
    const p = await publishedPhotobook();
    const u = await newUser();
    const other = await newUser();
    expect((await license(u, p.id, "device-pb-0001", off)).status).toBe(404);
    expect((await license(u, p.id, "device-pb-0001")).status).toBe(403); // not bought
    expect((await license(u, randomUUID(), "device-pb-0001")).status).toBe(403); // does not exist: same answer
    expect((await license(u, "not-a-uuid", "device-pb-0001")).status).toBe(403);
    expect((await license(u, p.id, "short")).status).toBe(400);
    await buy(u, p.slug);
    const early = await license(u, p.id, "device-pb-0001");
    expect(early.status).toBe(409);
    expect(early.body.error.reason).toBe("not_ready");
    await openBook(u, p.id); // queues the copies (as the viewer does)
    await makeCopies(p.id);
    const ok = await license(u, p.id, "device-pb-0001");
    expect(ok.status).toBe(200);
    const lic = ok.body.license as string;
    expect(lic.startsWith("P1.")).toBe(true);
    const d = evaluatePhotobookLicense(lic, PUB, ctx(u, "device-pb-0001", p.id));
    expect(d.ok && d.payload).toMatchObject({ sub: u, pbk: p.id, dev: "device-pb-0001", env: "sandbox" });
    if (d.ok) expect(d.remainingMs).toBeGreaterThan(6.9 * 86_400_000);
    expect(evaluatePhotobookLicense(lic, PUB, ctx(u, "device-pb-0001", randomUUID()))).toEqual({ ok: false, reason: "wrong_photobook" });
    expect(evaluatePhotobookLicense(lic, PUB, ctx(u, "device-pb-other", p.id))).toEqual({ ok: false, reason: "wrong_device" });
    expect(evaluatePhotobookLicense(lic, PUB, ctx(other, "device-pb-0001", p.id))).toEqual({ ok: false, reason: "wrong_user" });
    // an audio license verifier never accepts a photobook license
    expect(evaluateOfflineLicense(lic, PUB, ctx(u, "device-pb-0001", p.id))).toEqual({ ok: false, reason: "malformed" });
    // renewing on the same device replaces the previous license
    expect((await license(u, p.id, "device-pb-0001")).status).toBe(200);
    expect(await live(u, p.id)).toBe(1);
    // another account never gets one
    expect((await license(other, p.id, "device-pb-0001")).status).toBe(403);
    // the production deployment does not license a sandbox purchase
    expect((await license(u, p.id, "device-pb-0001", { ...deps, environment: "production" })).status).toBe(403);
  });

  it("refunds and cancellations revoke it and renewal fails; duplicate and late events never reopen it; a partial refund keeps it", async () => {
    const p = await publishedPhotobook();
    const u = await newUser();
    const tx = await buy(u, p.slug);
    await openBook(u, p.id);
    await makeCopies(p.id);
    expect((await license(u, p.id, "device-pb-r001")).status).toBe(200);
    await db.query("select * from apply_refund('apple','sandbox',$1,'partial','partial refund')", [tx]);
    expect(await live(u, p.id)).toBe(1);
    expect((await license(u, p.id, "device-pb-r001")).status).toBe(200);
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [tx]);
    expect(await live(u, p.id)).toBe(0);
    expect((await license(u, p.id, "device-pb-r001")).status).toBe(403);
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [tx]);
    await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,1980,'JPY',now())", [u, skuOf(p.slug), tx]);
    expect((await license(u, p.id, "device-pb-r001")).status).toBe(403);
    expect(await live(u, p.id)).toBe(0);

    const v = await newUser();
    const tx2 = await buy(v, p.slug);
    await openBook(v, p.id);
    await makeCopies(p.id);
    expect((await license(v, p.id, "device-pb-r002")).status).toBe(200);
    await db.query("select * from apply_refund('apple','sandbox',$1,'revoke','chargeback')", [tx2]);
    expect(await live(v, p.id)).toBe(0);
    expect((await license(v, p.id, "device-pb-r002")).status).toBe(403);
  });

  it("at most 5 devices per account, counted across audio downloads and photobooks", async () => {
    const p = await publishedPhotobook();
    const u = await newUser();
    await buy(u, p.slug);
    await openBook(u, p.id);
    await makeCopies(p.id);
    // one device already holds an audio download license
    const track = await readyTrack();
    const asset = (await db.query<{ id: string }>(
      `insert into assets(track_id, kind, bucket, object_key, version, duration_ms, bytes, codec, channels, sample_rate, state, qc_passed)
       values ($1::uuid,'delivery','private','delivery/'||$1::text||'/v1/a.m4a',1,600000,19200000,'aac',2,48000,'ready',true) returning id`, [track],
    )).rows[0]!.id;
    await db.query(
      "insert into device_licenses(user_id, track_id, device_id, asset_id, environment, expires_at) values ($1,$2,'device-audio-1',$3,'sandbox', now() + interval '7 days')",
      [u, track, asset],
    );
    for (let i = 2; i <= 5; i++) expect((await license(u, p.id, `device-pb-l00${i}`)).status).toBe(200);
    const sixth = await license(u, p.id, "device-pb-l006");
    expect(sixth.status).toBe(409);
    expect(sixth.body.error.reason).toBe("device_limit");
    // a device that already counts can still have it
    expect((await license(u, p.id, "device-audio-1")).status).toBe(200);
    expect((await license(u, p.id, "device-pb-l003")).status).toBe(200);
    // the audio side counts photobook-only devices too
    expect((await db.query("select other_licensed_devices($1,'device-new-x') as n", [u])).rows[0].n).toBe(5);
    // expired licenses free their device
    await db.query("update photobook_licenses set issued_at = now() - interval '8 days', expires_at = now() - interval '1 day' where user_id = $1 and device_id = 'device-pb-l005'", [u]);
    expect((await license(u, p.id, "device-pb-l006")).status).toBe(200);
  });

  it("account deletion revokes them; the table and functions are not reachable by client roles", async () => {
    const p = await publishedPhotobook();
    const u = await newUser();
    await buy(u, p.slug);
    await openBook(u, p.id);
    await makeCopies(p.id);
    expect((await license(u, p.id, "device-pb-d001")).status).toBe(200);
    await db.query("select begin_account_deletion($1)", [u]);
    expect(await live(u, p.id)).toBe(0);
    const t = await db.query("select has_table_privilege('authenticated','public.photobook_licenses','select') as a, has_table_privilege('anon','public.photobook_licenses','select') as b");
    expect(t.rows[0]).toEqual({ a: false, b: false });
    for (const f of ["issue_photobook_license(uuid, uuid, text, text, interval)", "other_licensed_devices(uuid, text)", "issue_device_license(uuid, uuid, text, integer, text, interval)"]) {
      const r = await db.query("select has_function_privilege('authenticated', $1, 'execute') as a, has_function_privilege('anon', $1, 'execute') as b", [`public.${f}`]);
      expect(r.rows[0]).toEqual({ a: false, b: false });
    }
  });
});
