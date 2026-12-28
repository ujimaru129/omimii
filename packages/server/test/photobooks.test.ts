import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyMediaTicket } from "@mimii/domain";
import { describe, expect, it } from "vitest";
import { adminApi, type AdminDeps, checkout, createFileStore, getPhotobook, getProduct, getSceneBook, listCatalog, listPhotobooks, loadProduct } from "../src/index";
import { db, makeDeps, newUser, post, tokenFor } from "./helpers";

// Phase2 P2-5: PREMIUM = photobook + voice (ADR-0018). Synthetic data only; no real people or photos.

const CAST = randomUUID();
await db.query("insert into casts(id, slug, name, image_approved, published) values ($1, $2, '写真集テスト用キャスト', true, true)", [CAST, `pb-cast-${CAST.slice(0, 8)}`]);
await db.query(
  `insert into cast_contracts(cast_id, adult_verified, starts_at, continuing_access, terms_ref, royalty_bps)
   values ($1, true, '2026-01-01T00:00:00+09', true, 'TEST-ONLY-NOT-A-CONTRACT', 2000)`,
  [CAST],
);

const root = mkdtempSync(join(tmpdir(), "pb-"));
const store = createFileStore({ root, baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
const { deps: base } = makeDeps();
const deps = { ...base, photobookEnabled: true };
const off = { ...base, photobookEnabled: false };

function cmsApi(over: Partial<AdminDeps> = {}) {
  const api = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store, photobookEnabled: true, requireDualApproval: false, ...over });
  return async (method: string, path: string, user: string, body?: unknown) => {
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
  };
}
const cms = cmsApi();

async function staff(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}
const EDITOR = await staff("editor");
const ADMIN = await staff("admin");
const FINANCE = await staff("finance");

async function readyTrack(): Promise<string> {
  const id = randomUUID();
  await db.query("insert into tracks(id, cast_id, title, duration_ms, artwork_approved, status) values ($1,$2,'写真集のボイス',600000,true,'draft')", [id, CAST]);
  await db.query(
    `insert into assets(track_id, kind, bucket, object_key, version, duration_ms, bytes, codec, channels, sample_rate, state, qc_passed)
     values ($1::uuid,'delivery','private','delivery/'||$1::text||'/v1/a.m4a',1,600000,19200000,'aac',2,48000,'ready',true),
            ($1::uuid,'preview','public','previews/'||$1::text||'/v1/p.m4a',1,60000,1920000,'aac',2,48000,'ready',true)`,
    [id],
  );
  return id;
}

/** A draft premium product with one voice track (no SKUs yet). */
async function premium(kind = "premium"): Promise<{ id: string; slug: string; track: string }> {
  const id = randomUUID();
  const slug = `pb-${id.slice(0, 8)}`;
  const track = await readyTrack();
  await db.query("insert into products(id, slug, title, cast_id, kind, price_jpy, status) values ($1,$2,'写真集テスト',$3,$4,3300,'draft')", [id, slug, CAST, kind]);
  await db.query("insert into product_tracks(product_id, track_id, position) values ($1,$2,1)", [id, track]);
  return { id, slug, track };
}
const skuOf = (slug: string) => `jp.example.photobook.${slug.replace(/-/g, "_")}`;
async function addSkus(p: { id: string; slug: string }) {
  await db.query(
    `insert into skus(product_id, provider, external_id, environment, active)
     values ($1,'apple',$2,'any',true), ($1,'google',$2,'any',true), ($1,'stripe','price_'||$3,'sandbox',true)`,
    [p.id, skuOf(p.slug), p.slug.replace(/-/g, "_")],
  );
}

/** A processed photo, as the media worker leaves it (files exist in the private store). */
async function processedPhoto(product: string, alt: string | null = "窓辺で笑う横顔（テスト用の説明）"): Promise<string> {
  const id = randomUUID();
  const pos = (await db.query<{ n: number }>("select coalesce(max(position),0)+1 as n from photos where product_id = $1", [product])).rows[0]!.n;
  const prefix = `photos/${product}/${id}`;
  await db.query(
    `insert into photos(id, product_id, position, alt_text, master_key, master_bytes, master_sha256, state, width, height,
                        view_key, thumb_key, sample_staging_key, view_bytes)
     values ($1,$2,$3,$4,$5,1000,$6,'ready',2400,1600,$7,$8,$9,500)`,
    [id, product, pos, alt, `photo-masters/${product}/${id}.jpg`, "a".repeat(64), `${prefix}/view.jpg`, `${prefix}/thumb.jpg`, `${prefix}/sample.jpg`],
  );
  for (const name of ["view", "thumb", "sample"]) {
    const file = join(root, "f.jpg");
    writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2]));
    await store.upload("private", `${prefix}/${name}.jpg`, file, "image/jpeg");
  }
  return id;
}

const blockers = async (product: string) =>
  (await db.query<{ b: string }>("select b from publish_blockers($1,'sandbox') b", [product])).rows.map((r) => r.b).sort();

/** Complete, published premium product with 3 photos (1 sample) and active photo rights. */
async function publishedPremium(opts: { firstIsSpread?: boolean } = {}): Promise<{ id: string; slug: string; track: string; photos: string[] }> {
  const p = await premium();
  const photos = [await processedPhoto(p.id), await processedPhoto(p.id), await processedPhoto(p.id)];
  for (const ph of photos) expect((await cms("POST", `photos/${ph}/review`, EDITOR, { approved: true })).status).toBe(200);
  if (opts.firstIsSpread) expect((await cms("PUT", `photos/${photos[0]}/spread`, EDITOR, { spread: true })).status).toBe(200);
  expect((await cms("POST", `photos/${photos[0]}/sample`, EDITOR, { sample: true })).status).toBe(200);
  expect((await cms("POST", `products/${p.id}/photo-rights`, ADMIN, {
    holder: "テスト写真事務所（架空）", termsRef: "TEST-ONLY-PHOTO-RIGHTS", startsAt: "2026-01-01T00:00:00+09:00", endsAt: null, continuingAccess: true,
  })).status).toBe(201);
  await addSkus(p);
  const v = (await db.query<{ version: number }>("select version from products where id = $1", [p.id])).rows[0]!.version;
  const r = await cms("POST", `products/${p.id}/publish`, EDITOR, { expectedVersion: v });
  expect(r).toMatchObject({ status: 200 });
  return { ...p, photos };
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

async function buy(user: string, slug: string, tx = `tx-pb-${randomUUID()}`) {
  const r = await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,3300,'JPY',now())", [user, skuOf(slug), tx]);
  expect(r.rows[0].outcome).toBe("granted");
  return tx;
}
const auth = async (u: string) => ({ authorization: `Bearer ${await tokenFor(u)}` });
const get = async (h: (req: Request) => Promise<Response>, path: string, user?: string) => {
  const res = await h(new Request(`https://api.test${path}`, { headers: user ? await auth(user) : {} }));
  return { status: res.status, body: await res.json() };
};
const openBook = (user: string, product: string, d = deps) => get((req) => getPhotobook(d)(req, product), `/v1/photobooks/${product}`, user);

describe("premium publish gate (SPEC 7: 画像審査・写真権利)", () => {
  it("each photobook rule blocks on its own; a complete premium product has no blockers", async () => {
    const p = await premium();
    await addSkus(p); // freezes the voice composition (the photo set is a separate lock)
    expect(await blockers(p.id)).toEqual(["photo_rights_missing", "photobook_no_photos", "photobook_no_sample"]);
    const a = await processedPhoto(p.id, null);
    expect(await blockers(p.id)).toEqual(["photo_rights_missing", "photobook_alt_missing", "photobook_no_sample", "photobook_photo_unapproved"]);
    expect((await cms("PUT", `photos/${a}/alt`, EDITOR, { altText: "  ソファでくつろぐ全身（テスト）  " })).status).toBe(200);
    expect((await cms("POST", `photos/${a}/review`, EDITOR, { approved: true })).status).toBe(200);
    expect((await cms("POST", `photos/${a}/sample`, EDITOR, { sample: true })).status).toBe(200);
    expect(await blockers(p.id)).toEqual(["photo_rights_missing"]);
    const ended = await cms("POST", `products/${p.id}/photo-rights`, ADMIN, {
      holder: "テスト写真事務所（架空）", termsRef: "TEST-ONLY", startsAt: "2026-01-01T00:00:00+09:00", endsAt: "2026-02-01T00:00:00+09:00", continuingAccess: false,
    });
    expect(ended.status).toBe(201);
    expect(await blockers(p.id)).toEqual(["photo_rights_not_active"]);
    await cms("POST", `products/${p.id}/photo-rights`, ADMIN, {
      id: ended.body.id, holder: "テスト写真事務所（架空）", termsRef: "TEST-ONLY", startsAt: "2026-01-01T00:00:00+09:00", endsAt: null, continuingAccess: false,
    });
    expect(await blockers(p.id)).toEqual([]);
    // A new upload is not processed, reviewed or described yet
    const ph = await cms("POST", "photos/upload", EDITOR, { productId: p.id, bytes: 1000, sha256: "c".repeat(64), contentType: "image/jpeg" });
    expect(ph.status).toBe(201);
    expect(await blockers(p.id)).toEqual(["photobook_alt_missing", "photobook_photo_not_ready", "photobook_photo_unapproved"]);
  });

  it("FEATURE_PHOTOBOOK_VIEWER off: premium cannot be published and does not exist for buyers", async () => {
    const p = await premium();
    const ph = await processedPhoto(p.id);
    await cms("POST", `photos/${ph}/review`, EDITOR, { approved: true });
    await cms("POST", `photos/${ph}/sample`, EDITOR, { sample: true });
    await cms("POST", `products/${p.id}/photo-rights`, ADMIN, { holder: "架空", termsRef: "TEST-ONLY", startsAt: "2026-01-01T00:00:00+09:00", endsAt: null, continuingAccess: true });
    await addSkus(p);
    const flagOff = cmsApi({ photobookEnabled: false });
    expect((await flagOff("GET", `products/${p.id}`, EDITOR)).body.blockers).toEqual(["photobook_not_enabled"]);
    const v = (await db.query<{ version: number }>("select version from products where id = $1", [p.id])).rows[0]!.version;
    const r = await flagOff("POST", `products/${p.id}/publish`, EDITOR, { expectedVersion: v });
    expect(r.status).toBe(409);
    expect(r.body.error.message).toMatch(/photobook_not_enabled/);
    expect(r.body.error.reason).toBe("publish_blocked");
    expect((await cms("POST", `products/${p.id}/publish`, EDITOR, { expectedVersion: v })).status).toBe(200);

    // Turned off after publishing: no product page, no catalog entry, no viewer.
    expect(await loadProduct(off, p.id, null)).toBeNull();
    const cat = await get(listCatalog(off), `/v1/catalog?cast=${(await db.query("select slug from casts where id=$1", [CAST])).rows[0].slug}`);
    expect(cat.body.items.map((x: { id: string }) => x.id)).not.toContain(p.id);
    const u = await newUser();
    await buy(u, p.slug);
    const viewer = await openBook(u, p.id, off);
    expect(viewer.status).toBe(404);
    expect(viewer.body.error.reason).toBe("feature_disabled");
  });
});

describe("CMS photo editing (editor; blocking and rights: admin)", () => {
  it("upload needs a premium product; reorder / alt / review / sample / delete keep the book consistent", async () => {
    const short = await premium("short");
    const bad = await cms("POST", "photos/upload", EDITOR, { productId: short.id, bytes: 1000, sha256: "d".repeat(64), contentType: "image/jpeg" });
    expect(bad.status).toBe(400);

    const p = await premium();
    // upload: signed PUT to the private bucket; the server checks the stored object before queueing
    const up = await cms("POST", "photos/upload", EDITOR, { productId: p.id, bytes: 7, sha256: "e".repeat(64), contentType: "image/jpeg" });
    expect(up.status).toBe(201);
    const masterKey = (await db.query("select master_key from photos where id = $1", [up.body.photoId])).rows[0].master_key;
    expect(masterKey).toMatch(new RegExp(`^photo-masters/${p.id}/${up.body.photoId}\\.jpg$`));
    expect((await cms("POST", `photos/${up.body.photoId}/complete`, EDITOR)).status).toBe(409); // nothing stored yet
    const html = join(root, "x.html");
    writeFileSync(html, "<html>!!</html>");
    await store.upload("private", masterKey, html, "image/jpeg");
    expect((await cms("POST", `photos/${up.body.photoId}/complete`, EDITOR)).status).toBe(400); // not a JPEG
    const jpg = join(root, "x.jpg");
    writeFileSync(jpg, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    await store.upload("private", masterKey, jpg, "image/jpeg");
    const done = await cms("POST", `photos/${up.body.photoId}/complete`, EDITOR);
    expect(done.status).toBe(202);
    expect((await cms("POST", `photos/${up.body.photoId}/complete`, EDITOR)).body.jobId).toBe(done.body.jobId); // idempotent
    expect((await db.query("select state from photos where id = $1", [up.body.photoId])).rows[0].state).toBe("queued");
    // No worker in this test: leave the shared queue clean for other tests (admin.test claims jobs).
    await db.query("update media_jobs set state = 'failed' where id = $1", [done.body.jobId]);
    await db.query("update photos set state = 'failed' where id = $1", [up.body.photoId]);

    const [a, b, c] = [await processedPhoto(p.id), await processedPhoto(p.id), await processedPhoto(p.id)];
    let book = (await cms("GET", `products/${p.id}/photobook`, EDITOR)).body;
    expect(book.photos.map((x: { id: string }) => x.id)).toEqual([up.body.photoId, a, b, c]);
    expect(book.photos[1].thumbUrl).toMatch(/^https:\/\/storage\.test\//); // short-lived signed URL for reviewers
    expect(book.rights).toBeNull(); // agreement details: admin / finance only
    expect((await cms("GET", `products/${p.id}/photobook`, FINANCE)).status).toBe(403);
    expect((await cms("GET", `products/${p.id}/photobook`, ADMIN)).body.rights).toEqual([]);

    // reorder needs the current version and every photo exactly once
    expect((await cms("PUT", `products/${p.id}/photos/order`, EDITOR, { expectedVersion: book.version, photoIds: [c, b, a] })).status).toBe(400);
    expect((await cms("PUT", `products/${p.id}/photos/order`, EDITOR, { expectedVersion: book.version - 1, photoIds: [c, b, a, up.body.photoId] })).status).toBe(409);
    expect((await cms("PUT", `products/${p.id}/photos/order`, EDITOR, { expectedVersion: book.version, photoIds: [c, b, a, up.body.photoId] })).status).toBe(200);
    // alt text: trimmed, 1–200 chars, no control characters
    expect((await cms("PUT", `photos/${a}/alt`, EDITOR, { altText: "a\u0007b" })).status).toBe(400);
    expect((await cms("PUT", `photos/${a}/alt`, EDITOR, { altText: "x".repeat(201) })).status).toBe(400);
    // review: rejecting needs a reason; approving a photo that is not processed is refused
    expect((await cms("POST", `photos/${b}/review`, EDITOR, { approved: false })).status).toBe(400);
    expect((await cms("POST", `photos/${up.body.photoId}/review`, EDITOR, { approved: true })).status).toBe(409);
    // samples: approved only, at most 3; the public copy appears and disappears with the choice
    expect((await cms("POST", `photos/${a}/sample`, EDITOR, { sample: true })).status).toBe(409);
    for (const x of [a, b, c]) await cms("POST", `photos/${x}/review`, EDITOR, { approved: true });
    for (const x of [a, b, c]) expect((await cms("POST", `photos/${x}/sample`, EDITOR, { sample: true })).status).toBe(200);
    const pub = `artwork/photobooks/${p.id}/${a}.jpg`;
    expect(await store.head("public", pub)).not.toBeNull();
    const extra = await processedPhoto(p.id);
    await cms("POST", `photos/${extra}/review`, EDITOR, { approved: true });
    const limit = await cms("POST", `photos/${extra}/sample`, EDITOR, { sample: true });
    expect(limit.status).toBe(409);
    expect(limit.body.error.message).toMatch(/sample_limit/);
    expect(await store.head("public", `artwork/photobooks/${p.id}/${extra}.jpg`)).toBeNull(); // copy undone
    // un-approving a sample withdraws its public copy
    expect((await cms("POST", `photos/${a}/review`, EDITOR, { approved: false, note: "肌の露出を再確認" })).status).toBe(200);
    expect(await store.head("public", pub)).toBeNull();
    expect((await db.query("select sample_key, approved, review_note from photos where id = $1", [a])).rows[0]).toEqual({ sample_key: null, approved: false, review_note: "肌の露出を再確認" });

    // delete: storage objects go, positions close up
    expect((await cms("DELETE", `photos/${b}`, EDITOR)).status).toBe(204);
    expect(await store.head("public", `artwork/photobooks/${p.id}/${b}.jpg`)).toBeNull();
    expect(await store.head("private", `photos/${p.id}/${b}/view.jpg`)).toBeNull();
    book = (await cms("GET", `products/${p.id}/photobook`, EDITOR)).body;
    expect(book.photos.map((x: { id: string; position: number }) => `${x.position}:${x.id}`)).toEqual([`1:${c}`, `2:${a}`, `3:${up.body.photoId}`, `4:${extra}`]);

    const actions = (await db.query("select action from audit_logs where detail->>'product_id' = $1 or entity_id = any($2) order by id", [p.id, [p.id, up.body.photoId]])).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["photo.upload_begin", "photo.upload_complete", "photo.reorder", "photo.review", "photo.sample", "photo.delete"]));
  });

  it("support / finance cannot edit; editors cannot block or sign rights; denials are audited", async () => {
    const p = await premium();
    const ph = await processedPhoto(p.id);
    const support = await staff("support");
    expect((await cms("PUT", `photos/${ph}/alt`, support, { altText: "テスト" })).status).toBe(403);
    expect((await cms("POST", `photos/${ph}/review`, FINANCE, { approved: true })).status).toBe(403);
    expect((await cms("POST", `photos/${ph}/block`, EDITOR, { basis: "契約の終了により掲載を止める（テスト）" })).status).toBe(403);
    expect((await cms("POST", `products/${p.id}/photo-rights`, EDITOR, {
      holder: "架空", termsRef: "TEST-ONLY", startsAt: "2026-01-01T00:00:00+09:00", endsAt: null, continuingAccess: true,
    })).status).toBe(403);
    const denied = (await db.query("select action from audit_logs where actor = any($1) and outcome = 'denied'", [[support, FINANCE, EDITOR]])).rows.map((r) => r.action);
    expect(denied).toEqual(expect.arrayContaining(["photo.alt", "photo.review", "photo.block", "photo_rights.upsert"]));
    // photos only belong to premium products, and a premium product with photos keeps its kind
    expect((await cms("PATCH", `products/${p.id}`, EDITOR, { expectedVersion: (await db.query("select version from products where id=$1", [p.id])).rows[0].version, kind: "short" })).status).toBe(409);
  });

  it("the photo set is fixed once the product is in review, on sale or has orders", async () => {
    const p = await publishedPremium();
    const extra = await cms("POST", "photos/upload", EDITOR, { productId: p.id, bytes: 1000, sha256: "f".repeat(64), contentType: "image/jpeg" });
    expect(extra.status).toBe(409);
    expect(extra.body.error.reason).toBe("photos_frozen");
    expect((await cms("DELETE", `photos/${p.photos[1]}`, EDITOR)).status).toBe(409);
    expect((await cms("POST", `photos/${p.photos[1]}/review`, EDITOR, { approved: false, note: "公開後の差し戻し" })).status).toBe(409);
    expect((await cms("POST", `photos/${p.photos[1]}/sample`, EDITOR, { sample: true })).status).toBe(409);
    // alt text stays editable for screen readers (no change to what was sold), and is audited
    expect((await cms("PUT", `photos/${p.photos[1]}/alt`, EDITOR, { altText: "読み上げの説明を改善（テスト）" })).status).toBe(200);
    // delisted → back to draft is impossible with orders: the photo set stays fixed
    const u = await newUser();
    await buy(u, p.slug);
    await cms("POST", `products/${p.id}/delist`, EDITOR, { reason: "テストの販売停止" });
    await db.query("update products set status = 'draft' where id = $1", [p.id]);
    expect((await cms("DELETE", `photos/${p.photos[2]}`, EDITOR)).status).toBe(409);
    await expect(db.query("delete from photos where id = $1", [p.photos[2]])).rejects.toThrow(/photos_frozen/);
  });

  it("a landscape photo can be marked as a two-page spread while the photo set can change", async () => {
    const p = await premium();
    const wide = await processedPhoto(p.id); // 2400 × 1600
    const tall = await processedPhoto(p.id);
    await db.query("update photos set width = 1600, height = 2400 where id = $1", [tall]);
    const v0 = (await db.query<{ version: number }>("select version from products where id = $1", [p.id])).rows[0]!.version;
    const on = await cms("PUT", `photos/${wide}/spread`, EDITOR, { spread: true });
    expect(on.status).toBe(200);
    expect(on.body.version).toBe(v0 + 1); // part of what approvers approve
    expect((await cms("PUT", `photos/${wide}/spread`, EDITOR, { spread: true })).body.version).toBe(v0 + 1); // no change, no bump
    const book = (await cms("GET", `products/${p.id}/photobook`, EDITOR)).body;
    expect(book.photos.map((x: { spread: boolean }) => x.spread)).toEqual([true, false]);
    // only a processed landscape photo
    expect((await cms("PUT", `photos/${tall}/spread`, EDITOR, { spread: true })).status).toBe(400);
    await expect(db.query("update photos set spread = true where id = $1", [tall])).rejects.toThrow(/photos_spread_landscape/);
    expect((await cms("PUT", `photos/${wide}/spread`, EDITOR, { spread: "yes" })).status).toBe(400);
    expect((await cms("PUT", `photos/${randomUUID()}/spread`, EDITOR, { spread: true })).status).toBe(404);
    expect((await cms("PUT", `photos/${wide}/spread`, FINANCE, { spread: false })).status).toBe(403);
    const audit = (await db.query("select detail from audit_logs where entity_id = $1 and action = 'photo.spread'", [wide])).rows;
    expect(audit).toEqual([{ detail: { product_id: p.id, spread: true } }]);

    // once on sale the mark is fixed with the rest of the photo set, also for direct updates
    const sold = await publishedPremium();
    const r = await cms("PUT", `photos/${sold.photos[1]}/spread`, EDITOR, { spread: true });
    expect(r.status).toBe(409);
    expect(r.body.error.reason).toBe("photos_frozen");
    await expect(db.query("update photos set spread = true where id = $1", [sold.photos[1]])).rejects.toThrow(/photos_frozen/);
  });
});

describe("buying and viewing (grants only from apply_verified_purchase)", () => {
  it("product page: public samples, photo count, ownership; owning the voice as a single does not own the photos", async () => {
    // The first photo (2400×1600) is a two-page spread: buyers see pages, so 3 photos make 4 pages.
    const p = await publishedPremium({ firstIsSpread: true });
    const anon = await loadProduct(deps, p.slug, null);
    expect(anon?.kind).toBe("premium");
    expect(anon?.photobook).toEqual({
      photoCount: 3,
      pageCount: 4,
      samples: [{ url: `https://previews.test/artwork/photobooks/${p.id}/${p.photos[0]}.jpg`, width: 1200, height: 800, alt: "窓辺で笑う横顔（テスト用の説明）" }],
      owned: false,
    });
    expect(anon?.purchasable).toBe(true);
    expect(JSON.stringify(anon)).not.toMatch(/photos\/|photo-masters\//); // no private keys on the public page

    // A user who already owns the voice track through another product can still buy the photobook.
    const single = await premium("short");
    await db.query("delete from product_tracks where product_id = $1", [single.id]);
    await db.query("insert into product_tracks(product_id, track_id, position) values ($1,$2,1)", [single.id, p.track]);
    await addSkus(single);
    const u = await newUser();
    await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,480,'JPY',now())", [u, skuOf(single.slug), `tx-single-${u}`]);
    const before = await loadProduct(deps, p.id, u);
    expect(before?.ownedTrackIds).toEqual([p.track]);
    expect(before?.photobook?.owned).toBe(false);
    expect(before?.purchasable).toBe(true);
    const firstCheckout = await checkout(deps)(post("/v1/checkout", { productId: p.id, idempotencyKey: `idem-${u}` }, await auth(u)));
    expect(firstCheckout.status).toBe(200);

    await buy(u, p.slug);
    const after = await loadProduct(deps, p.id, u);
    expect(after?.photobook?.owned).toBe(true);
    expect(after?.purchasable).toBe(false);
    const again = await checkout(deps)(post("/v1/checkout", { productId: p.id, idempotencyKey: `idem2-${u}` }, await auth(u)));
    expect(again.status).toBe(409);
    expect((await again.json()).error.reason).toBe("already_owned");

    // Flag turned off after publishing: the web checkout refuses to sell it (no order is created).
    const other = await newUser();
    const orders = async () => (await db.query("select count(*)::int n from orders where user_id = $1", [other])).rows[0].n;
    const off = await checkout(base)(post("/v1/checkout", { productId: p.id, idempotencyKey: `idem-off-${other}` }, await auth(other)));
    expect(off.status).toBe(409);
    expect((await off.json()).error.reason).toBe("not_for_sale");
    expect(await orders()).toBe(0);
  });

  it("the viewer returns photo tickets the media Worker accepts; strangers and unknown ids get the same 403", async () => {
    const p = await publishedPremium();
    const u = await newUser();
    expect((await openBook(u, p.id)).status).toBe(403);
    expect((await openBook(u, randomUUID())).status).toBe(403);
    expect((await openBook(u, "not-a-uuid")).status).toBe(403);
    expect((await get(listPhotobooks(deps), "/v1/photobooks", u)).body.items).toEqual([]);
    expect((await get(listPhotobooks(deps), "/v1/photobooks")).status).toBe(401);

    await buy(u, p.slug);
    const list = await get(listPhotobooks(deps), "/v1/photobooks", u);
    expect(list.body.items).toEqual([expect.objectContaining({ productId: p.id, photoCount: 3, pageCount: 3, coverUrl: `https://previews.test/artwork/photobooks/${p.id}/${p.photos[0]}.jpg` })]);
    // Right after the purchase the buyer's watermarked copies are being made (ADR-0021): thumbnails
    // only, no viewing size; never the unmarked copy.
    const preparing = await openBook(u, p.id);
    expect(preparing.status).toBe(200);
    expect(preparing.body.status).toBe("preparing");
    expect(preparing.body.photos.every((x: { view: unknown; thumb: unknown }) => x.view === null && x.thumb !== null)).toBe(true);
    expect(await makeCopies(p.id)).toBe(1);
    const book = await openBook(u, p.id);
    expect(book.status).toBe(200);
    expect(book.body.status).toBe("ready");
    expect(book.body.photos.map((x: { id: string }) => x.id)).toEqual(p.photos);
    expect(book.body.photos.map((x: { spread: boolean }) => x.spread)).toEqual([false, false, false]);
    const first = book.body.photos[0];
    expect(first).toMatchObject({ position: 1, width: 2400, height: 1600, available: true, alt: "窓辺で笑う横顔（テスト用の説明）" });
    expect(first.view.url).toMatch(/^https:\/\/media\.test\/m\/v1\./);
    const ticket = first.view.stream.headers.authorization.replace("Bearer ", "");
    const v = await verifyMediaTicket(ticket, deps.mediaTicketSecret);
    const order = (await db.query("select id from orders where user_id = $1 and product_id = $2", [u, p.id])).rows[0].id;
    expect(v.ok && v.payload).toMatchObject({ sub: u, trk: p.photos[0], ast: p.id, pur: "photo", key: `photos/${p.id}/${p.photos[0]}/m/${order}.jpg` });
    // The buyer never gets a ticket for the unmarked copy.
    for (const x of book.body.photos) {
      const t = await verifyMediaTicket(x.view.stream.headers.authorization.replace("Bearer ", ""), deps.mediaTicketSecret);
      expect(t.ok && t.payload.key.endsWith("/view.jpg")).toBe(false);
    }
    const thumb = await verifyMediaTicket(first.thumb.stream.headers.authorization.replace("Bearer ", ""), deps.mediaTicketSecret);
    expect(thumb.ok && thumb.payload.key).toBe(`photos/${p.id}/${p.photos[0]}/thumb.jpg`);
    expect(Date.parse(book.body.expiresAt) - Date.now()).toBeLessThanOrEqual(300_000);
    // Another user's token never opens this book
    const other = await newUser();
    expect((await openBook(other, p.id)).status).toBe(403);
  });

  it("refund closes the photobook; duplicate / late events never reopen it; partial refund keeps it under review", async () => {
    const p = await publishedPremium();
    const u = await newUser();
    const tx = await buy(u, p.slug);
    expect((await openBook(u, p.id)).status).toBe(200);
    await db.query("select * from apply_refund('apple','sandbox',$1,'partial','partial refund')", [tx]);
    expect((await openBook(u, p.id)).status).toBe(200); // partial: flagged for review, access unchanged (ADR-0012)
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [tx]);
    expect((await openBook(u, p.id)).status).toBe(403);
    expect((await get(listPhotobooks(deps), "/v1/photobooks", u)).body.items).toEqual([]);
    // duplicate refund, then the purchase event arriving late: still closed
    const dup = await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [tx]);
    expect(dup.rows[0].outcome).toBe("already_terminal");
    const late = await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,3300,'JPY',now())", [u, skuOf(p.slug), tx]);
    expect(late.rows[0].outcome).toBe("ignored_terminal");
    expect((await openBook(u, p.id)).status).toBe(403);
    const page = await get((req) => getProduct(deps)(req, p.id), `/v1/products/${p.id}`, u);
    expect(page.body.photobook.owned).toBe(false);

    // A purchase in the other billing environment never opens the sandbox book (T25)
    const prod = await newUser();
    await db.query("select * from apply_verified_purchase('apple','production',$1,$2,$3,3300,'JPY',now())", [prod, skuOf(p.slug), `tx-prod-${prod}`]);
    expect((await openBook(prod, p.id)).status).toBe(403);
  });

  it("an admin can stop one photo for existing buyers with a recorded basis; it leaves the samples too", async () => {
    const p = await publishedPremium();
    const u = await newUser();
    await buy(u, p.slug);
    expect((await cms("POST", `photos/${p.photos[0]}/block`, ADMIN, { basis: "短い" })).status).toBe(400);
    expect((await cms("POST", `photos/${p.photos[0]}/block`, ADMIN, { basis: "写真の権利者からの申し出（テスト、契約 TEST-ONLY 第5条）" })).status).toBe(200);
    expect(await store.head("public", `artwork/photobooks/${p.id}/${p.photos[0]}.jpg`)).toBeNull();
    const book = await openBook(u, p.id);
    expect(book.body.photos[0]).toMatchObject({ available: false, view: null, thumb: null, alt: "掲載を終了した写真" });
    expect(book.body.photos[1].available).toBe(true);
    expect((await loadProduct(deps, p.id, null))?.photobook?.samples).toEqual([]);
    expect((await cms("POST", `photos/${p.photos[0]}/unblock`, ADMIN, { note: "申し出の取り下げ（テスト）" })).status).toBe(200);
    expect((await openBook(u, p.id)).body.photos[0].available).toBe(true);
    const audit = (await db.query("select action, detail from audit_logs where entity_id = $1 and action like 'photo.%block' order by id", [p.photos[0]])).rows;
    expect(audit.map((a) => a.action)).toEqual(["photo.block", "photo.unblock"]);
  });

  it("photo rights ending stops new sales (catalog, product page, checkout) but not existing buyers", async () => {
    const p = await publishedPremium();
    const u = await newUser();
    await buy(u, p.slug);
    const rights = (await db.query("select id from photo_rights where product_id = $1", [p.id])).rows[0].id;
    await db.query("update photo_rights set starts_at = now() - interval '2 days', ends_at = now() - interval '1 day' where id = $1", [rights]);
    const page = await loadProduct(deps, p.id, null);
    expect(page?.purchasable).toBe(false);
    const castSlug = (await db.query("select slug from casts where id=$1", [CAST])).rows[0].slug;
    const cat = await get(listCatalog(deps), `/v1/catalog?cast=${castSlug}`);
    expect(cat.body.items.map((x: { id: string }) => x.id)).not.toContain(p.id);
    const buyer2 = await newUser();
    const c = await checkout(deps)(post("/v1/checkout", { productId: p.id, idempotencyKey: `idem-${buyer2}` }, await auth(buyer2)));
    expect(c.status).toBe(409);
    expect((await openBook(u, p.id)).status).toBe(200); // stopping existing buyers is a separate admin action
  });
});

describe("database posture", () => {
  it("photo tables are not reachable by client roles, and the DB refuses inconsistent rows", async () => {
    for (const t of ["photos", "photo_rights"]) {
      const r = await db.query<{ rls: boolean; force: boolean }>("select relrowsecurity as rls, relforcerowsecurity as force from pg_class where relname = $1", [t]);
      expect(r.rows[0]).toEqual({ rls: true, force: true });
      for (const role of ["anon", "authenticated"]) {
        const g = await db.query<{ ok: boolean }>("select has_table_privilege($1, $2, 'select') as ok", [role, `public.${t}`]);
        expect(g.rows[0]?.ok).toBe(false);
      }
    }
    for (const f of ["has_photobook_access(uuid,uuid,text)", "admin_block_photo(uuid,uuid,text)", "admin_upsert_photo_rights(uuid,uuid,uuid,text,text,timestamptz,timestamptz,boolean)"]) {
      for (const role of ["anon", "authenticated"]) {
        const g = await db.query<{ ok: boolean }>("select has_function_privilege($1, $2, 'execute') as ok", [role, `public.${f}`]);
        expect(g.rows[0]?.ok).toBe(false);
      }
    }
    const p = await premium();
    const ph = await processedPhoto(p.id);
    // a sample must be approved; a public key must have the fixed shape
    await expect(db.query("update photos set sample_key = $2 where id = $1", [ph, `artwork/photobooks/${p.id}/${ph}.jpg`])).rejects.toThrow();
    await expect(db.query("update photos set approved = true, sample_key = 'artwork/other.jpg' where id = $1", [ph])).rejects.toThrow();
    // ready needs every processed size
    await expect(db.query("update photos set thumb_key = null where id = $1", [ph])).rejects.toThrow();
  });
});

describe("scene photos in 写真集＋ボイス (ADR-0045)", () => {
  const scenesOf = async (product: string) => (await cms("GET", `products/${product}/photobook`, EDITOR)).body.scenes;

  it("an editor sets a track's scenes by time; the CMS shows them; bad scenes are refused; every change is audited", async () => {
    const p = await premium();
    const [a, b] = [await processedPhoto(p.id), await processedPhoto(p.id)];
    const put = (user: string, scenes: unknown, track = p.track, product = p.id) => cms("PUT", `products/${product}/tracks/${track}/scenes`, user, { scenes });
    const r = await put(EDITOR, [{ startMs: 150_000, photoId: b }, { startMs: 0, photoId: a }]);
    expect(r).toEqual({ status: 200, body: { count: 2 } });
    expect(await scenesOf(p.id)).toEqual([
      { trackId: p.track, startMs: 0, photoId: a },
      { trackId: p.track, startMs: 150_000, photoId: b },
    ]);
    // a save replaces the track's scenes
    expect((await put(EDITOR, [{ startMs: 30_000, photoId: b }])).status).toBe(200);
    expect(await scenesOf(p.id)).toEqual([{ trackId: p.track, startMs: 30_000, photoId: b }]);
    // outside the track (600 s), the same time twice, another work's photo, an unknown track
    expect((await put(EDITOR, [{ startMs: 600_000, photoId: a }])).status).toBe(400);
    expect((await put(EDITOR, [{ startMs: 1, photoId: a }, { startMs: 1, photoId: b }])).status).toBe(400);
    const other = await premium();
    const foreign = await processedPhoto(other.id);
    expect((await put(EDITOR, [{ startMs: 0, photoId: foreign }])).status).toBe(400);
    expect((await put(EDITOR, [{ startMs: 0, photoId: a }], other.track)).status).toBe(404);
    expect((await put(EDITOR, [{ startMs: -1, photoId: a }])).status).toBe(400);
    // 写真集のみ has no voice: no scenes
    const only = randomUUID();
    await db.query("insert into products(id, slug, title, cast_id, kind, price_jpy, status) values ($1,$2,'写真集のみテスト',$3,'photobook',1980,'draft')", [only, `pbo-${only.slice(0, 8)}`, CAST]);
    expect((await put(EDITOR, [], p.track, only)).status).toBe(400);
    // roles
    expect((await put(FINANCE, [])).status).toBe(403);
    expect(await scenesOf(p.id)).toEqual([{ trackId: p.track, startMs: 30_000, photoId: b }]);
    const audit = (await db.query("select detail from audit_logs where entity_id = $1 and action = 'photo.scenes' order by created_at", [p.id])).rows;
    expect(audit).toEqual([{ detail: { track_id: p.track, count: 2 } }, { detail: { track_id: p.track, count: 1 } }]);
    // the DB keeps a scene inside its own work, also for direct writes
    await expect(db.query("insert into photo_scenes(product_id, track_id, start_ms, photo_id) values ($1,$2,5,$3)", [p.id, p.track, foreign])).rejects.toThrow(/same work/);
    // clearing
    expect((await put(EDITOR, [])).body.count).toBe(0);
    expect(await scenesOf(p.id)).toEqual([]);
  });

  it("buyers get the scenes with the photobook, after release too, without photos that were stopped", async () => {
    const p = await publishedPremium();
    // changing scenes does not change what was sold: allowed on sale
    const r = await cms("PUT", `products/${p.id}/tracks/${p.track}/scenes`, EDITOR, {
      scenes: [{ startMs: 0, photoId: p.photos[0] }, { startMs: 60_000, photoId: p.photos[1] }, { startMs: 120_000, photoId: p.photos[2] }],
    });
    expect(r.status).toBe(200);
    const u = await newUser();
    expect((await openBook(u, p.id)).status).toBe(403); // not bought: nothing, scenes included
    await buy(u, p.slug);
    await makeCopies(p.id);
    const book = await openBook(u, p.id);
    expect(book.body.scenes).toEqual([
      { trackId: p.track, startMs: 0, photoId: p.photos[0] },
      { trackId: p.track, startMs: 60_000, photoId: p.photos[1] },
      { trackId: p.track, startMs: 120_000, photoId: p.photos[2] },
    ]);
    expect((await cms("POST", `photos/${p.photos[1]}/block`, ADMIN, { basis: "契約の終了により掲載を止める（テスト）" })).status).toBe(200);
    const after = await openBook(u, p.id);
    expect(after.body.scenes.map((s: { photoId: string }) => s.photoId)).toEqual([p.photos[0], p.photos[2]]);
  });

  it("scene-book names only an owned work with scenes for the track; refund and the flag close it", async () => {
    const p = await publishedPremium();
    const which = (user: string, trackId: string, d = deps) =>
      get(getSceneBook(d), `/v1/photobooks/scene-book?trackId=${encodeURIComponent(trackId)}`, user);
    const u = await newUser();
    const tx = await buy(u, p.slug);
    expect((await which(u, p.track)).body).toEqual({ productId: null }); // no scenes yet
    expect((await cms("PUT", `products/${p.id}/tracks/${p.track}/scenes`, EDITOR, { scenes: [{ startMs: 0, photoId: p.photos[0] }] })).status).toBe(200);
    expect((await which(u, p.track)).body).toEqual({ productId: p.id });
    // a stranger learns nothing (same answer as a track without scenes)
    expect((await which(await newUser(), p.track)).body).toEqual({ productId: null });
    expect((await which(u, randomUUID())).body).toEqual({ productId: null });
    expect((await which(u, "not-a-uuid")).status).toBe(400);
    expect((await which(u, p.track, off)).status).toBe(404);
    expect((await get(getSceneBook(deps), `/v1/photobooks/scene-book?trackId=${p.track}`)).status).toBe(401);
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [tx]);
    expect((await which(u, p.track)).body).toEqual({ productId: null });
  });

  it("photo_scenes is not reachable by client roles", async () => {
    const r = await db.query<{ rls: boolean; force: boolean }>("select relrowsecurity as rls, relforcerowsecurity as force from pg_class where relname = 'photo_scenes'");
    expect(r.rows[0]).toEqual({ rls: true, force: true });
    for (const role of ["anon", "authenticated"]) {
      expect((await db.query<{ ok: boolean }>("select has_table_privilege($1, 'public.photo_scenes', 'select') as ok", [role])).rows[0]?.ok).toBe(false);
      expect((await db.query<{ ok: boolean }>("select has_function_privilege($1, 'public.admin_set_track_scenes(uuid,uuid,uuid,jsonb)', 'execute') as ok", [role])).rows[0]?.ok).toBe(false);
    }
  });
});
