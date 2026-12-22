import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyMediaTicket } from "@mimii/domain";
import { afterAll, describe, expect, it } from "vitest";
import { adminApi, createFileStore, downloadProductFile, getProduct, getProductFiles, listFileProducts } from "../src/index";
import { db, makeDeps, newUser, spendRateLimit, tokenFor } from "./helpers";

// Phase2 P2-9: file downloads on the Web (ADR-0023). Synthetic data only; no real people, photos or voices.

const CAST = randomUUID();
await db.query("insert into casts(id, slug, name, image_approved, published) values ($1, $2, 'DLテスト用キャスト', true, true)", [CAST, `fd-cast-${CAST.slice(0, 8)}`]);
await db.query(
  `insert into cast_contracts(cast_id, adult_verified, starts_at, continuing_access, terms_ref, royalty_bps)
   values ($1, true, '2026-01-01T00:00:00+09', true, 'TEST-ONLY-NOT-A-CONTRACT', 2000)`,
  [CAST],
);

const root = mkdtempSync(join(tmpdir(), "fd-"));
const store = createFileStore({ root, baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
const { deps: base } = makeDeps();
const deps = { ...base, fileDownloadEnabled: true, photobookEnabled: true };
const off = { ...base, fileDownloadEnabled: false, photobookEnabled: true };

const api = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store, photobookEnabled: true, fileDownloadEnabled: true });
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
const REVIEWER = await staff("editor");
const SUPPORT = await staff("support");

const products: string[] = [];
// Other files claim "the next queued job" from the shared test DB: leave none of ours behind.
afterAll(async () => {
  await db.query(
    `update media_jobs set state = 'failed', last_error = 'test cleanup', locked_at = null
      where state in ('queued','processing') and order_id in (select id from orders where product_id = any($1::uuid[]))`,
    [products],
  );
});

async function track(title: string): Promise<string> {
  const id = randomUUID();
  await db.query("insert into tracks(id, cast_id, title, duration_ms, artwork_approved, status) values ($1,$2,$3,600000,true,'published')", [id, CAST, title]);
  await db.query(
    `insert into assets(track_id, kind, bucket, object_key, version, duration_ms, bytes, codec, channels, sample_rate, state, qc_passed)
     values ($1::uuid,'delivery','private','delivery/'||$1::text||'/v1/audio.m4a',1,600000,19200000,'aac',2,48000,'ready',true)`,
    [id],
  );
  return id;
}

/** A published product with voice tracks (and photos for premium), bought through an Apple SKU. */
async function product(kind: "story" | "premium" | "photobook", nTracks = 2): Promise<{ id: string; sku: string; tracks: string[]; photos: string[] }> {
  const id = randomUUID();
  products.push(id);
  const slug = `fd-${id.slice(0, 8)}`;
  await db.query("insert into products(id, slug, title, cast_id, kind, price_jpy, status) values ($1,$2,'夜の/ささやき',$3,$4,1200,'draft')", [id, slug, CAST, kind]);
  const tracks: string[] = [];
  if (kind !== "photobook") {
    for (let i = 1; i <= nTracks; i++) {
      const t = await track(`第${i}話: おやすみ`);
      await db.query("insert into product_tracks(product_id, track_id, position) values ($1,$2,$3)", [id, t, i]);
      tracks.push(t);
    }
  }
  const photos: string[] = [];
  if (kind !== "story") {
    for (let i = 1; i <= 3; i++) {
      const ph = randomUUID();
      const prefix = `photos/${id}/${ph}`;
      await db.query(
        `insert into photos(id, product_id, position, alt_text, master_key, master_bytes, master_sha256, state, width, height,
                            view_key, thumb_key, sample_staging_key, view_bytes)
         values ($1,$2,$3,'テスト用の写真',$4,1000,$5,'ready',1600,2400,$6,$7,$8,500)`,
        [ph, id, i, `photo-masters/${id}/${ph}.jpg`, "b".repeat(64), `${prefix}/view.jpg`, `${prefix}/thumb.jpg`, `${prefix}/sample.jpg`],
      );
      expect((await cms("POST", `photos/${ph}/review`, EDITOR, { approved: true })).status).toBe(200);
      photos.push(ph);
    }
  }
  const sku = `jp.example.fd.${slug.replace(/-/g, "_")}`;
  await db.query("insert into skus(product_id, provider, external_id, environment, active) values ($1,'apple',$2,'any',true)", [id, sku]);
  await db.query("update products set status = 'published', published_at = now() where id = $1", [id]);
  return { id, sku, tracks, photos };
}

/** Stand-in for the media worker's photo_mark job (jobs/transcode tests make real marked files). */
async function makeCopies(productId: string): Promise<void> {
  const jobs = await db.query<{ id: string; order_id: string; code: string }>(
    `select j.id, j.order_id, m.code from media_jobs j join photobook_marks m on m.order_id = j.order_id
      where j.kind = 'photo_mark' and j.state = 'queued' and m.product_id = $1`,
    [productId],
  );
  for (const j of jobs.rows) {
    const att = (await db.query<{ attempts: number }>(
      "update media_jobs set state = 'processing', attempts = attempts + 1, locked_at = now() where id = $1 returning attempts", [j.id],
    )).rows[0]!.attempts;
    const photos = await db.query<{ id: string }>("select id from photos where product_id = $1 and state = 'ready' and approved", [productId]);
    const copies = photos.rows.map((p) => ({ photoId: p.id, viewKey: `photos/${productId}/${p.id}/m/${j.order_id}.jpg` }));
    await db.query("select finish_media_job($1,$2,true,null,$3)", [j.id, att, JSON.stringify({ code: j.code, copies })]);
  }
}

async function buy(user: string, sku: string, env = "sandbox", tx = `tx-fd-${randomUUID()}`) {
  const r = await db.query("select * from apply_verified_purchase('apple',$4,$1,$2,$3,1200,'JPY',now())", [user, sku, tx, env]);
  expect(r.rows[0].outcome).toBe("granted");
  return tx;
}

/** CMS: an editor asks, another editor approves. */
async function allow(productId: string, audio: boolean, photos: boolean) {
  const r = await cms("PUT", `products/${productId}/file-download`, EDITOR, { audio, photos, rightsRef: "TEST-CONTRACT-DL-1" });
  expect(r.status).toBe(200);
  if (r.body.result === "pending") expect((await cms("POST", `products/${productId}/file-download/review`, REVIEWER, { approved: true })).status).toBe(200);
}

const auth = async (u: string) => ({ authorization: `Bearer ${await tokenFor(u)}` });
async function listFiles(user: string | null, productId: string, d = deps) {
  const res = await getProductFiles(d)(new Request(`https://api.test/v1/products/${productId}/files`, { headers: user ? await auth(user) : {} }), productId);
  return { status: res.status, body: await res.json() };
}
async function download(user: string, productId: string, body: unknown, d = deps) {
  const res = await downloadProductFile(d)(
    new Request(`https://api.test/v1/products/${productId}/files/download`, {
      method: "POST", headers: { ...(await auth(user)), "content-type": "application/json" }, body: JSON.stringify(body),
    }),
    productId,
  );
  return { status: res.status, body: await res.json() };
}
async function ticketOf(url: string) {
  const v = await verifyMediaTicket(url.split("/m/")[1]!, deps.mediaTicketSecret);
  if (!v.ok) throw new Error(v.error);
  return v.payload;
}
const logs = async (productId: string) =>
  (await db.query("select user_id, order_id, kind, item_id, environment from file_downloads where product_id = $1 order by id", [productId])).rows;

describe("CMS setting (two people to allow, one to stop)", () => {
  it("widening waits for a second editor with a contract reference; narrowing applies at once; all audited", async () => {
    const p = await product("premium");
    const first = await cms("GET", `products/${p.id}/file-download`, EDITOR);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ enabled: true, applicable: { audio: true, photos: true }, audio: false, photos: false, pending: null, downloads30d: 0 });

    // A contract reference is required to allow anything.
    expect((await cms("PUT", `products/${p.id}/file-download`, EDITOR, { audio: true, photos: true })).status).toBe(400);
    const req = await cms("PUT", `products/${p.id}/file-download`, EDITOR, { audio: true, photos: true, rightsRef: "TEST-CONTRACT-DL-1" });
    expect(req.body.result).toBe("pending");
    const pending = await cms("GET", `products/${p.id}/file-download`, EDITOR);
    expect(pending.body).toMatchObject({ audio: false, photos: false, pending: { audio: true, photos: true, rightsRef: "TEST-CONTRACT-DL-1", requestedByMe: true } });
    expect((await cms("GET", `products/${p.id}/file-download`, REVIEWER)).body.pending.requestedByMe).toBe(false);
    // Not by the requester, not by support, a rejection needs a reason.
    expect((await cms("POST", `products/${p.id}/file-download/review`, EDITOR, { approved: true })).status).toBe(403);
    expect((await cms("POST", `products/${p.id}/file-download/review`, SUPPORT, { approved: true })).status).toBe(403);
    expect((await cms("PUT", `products/${p.id}/file-download`, SUPPORT, { audio: false, photos: false })).status).toBe(403);
    expect((await cms("POST", `products/${p.id}/file-download/review`, REVIEWER, { approved: false })).status).toBe(400);
    expect((await cms("POST", `products/${p.id}/file-download/review`, REVIEWER, { approved: true })).status).toBe(200);
    expect((await cms("GET", `products/${p.id}/file-download`, EDITOR)).body).toMatchObject({ audio: true, photos: true, rightsRef: "TEST-CONTRACT-DL-1", pending: null });
    expect((await cms("POST", `products/${p.id}/file-download/review`, REVIEWER, { approved: true })).status).toBe(409);

    // Turning photos off needs nobody else.
    expect((await cms("PUT", `products/${p.id}/file-download`, EDITOR, { audio: true, photos: false })).body.result).toBe("applied");
    expect((await cms("GET", `products/${p.id}/file-download`, EDITOR)).body).toMatchObject({ audio: true, photos: false });
    // A rejected request leaves the setting as it was and keeps the reason.
    expect((await cms("PUT", `products/${p.id}/file-download`, EDITOR, { audio: true, photos: true, rightsRef: "TEST-CONTRACT-DL-2" })).body.result).toBe("pending");
    expect((await cms("POST", `products/${p.id}/file-download/review`, REVIEWER, { approved: false, note: "契約書に写真の配布がない" })).status).toBe(200);
    expect((await cms("GET", `products/${p.id}/file-download`, EDITOR)).body).toMatchObject({ audio: true, photos: false, pending: null, reviewNote: "契約書に写真の配布がない" });

    const audit = (await db.query("select action, actor from audit_logs where entity_id = $1 and action like 'file_download.%' order by created_at", [p.id])).rows;
    expect(audit.map((a) => a.action)).toEqual(["file_download.request", "file_download.review", "file_download.narrow", "file_download.request", "file_download.review"]);
    // Refused attempts are audited as denied by the staff gate.
    expect((await db.query("select count(*)::int as n from audit_logs where actor = $1 and outcome = 'denied' and action like 'file_download.%'", [SUPPORT])).rows[0].n).toBeGreaterThanOrEqual(2);
  });

  it("what a product kind can offer", async () => {
    const story = await product("story", 1);
    const book = await product("photobook");
    expect((await cms("PUT", `products/${story.id}/file-download`, EDITOR, { audio: false, photos: true, rightsRef: "X" })).status).toBe(400);
    expect((await cms("PUT", `products/${book.id}/file-download`, EDITOR, { audio: true, photos: false, rightsRef: "X" })).status).toBe(400);
    expect((await cms("GET", `products/${book.id}/file-download`, EDITOR)).body.applicable).toEqual({ audio: false, photos: true });
    expect((await cms("GET", `products/${randomUUID()}/file-download`, EDITOR)).status).toBe(404);
  });
});

describe("buyers", () => {
  it("product page shows what is offered only while the flag is on", async () => {
    const p = await product("story");
    await allow(p.id, true, false);
    const page = async (d = deps) => (await getProduct(d)(new Request(`https://api.test/v1/products/${p.id}`), p.id)).json();
    expect((await page()).fileDownload).toEqual({ audio: true, photos: false });
    expect((await page(off)).fileDownload).toEqual({ audio: false, photos: false });
  });

  it("voice tracks: the delivery AAC as an attachment, only for owned tracks; logged", async () => {
    const p = await product("story");
    const u = await newUser();
    await buy(u, p.sku);
    // Flag off: 404 feature_disabled. Not allowed yet: listed as not allowed, download refused.
    const offRes = await listFiles(u, p.id, off);
    expect(offRes.status).toBe(404);
    expect(offRes.body.error.reason).toBe("feature_disabled");
    expect((await listFiles(u, p.id)).body.audio).toEqual({ allowed: false, items: [] });
    expect((await download(u, p.id, { kind: "audio", trackId: p.tracks[0] })).status).toBe(403);

    await allow(p.id, true, false);
    const list = await listFiles(u, p.id);
    expect(list.status).toBe(200);
    expect(list.body.audio.items).toEqual([
      { trackId: p.tracks[0], position: 1, title: "第1話: おやすみ", durationMs: 600000, bytes: 19200000, fileName: "夜の_ささやき 01 第1話_ おやすみ.m4a", available: true },
      { trackId: p.tracks[1], position: 2, title: "第2話: おやすみ", durationMs: 600000, bytes: 19200000, fileName: "夜の_ささやき 02 第2話_ おやすみ.m4a", available: true },
    ]);
    expect(list.body.photos).toMatchObject({ allowed: false, items: [] });
    // The list carries no tickets or storage URLs.
    expect(JSON.stringify(list.body)).not.toMatch(/delivery\/|\/m\/|https?:/);

    const d = await download(u, p.id, { kind: "audio", trackId: p.tracks[1] });
    expect(d.status).toBe(200);
    expect(d.body.files).toHaveLength(1);
    expect(d.body.files[0].name).toBe("夜の_ささやき 02 第2話_ おやすみ.m4a");
    const t = await ticketOf(d.body.files[0].url);
    expect(t).toMatchObject({ pur: "file", sub: u, trk: p.tracks[1], key: `delivery/${p.tracks[1]}/v1/audio.m4a`, fn: "夜の_ささやき 02 第2話_ おやすみ.m4a" });
    expect(t.exp - t.iat).toBe(900);
    const order = (await db.query("select id from orders where user_id = $1 and product_id = $2", [u, p.id])).rows[0].id;
    expect(await logs(p.id)).toEqual([{ user_id: u, order_id: order, kind: "audio", item_id: p.tracks[1], environment: "sandbox" }]);

    // A track of another product, or photos of a voice product: refused.
    const other = await product("story", 1);
    expect((await download(u, p.id, { kind: "audio", trackId: other.tracks[0] })).status).toBe(403);
    expect((await download(u, p.id, { kind: "photos" })).status).toBe(403);
    // A track stopped for buyers (playback_blocked) is listed as unavailable and not handed out.
    await db.query("update tracks set playback_blocked = true, playback_blocked_reason = 'テスト' where id = $1", [p.tracks[0]]);
    expect((await listFiles(u, p.id)).body.audio.items[0].available).toBe(false);
    expect((await download(u, p.id, { kind: "audio", trackId: p.tracks[0] })).status).toBe(403);
    await db.query("update tracks set playback_blocked = false, playback_blocked_reason = null where id = $1", [p.tracks[0]]);

    // Narrowed by staff: no more downloads, even for the buyer.
    expect((await cms("PUT", `products/${p.id}/file-download`, EDITOR, { audio: false, photos: false })).body.result).toBe("applied");
    expect((await download(u, p.id, { kind: "audio", trackId: p.tracks[0] })).status).toBe(403);
  });

  it("photos: only the buyer's own marked copies, after they are made; the unmarked size never", async () => {
    const p = await product("premium", 1);
    await allow(p.id, true, true);
    const u = await newUser();
    await buy(u, p.sku);
    const before = await listFiles(u, p.id);
    expect(before.body.photos).toMatchObject({ allowed: true, status: "preparing", zipName: "夜の_ささやき 写真.zip" });
    const notReady = await download(u, p.id, { kind: "photos" });
    expect(notReady.status).toBe(409);
    expect(notReady.body.error.reason).toBe("not_ready");

    await makeCopies(p.id);
    const list = await listFiles(u, p.id);
    expect(list.body.photos.status).toBe("ready");
    expect(list.body.photos.items.map((i: { fileName: string }) => i.fileName)).toEqual(["夜の_ささやき 001.jpg", "夜の_ささやき 002.jpg", "夜の_ささやき 003.jpg"]);
    const order = (await db.query("select id from orders where user_id = $1 and product_id = $2", [u, p.id])).rows[0].id;

    const all = await download(u, p.id, { kind: "photos" });
    expect(all.status).toBe(200);
    const keys = await Promise.all(all.body.files.map(async (f: { url: string }) => (await ticketOf(f.url)).key));
    expect(keys).toEqual(p.photos.map((ph) => `photos/${p.id}/${ph}/m/${order}.jpg`));
    expect(keys.join()).not.toContain("view.jpg");

    // A blocked photo is skipped in the ZIP and refused alone.
    await db.query("update photos set blocked = true, blocked_reason = 'テスト' where id = $1", [p.photos[1]]);
    expect((await download(u, p.id, { kind: "photos" })).body.files).toHaveLength(2);
    expect((await download(u, p.id, { kind: "photo", photoId: p.photos[1] })).status).toBe(403);
    const one = await download(u, p.id, { kind: "photo", photoId: p.photos[2] });
    expect(one.body.files[0].name).toBe("夜の_ささやき 003.jpg");
    expect((await download(u, p.id, { kind: "photo", photoId: randomUUID() })).status).toBe(403);
    expect((await logs(p.id)).map((l) => [l.kind, l.item_id])).toEqual([["photos", null], ["photos", null], ["photo", p.photos[2]]]);
    // The CMS counts them.
    expect((await cms("GET", `products/${p.id}/file-download`, EDITOR)).body.downloads30d).toBe(3);

    // While the photobook flag is off the product does not exist for buyers.
    expect((await listFiles(u, p.id, { ...deps, photobookEnabled: false })).status).toBe(403);
  });

  it("strangers and unknown ids get the same 403; other environments never; refunds stop and late events never reopen", async () => {
    const p = await product("story", 1);
    await allow(p.id, true, false);
    const stranger = await newUser();
    const a = await listFiles(stranger, p.id);
    const b = await listFiles(stranger, randomUUID());
    const c = await listFiles(stranger, "not-a-uuid");
    expect([a.status, b.status, c.status]).toEqual([403, 403, 403]);
    expect(a.body.error.message).toBe(b.body.error.message);
    expect((await download(stranger, p.id, { kind: "audio", trackId: p.tracks[0] })).status).toBe(403);
    expect((await listFiles(null, p.id)).status).toBe(401);

    const prod = await newUser();
    await buy(prod, p.sku, "production");
    expect((await listFiles(prod, p.id)).status).toBe(403);

    const u = await newUser();
    const tx = await buy(u, p.sku);
    expect((await download(u, p.id, { kind: "audio", trackId: p.tracks[0] })).status).toBe(200);
    await db.query("select * from apply_refund('apple','sandbox',$1,'partial','partial refund')", [tx]);
    expect((await download(u, p.id, { kind: "audio", trackId: p.tracks[0] })).status).toBe(200);
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [tx]);
    expect((await listFiles(u, p.id)).status).toBe(403);
    expect((await download(u, p.id, { kind: "audio", trackId: p.tracks[0] })).status).toBe(403);
    expect((await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,1200,'JPY',now())", [u, p.sku, tx])).rows[0].outcome).toBe("ignored_terminal");
    expect((await download(u, p.id, { kind: "audio", trackId: p.tracks[0] })).status).toBe(403);

    const r = await newUser();
    const rtx = await buy(r, p.sku);
    await db.query("select * from apply_refund('apple','sandbox',$1,'revoke','chargeback')", [rtx]);
    expect((await listFiles(r, p.id)).status).toBe(403);
  });

  it("library list: only the caller's products that offer downloads", async () => {
    const offered = await product("story", 1);
    await allow(offered.id, true, false);
    const book = await product("photobook");
    await allow(book.id, false, true);
    const plain = await product("story", 1);
    const notMine = await product("story", 1);
    await allow(notMine.id, true, false);
    const u = await newUser();
    for (const p of [offered, book, plain]) await buy(u, p.sku);
    const list = async (d = deps) => {
      const res = await listFileProducts(d)(new Request("https://api.test/v1/files", { headers: await auth(u) }));
      return { status: res.status, body: await res.json() };
    };
    const r = await list();
    expect(r.status).toBe(200);
    expect(r.body.items.map((i: { productId: string }) => i.productId).sort()).toEqual([offered.id, book.id].sort());
    expect(r.body.items.find((i: { productId: string }) => i.productId === book.id)).toMatchObject({ audio: false, photos: true });
    expect((await list({ ...deps, photobookEnabled: false })).body.items.map((i: { productId: string }) => i.productId)).toEqual([offered.id]);
    expect((await list(off)).status).toBe(404);
  });

  it("rate limit, and account deletion keeps the order link but not the user", async () => {
    const p = await product("story", 1);
    await allow(p.id, true, false);
    const u = await newUser();
    await buy(u, p.sku);
    for (let i = 0; i < 30; i++) expect((await download(u, p.id, { kind: "audio", trackId: p.tracks[0] })).status).toBe(200);
    // 30 calls can straddle a minute boundary (fixed window): pin the 31st to a spent window.
    await spendRateLimit("fileDownload", u);
    expect((await download(u, p.id, { kind: "audio", trackId: p.tracks[0] })).status).toBe(429);
    expect((await logs(p.id))).toHaveLength(30);
    await db.query("select begin_account_deletion($1)", [u]);
    const after = await logs(p.id);
    expect(after.every((l) => l.user_id === null && l.order_id !== null)).toBe(true);
  });
});

describe("database posture", () => {
  it("download tables and functions are not reachable by client roles; the DB refuses inconsistent rows", async () => {
    for (const t of ["product_file_downloads", "file_downloads"]) {
      const r = await db.query<{ rls: boolean; force: boolean }>("select relrowsecurity as rls, relforcerowsecurity as force from pg_class where relname = $1", [t]);
      expect(r.rows[0]).toEqual({ rls: true, force: true });
      for (const role of ["anon", "authenticated"]) {
        for (const priv of ["select", "insert", "update", "delete"]) {
          expect((await db.query<{ ok: boolean }>("select has_table_privilege($1, $2, $3) as ok", [role, `public.${t}`, priv])).rows[0]?.ok).toBe(false);
        }
      }
    }
    const fns = (await db.query<{ sig: string }>(
      `select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and (p.proname like '%file_download%' or p.proname = 'begin_account_deletion')`,
    )).rows.map((x) => x.sig);
    expect(fns.length).toBe(4);
    for (const f of fns) {
      for (const role of ["anon", "authenticated"]) {
        expect((await db.query<{ ok: boolean }>("select has_function_privilege($1, $2, 'execute') as ok", [role, f])).rows[0]?.ok, `${role} ${f}`).toBe(false);
      }
    }
    const p = await product("story", 1);
    // On without an approval or a contract reference is refused by the table itself.
    await expect(db.query("insert into product_file_downloads(product_id, audio) values ($1, true)", [p.id])).rejects.toThrow();
    await expect(db.query("insert into product_file_downloads(product_id, pending_audio, pending_photos, pending_by) values ($1, true, false, $2)", [p.id, EDITOR])).rejects.toThrow();
    await expect(db.query("insert into file_downloads(product_id, kind, environment) values ($1, 'audio', 'sandbox')", [p.id])).rejects.toThrow();
  });
});
