import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { evaluateBonusLicense, evaluateOfflineLicense, evaluatePhotobookLicense, publicKeyFromSecret, verifyMediaTicket } from "@mimii/domain";
import { afterAll, describe, expect, it } from "vitest";
import { adminApi, type AdminDeps, bonusLicense, createFileStore, getBonuses, getProduct } from "../src/index";
import { db, makeDeps, newUser, tokenFor } from "./helpers";

// Phase2 P2-8: purchase bonuses (ADR-0022). Synthetic data only; no real people, photos or voices.

const CAST = randomUUID();
await db.query("insert into casts(id, slug, name, image_approved, published) values ($1, $2, '特典テスト用キャスト', true, true)", [CAST, `bn-cast-${CAST.slice(0, 8)}`]);
await db.query(
  `insert into cast_contracts(cast_id, adult_verified, starts_at, continuing_access, terms_ref, royalty_bps)
   values ($1, true, '2026-01-01T00:00:00+09', true, 'TEST-ONLY-NOT-A-CONTRACT', 2000)`,
  [CAST],
);

const root = mkdtempSync(join(tmpdir(), "bn-"));
const store = createFileStore({ root, baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
const { deps: base } = makeDeps();
const deps = { ...base, bonusEnabled: true, photobookEnabled: true };
const off = { ...base, bonusEnabled: false, photobookEnabled: true };

function cmsApi(over: Partial<AdminDeps> = {}) {
  const api = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store, bonusEnabled: true, ...over });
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
const REVIEWER = await staff("editor");
const ADMIN = await staff("admin");
const SUPPORT = await staff("support");

const products: string[] = [];
// Other files claim "the next queued job" from the shared test DB: leave none of ours behind.
afterAll(async () => {
  await db.query(
    `update media_jobs set state = 'failed', last_error = 'test cleanup', locked_at = null
      where state in ('queued','processing')
        and (bonus_id in (select id from bonus_items where product_id = any($1::uuid[]))
             or order_id in (select id from orders where product_id = any($1::uuid[])))`,
    [products],
  );
});

/** A published voice product (one track, SKUs) that can be bought. */
async function voiceProduct(): Promise<{ id: string; slug: string; sku: string }> {
  const id = randomUUID();
  products.push(id);
  const slug = `bn-${id.slice(0, 8)}`;
  const track = randomUUID();
  await db.query("insert into tracks(id, cast_id, title, duration_ms, artwork_approved, status) values ($1,$2,'特典つきボイス',600000,true,'published')", [track, CAST]);
  await db.query(
    `insert into assets(track_id, kind, bucket, object_key, version, duration_ms, bytes, codec, channels, sample_rate, state, qc_passed)
     values ($1::uuid,'delivery','private','delivery/'||$1::text||'/v1/a.m4a',1,600000,19200000,'aac',2,48000,'ready',true)`,
    [track],
  );
  await db.query("insert into products(id, slug, title, cast_id, kind, price_jpy, status) values ($1,$2,'特典テスト',$3,'story',1200,'draft')", [id, slug, CAST]);
  await db.query("insert into product_tracks(product_id, track_id, position) values ($1,$2,1)", [id, track]);
  const sku = `jp.example.bonus.${slug.replace(/-/g, "_")}`;
  await db.query("insert into skus(product_id, provider, external_id, environment, active) values ($1,'apple',$2,'any',true)", [id, sku]);
  await db.query("update products set status = 'published', published_at = now() where id = $1", [id]);
  return { id, slug, sku };
}

/** A processed bonus, as the media worker leaves it (files exist in the private store). */
async function processedBonus(product: string, kind: "wallpaper" | "audio" | "video", uploadedBy = EDITOR): Promise<string> {
  const id = randomUUID();
  const pos = (await db.query<{ n: number }>("select coalesce(max(position),0)+1 as n from bonus_items where product_id = $1", [product])).rows[0]!.n;
  const prefix = `bonuses/${product}/${id}`;
  const media = `${prefix}/${kind === "wallpaper" ? "wallpaper.jpg" : kind === "audio" ? "audio.m4a" : "video.mp4"}`;
  const thumb = kind === "audio" ? null : `${prefix}/thumb.jpg`;
  await db.query(
    `insert into bonus_items(id, product_id, kind, position, master_key, master_bytes, master_sha256, state, media_key, thumb_key, media_bytes,
                             width, height, duration_ms, uploaded_by)
     values ($1,$2,$3,$4,$5,1000,$6,'ready',$7,$8,500,$9,$10,$11,$12)`,
    [id, product, kind, pos, `bonus-masters/${product}/${id}.${kind === "wallpaper" ? "png" : kind === "audio" ? "wav" : "mp4"}`, "a".repeat(64), media, thumb,
      kind === "audio" ? null : 1080, kind === "audio" ? null : 1920, kind === "wallpaper" ? null : 60000, uploadedBy],
  );
  for (const k of [media, thumb]) {
    if (!k) continue;
    const file = join(root, "f.bin");
    writeFileSync(file, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2]));
    await store.upload("private", k, file, "application/octet-stream");
  }
  return id;
}

/** Text + review by a second editor, through the CMS API. */
async function approve(bonus: string, title = "特典のタイトル") {
  expect((await cms("PUT", `bonuses/${bonus}/text`, EDITOR, { title, description: "テスト用の説明文", rightsRef: "TEST-CONTRACT-1" })).status).toBe(200);
  expect((await cms("POST", `bonuses/${bonus}/review`, REVIEWER, { approved: true })).status).toBe(200);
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
    const walls = await db.query<{ id: string }>(
      `select b.id from bonus_items b where b.product_id = $1 and b.kind = 'wallpaper' and b.state = 'ready' and b.approved and not b.blocked
          and not exists (select 1 from photobook_mark_copies c where c.order_id = $2 and c.bonus_id = b.id)`,
      [product, j.order_id],
    );
    const copies = walls.rows.map((b) => ({ bonusId: b.id, viewKey: `bonuses/${product}/${b.id}/m/${j.order_id}.jpg` }));
    await db.query("select finish_media_job($1,$2,true,null,$3)", [j.id, att, JSON.stringify({ code: j.code, copies })]);
  }
  return jobs.rows.length;
}

async function buy(user: string, sku: string, env = "sandbox", tx = `tx-bn-${randomUUID()}`) {
  const r = await db.query("select * from apply_verified_purchase('apple',$4,$1,$2,$3,1200,'JPY',now())", [user, sku, tx, env]);
  expect(r.rows[0].outcome).toBe("granted");
  return tx;
}
const auth = async (u: string) => ({ authorization: `Bearer ${await tokenFor(u)}` });
const get = async (h: (req: Request) => Promise<Response>, path: string, user?: string) => {
  const res = await h(new Request(`https://api.test${path}`, { headers: user ? await auth(user) : {} }));
  return { status: res.status, body: await res.json() };
};
const openBonuses = (user: string, product: string, d = deps) => get((req) => getBonuses(d)(req, product), `/v1/products/${product}/bonuses`, user);
const page = (product: string, user?: string, d = deps) => get((req) => getProduct(d)(req, product), `/v1/products/${product}`, user);

describe("CMS bonus editing (editor; blocking: admin)", () => {
  it("upload → complete checks the stored file; the server never trusts the client's format", async () => {
    const p = await voiceProduct();
    const sha = "b".repeat(64);
    // Unknown format for the kind, and too large, are refused before any upload URL is made.
    expect((await cms("POST", "bonuses/upload", EDITOR, { productId: p.id, kind: "wallpaper", bytes: 100, sha256: sha, contentType: "video/mp4" })).status).toBe(400);
    expect((await cms("POST", "bonuses/upload", EDITOR, { productId: p.id, kind: "wallpaper", bytes: 100 * 1024 * 1024, sha256: sha, contentType: "image/png" })).status).toBe(400);
    const begin = await cms("POST", "bonuses/upload", EDITOR, { productId: p.id, kind: "video", bytes: 12, sha256: sha, contentType: "video/mp4" });
    expect(begin.status).toBe(201);
    const id: string = begin.body.bonusId;
    const key = `bonus-masters/${p.id}/${id}.mp4`;
    expect(begin.body.upload.url).toContain(encodeURIComponent(key).replace(/%2F/g, "/").split("/")[0]);
    // Not stored yet → 409; stored but not an MP4 → 400; a real ftyp box → queued.
    expect((await cms("POST", `bonuses/${id}/complete`, EDITOR)).status).toBe(409);
    const f = join(root, "fake.mp4");
    writeFileSync(f, Buffer.from("not a video!"));
    await store.upload("private", key, f, "video/mp4");
    expect((await cms("POST", `bonuses/${id}/complete`, EDITOR)).status).toBe(400);
    writeFileSync(f, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(0)]));
    await store.upload("private", key, f, "video/mp4");
    const done = await cms("POST", `bonuses/${id}/complete`, EDITOR);
    expect(done.status).toBe(202);
    expect((await db.query("select state from bonus_items where id = $1", [id])).rows[0].state).toBe("queued");
    expect((await db.query("select count(*)::int as n from media_jobs where bonus_id = $1 and kind = 'bonus_process'", [id])).rows[0].n).toBe(1);
    const list = await cms("GET", `products/${p.id}/bonuses`, EDITOR);
    expect(list.status).toBe(200);
    expect(list.body).toMatchObject({ productId: p.id, enabled: true, items: [{ id, kind: "video", state: "queued", uploadedByMe: true, released: false }] });
    expect((await db.query("select count(*)::int as n from audit_logs where entity_id = $1 and action = 'bonus.upload_complete'", [id])).rows[0].n).toBe(1);
  });

  it("review needs a second staff member, the text and a contract reference; rejection needs a reason", async () => {
    const p = await voiceProduct();
    const b = await processedBonus(p.id, "wallpaper");
    // No text yet.
    expect((await cms("POST", `bonuses/${b}/review`, REVIEWER, { approved: true })).status).toBe(400);
    expect((await cms("PUT", `bonuses/${b}/text`, EDITOR, { title: "壁紙", description: "説明", rightsRef: "" })).status).toBe(400);
    expect((await cms("PUT", `bonuses/${b}/text`, EDITOR, { title: "壁紙", description: "青い空の壁紙", rightsRef: "TEST-CONTRACT-1" })).status).toBe(200);
    // The uploader cannot review their own bonus, in the API or directly in the DB.
    expect((await cms("POST", `bonuses/${b}/review`, EDITOR, { approved: true })).status).toBe(403);
    await expect(db.query("update bonus_items set approved = true, reviewed_by = uploaded_by where id = $1", [b])).rejects.toThrow();
    expect((await cms("POST", `bonuses/${b}/review`, REVIEWER, { approved: false })).status).toBe(400);
    expect((await cms("POST", `bonuses/${b}/review`, REVIEWER, { approved: true })).status).toBe(200);
    // Editing the text before any sale resets the approval (the reviewer approved other words).
    expect((await cms("PUT", `bonuses/${b}/text`, EDITOR, { title: "壁紙（改）", description: "青い空の壁紙", rightsRef: "TEST-CONTRACT-1" })).status).toBe(200);
    expect((await db.query("select approved from bonus_items where id = $1", [b])).rows[0].approved).toBe(false);
    // Support staff cannot edit; editors cannot block; denials are audited.
    expect((await cms("PUT", `bonuses/${b}/text`, SUPPORT, { title: "x", description: "y", rightsRef: "z" })).status).toBe(403);
    expect((await cms("POST", `bonuses/${b}/block`, EDITOR, { basis: "権利者からの申し出（テスト）" })).status).toBe(403);
    expect((await db.query("select count(*)::int as n from audit_logs where actor = $1 and action = 'bonus.block' and outcome = 'denied'", [EDITOR])).rows[0].n).toBe(1);
    expect((await db.query("select count(*)::int as n from audit_logs where actor = $1 and action = 'bonus.text' and outcome = 'denied'", [SUPPORT])).rows[0].n).toBe(1);
  });

  it("reorder and delete before any sale; after a sale a bonus is fixed (no delete, withdrawal or text change), only blocked", async () => {
    const p = await voiceProduct();
    const a = await processedBonus(p.id, "wallpaper");
    const v = await processedBonus(p.id, "video");
    const x = await processedBonus(p.id, "audio");
    expect((await cms("PUT", `products/${p.id}/bonuses/order`, EDITOR, { bonusIds: [x, v, a] })).status).toBe(200);
    expect((await db.query("select id from bonus_items where product_id = $1 order by position", [p.id])).rows.map((r) => r.id)).toEqual([x, v, a]);
    expect((await cms("PUT", `products/${p.id}/bonuses/order`, EDITOR, { bonusIds: [x, v] })).status).toBe(400);
    // Delete before sale removes the files.
    expect((await cms("DELETE", `bonuses/${x}`, EDITOR)).status).toBe(204);
    expect(await store.head("private", `bonuses/${p.id}/${x}/audio.m4a`)).toBeNull();

    await approve(a);
    await approve(v);
    const u = await newUser();
    await buy(u, p.sku);
    expect((await db.query("select count(*)::int as n from bonus_items where product_id = $1 and released_at is not null", [p.id])).rows[0].n).toBe(2);
    const del = await cms("DELETE", `bonuses/${a}`, EDITOR);
    expect(del.status).toBe(409);
    expect(del.body.error.reason).toBe("bonus_released");
    expect((await cms("POST", `bonuses/${a}/review`, REVIEWER, { approved: false, note: "取り下げたい" })).status).toBe(409);
    expect((await cms("PUT", `bonuses/${a}/text`, EDITOR, { title: "別の題", description: "テスト用の説明文", rightsRef: "TEST-CONTRACT-1" })).status).toBe(409);
    // The same text again is not a change.
    expect((await cms("PUT", `bonuses/${a}/text`, EDITOR, { title: "特典のタイトル", description: "テスト用の説明文", rightsRef: "TEST-CONTRACT-1" })).status).toBe(200);
    // Not even the database lets it go.
    await expect(db.query("delete from bonus_items where id = $1", [a])).rejects.toThrow(/bonus_released/);
    await expect(db.query("update bonus_items set approved = false where id = $1", [a])).rejects.toThrow(/bonus_released/);
    // A bonus added after the sale is released as soon as it is reviewed (buyers get it too).
    const later = await processedBonus(p.id, "audio");
    await approve(later);
    expect((await db.query("select released_at is not null as r from bonus_items where id = $1", [later])).rows[0].r).toBe(true);
    // Admin block with a recorded basis, and unblock with a note.
    expect((await cms("POST", `bonuses/${v}/block`, ADMIN, { basis: "短い" })).status).toBe(400);
    expect((await cms("POST", `bonuses/${v}/block`, ADMIN, { basis: "権利者からの申し出により配信停止（テスト）" })).status).toBe(200);
    const list = await cms("GET", `products/${p.id}/bonuses`, EDITOR);
    expect(list.body.items.find((i: { id: string }) => i.id === v)).toMatchObject({ blocked: true, released: true, blockedReason: "権利者からの申し出により配信停止（テスト）" });
    expect((await cms("POST", `bonuses/${v}/unblock`, ADMIN, { note: "合意済み（テスト）" })).status).toBe(200);
    expect((await db.query("select count(*)::int as n from audit_logs where entity_id = $1 and action in ('bonus.block','bonus.unblock')", [v])).rows[0].n).toBe(2);
  });
});

describe("buyers (grants only from apply_verified_purchase)", () => {
  it("product page lists reviewed bonuses by title; FEATURE_BONUS_CONTENT off hides them and closes the route", async () => {
    const p = await voiceProduct();
    const w = await processedBonus(p.id, "wallpaper");
    const v = await processedBonus(p.id, "video");
    await processedBonus(p.id, "audio"); // not reviewed: not shown
    await approve(w, "壁紙 青");
    await approve(v, "メイキング動画");
    const anon = await page(p.id);
    expect(anon.status).toBe(200);
    expect(anon.body.bonuses).toEqual([{ kind: "wallpaper", title: "壁紙 青" }, { kind: "video", title: "メイキング動画" }]);
    expect(anon.body.bonusAccess).toBe(false);
    expect(JSON.stringify(anon.body)).not.toContain("bonuses/"); // no keys or media before purchase
    const offPage = await page(p.id, undefined, off);
    expect(offPage.body.bonuses).toEqual([]);
    const u = await newUser();
    await buy(u, p.sku);
    expect((await page(p.id, u)).body.bonusAccess).toBe(true);
    const r = await openBonuses(u, p.id, off);
    expect(r.status).toBe(404);
    expect(r.body.error.reason).toBe("feature_disabled");
  });

  it("buyers get tickets the media Worker accepts: their own marked wallpaper (saveable), voice and video to play", async () => {
    const p = await voiceProduct();
    const w = await processedBonus(p.id, "wallpaper");
    const v = await processedBonus(p.id, "video");
    const x = await processedBonus(p.id, "audio");
    for (const b of [w, v, x]) await approve(b);
    const u = await newUser();
    await buy(u, p.sku);
    // Paid before the copies exist: preparing, wallpaper media null, the others playable already.
    const first = await openBonuses(u, p.id);
    expect(first.status).toBe(200);
    expect(first.body.status).toBe("preparing");
    expect(first.body.items.map((i: { kind: string }) => i.kind)).toEqual(["wallpaper", "video", "audio"]);
    expect(first.body.items[0]).toMatchObject({ id: w, media: null, saveable: true, available: true });
    expect(first.body.items[0].thumb).not.toBeNull();
    expect(first.body.items[1]).toMatchObject({ saveable: false, durationMs: 60000, width: 1080, height: 1920 });
    expect(first.body.items[2]).toMatchObject({ saveable: false, thumb: null });
    expect(await makeCopies(p.id)).toBe(1);
    const r = await openBonuses(u, p.id);
    expect(r.body.status).toBe("ready");
    const order = (await db.query("select id from orders where user_id = $1 and product_id = $2", [u, p.id])).rows[0].id;
    const keys: string[] = [];
    for (const item of r.body.items) {
      const t = item.media.stream.headers.authorization.replace("Bearer ", "");
      const parsed = await verifyMediaTicket(t, deps.mediaTicketSecret);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.payload).toMatchObject({ sub: u, trk: item.id, ast: p.id, pur: "bonus" });
      keys.push(parsed.payload.key);
      // Voice and video tickets last up to 15 minutes; wallpaper tickets the usual few minutes.
      expect(parsed.payload.exp - parsed.payload.iat).toBe(item.kind === "wallpaper" ? deps.mediaTicketTtlSeconds : 900);
    }
    expect(keys).toEqual([`bonuses/${p.id}/${w}/m/${order}.jpg`, `bonuses/${p.id}/${v}/video.mp4`, `bonuses/${p.id}/${x}/audio.m4a`]);

    // A wallpaper added after the sale: the API re-queues, and only the missing copy is made.
    const w2 = await processedBonus(p.id, "wallpaper");
    await approve(w2);
    const again = await openBonuses(u, p.id);
    expect(again.body.status).toBe("preparing");
    expect(await makeCopies(p.id)).toBe(1);
    const copies = (await db.query("select bonus_id from photobook_mark_copies where order_id = $1", [order])).rows.map((c) => c.bonus_id).sort();
    expect(copies).toEqual([w, w2].sort());
    expect((await openBonuses(u, p.id)).body.status).toBe("ready");

    // Blocked for existing buyers: a placeholder with no media.
    expect((await cms("POST", `bonuses/${v}/block`, ADMIN, { basis: "権利者からの申し出により配信停止（テスト）" })).status).toBe(200);
    const blocked = (await openBonuses(u, p.id)).body.items.find((i: { id: string }) => i.id === v);
    expect(blocked).toMatchObject({ available: false, media: null, thumb: null, title: "配信を終了した特典", description: "" });
    expect((await page(p.id)).body.bonuses.map((b: { title: string }) => b.title)).not.toContain(undefined);
  });

  it("strangers and unknown ids get the same 403; other environments never open; refunds close and late events never reopen", async () => {
    const p = await voiceProduct();
    const w = await processedBonus(p.id, "wallpaper");
    await approve(w);
    const stranger = await newUser();
    const a = await openBonuses(stranger, p.id);
    const b = await openBonuses(stranger, randomUUID());
    const c = await openBonuses(stranger, "not-a-uuid");
    expect([a.status, b.status, c.status]).toEqual([403, 403, 403]);
    expect(a.body.error.message).toBe(b.body.error.message);
    expect((await get((req) => getBonuses(deps)(req, p.id), `/v1/products/${p.id}/bonuses`)).status).toBe(401);

    // A production purchase never opens the sandbox bonuses (T25).
    const prod = await newUser();
    await buy(prod, p.sku, "production");
    expect((await openBonuses(prod, p.id)).status).toBe(403);

    const u = await newUser();
    const tx = await buy(u, p.sku);
    expect((await openBonuses(u, p.id)).status).toBe(200);
    await makeCopies(p.id);
    await db.query("select * from apply_refund('apple','sandbox',$1,'partial','partial refund')", [tx]);
    expect((await openBonuses(u, p.id)).status).toBe(200); // partial: access unchanged (ADR-0012)
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [tx]);
    expect((await openBonuses(u, p.id)).status).toBe(403);
    expect((await page(p.id, u)).body.bonusAccess).toBe(false);
    // The order's wallpaper copies are queued for removal.
    const order = (await db.query("select id from orders where external_tx_id = $1", [tx])).rows[0].id;
    expect((await db.query("select state from media_jobs where order_id = $1 and kind = 'photo_mark_purge'", [order])).rows[0]?.state).toBe("queued");
    // Duplicate refund and the purchase arriving late: still closed.
    expect((await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [tx])).rows[0].outcome).toBe("already_terminal");
    expect((await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,1200,'JPY',now())", [u, p.sku, tx])).rows[0].outcome).toBe("ignored_terminal");
    expect((await openBonuses(u, p.id)).status).toBe(403);

    // Revocation (e.g. a chargeback) closes them as well.
    const r = await newUser();
    const rtx = await buy(r, p.sku);
    await db.query("select * from apply_refund('apple','sandbox',$1,'revoke','chargeback')", [rtx]);
    expect((await openBonuses(r, p.id)).status).toBe(403);
  });
});

// ADR-0027: the app may keep voice and video bonuses offline while it holds a signed license renewed
// online (same rules as audio downloads ADR-0007 and photobooks ADR-0026).
async function license(user: string, id: string, device: string, d = deps) {
  const res = await bonusLicense(d)(
    new Request(`https://api.test/v1/products/${id}/bonuses/license`, {
      method: "POST", headers: { ...(await auth(user)), "content-type": "application/json" }, body: JSON.stringify({ deviceId: device }),
    }),
    id,
  );
  return { status: res.status, body: await res.json() };
}
const PUB = publicKeyFromSecret(deps.licenseSigningKey);
const lctx = (u: string, device: string, productId: string) => ({ userId: u, deviceId: device, nowMs: Date.now(), highWaterMs: 0, productId });
const live = async (u: string, id: string) =>
  Number((await db.query("select count(*) from bonus_licenses where user_id = $1 and product_id = $2 and revoked_at is null", [u, id])).rows[0].count);

describe("offline bonuses: licenses (ADR-0027)", () => {
  it("only buyers of a product with voice or video; bound to user, device and product; sizes are given for the storage check", async () => {
    const p = await voiceProduct();
    const w = await processedBonus(p.id, "wallpaper");
    await approve(w);
    const u = await newUser();
    const other = await newUser();
    const off404 = await license(u, p.id, "device-bn-0001", off);
    expect(off404.status).toBe(404);
    expect(off404.body.error.reason).toBe("feature_disabled");
    expect((await license(u, p.id, "device-bn-0001")).status).toBe(403); // not bought
    expect((await license(u, randomUUID(), "device-bn-0001")).status).toBe(403); // does not exist: same answer
    expect((await license(u, "not-a-uuid", "device-bn-0001")).status).toBe(403);
    expect((await license(u, p.id, "short")).status).toBe(400);
    const anon = await bonusLicense(deps)(new Request("https://api.test/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ deviceId: "device-bn-0001" }) }), p.id);
    expect(anon.status).toBe(401);
    await buy(u, p.sku);
    // Only a wallpaper: nothing to keep offline (it goes to Photos instead).
    const none = await license(u, p.id, "device-bn-0001");
    expect(none.status).toBe(409);
    expect(none.body.error.reason).toBe("not_ready");
    // An unreviewed video does not count either.
    const v = await processedBonus(p.id, "video");
    expect((await license(u, p.id, "device-bn-0001")).status).toBe(409);
    await approve(v);
    const ok = await license(u, p.id, "device-bn-0001");
    expect(ok.status).toBe(200);
    const lic = ok.body.license as string;
    expect(lic.startsWith("B1.")).toBe(true);
    const d = evaluateBonusLicense(lic, PUB, lctx(u, "device-bn-0001", p.id));
    expect(d.ok && d.payload).toMatchObject({ sub: u, bnp: p.id, dev: "device-bn-0001", env: "sandbox" });
    if (d.ok) expect(d.remainingMs).toBeGreaterThan(6.9 * 86_400_000);
    expect(evaluateBonusLicense(lic, PUB, lctx(u, "device-bn-0001", randomUUID()))).toEqual({ ok: false, reason: "wrong_product" });
    expect(evaluateBonusLicense(lic, PUB, lctx(u, "device-bn-other", p.id))).toEqual({ ok: false, reason: "wrong_device" });
    expect(evaluateBonusLicense(lic, PUB, lctx(other, "device-bn-0001", p.id))).toEqual({ ok: false, reason: "wrong_user" });
    // Audio and photobook verifiers never accept a bonus license, nor the other way round.
    expect(evaluateOfflineLicense(lic, PUB, lctx(u, "device-bn-0001", p.id))).toEqual({ ok: false, reason: "malformed" });
    expect(evaluatePhotobookLicense(lic, PUB, lctx(u, "device-bn-0001", p.id))).toEqual({ ok: false, reason: "malformed" });
    // Renewing on the same device replaces the previous license.
    expect((await license(u, p.id, "device-bn-0001")).status).toBe(200);
    expect(await live(u, p.id)).toBe(1);
    expect((await license(other, p.id, "device-bn-0001")).status).toBe(403);
    expect((await license(u, p.id, "device-bn-0001", { ...deps, environment: "production" })).status).toBe(403);
    // The list gives the voice / video file size (for the free-space check); not for wallpapers.
    const list = await openBonuses(u, p.id);
    expect(list.body.items.find((i: { id: string }) => i.id === v).bytes).toBe(500);
    expect(list.body.items.find((i: { id: string }) => i.id === w).bytes).toBeNull();
    // Blocked: no size either (the app deletes its copy when it sees this).
    expect((await cms("POST", `bonuses/${v}/block`, ADMIN, { basis: "権利者からの申し出により配信停止（テスト）" })).status).toBe(200);
    expect((await openBonuses(u, p.id)).body.items.find((i: { id: string }) => i.id === v)).toMatchObject({ available: false, bytes: null, media: null });
    // With every voice / video blocked, renewal stops (the app then deletes the files).
    expect((await license(u, p.id, "device-bn-0001")).status).toBe(409);
  });

  it("refunds and cancellations revoke it and renewal fails; duplicate and late events never reopen it; a partial refund keeps it", async () => {
    const p = await voiceProduct();
    await approve(await processedBonus(p.id, "audio"));
    const u = await newUser();
    const tx = await buy(u, p.sku);
    expect((await license(u, p.id, "device-bn-r001")).status).toBe(200);
    await db.query("select * from apply_refund('apple','sandbox',$1,'partial','partial refund')", [tx]);
    expect(await live(u, p.id)).toBe(1);
    expect((await license(u, p.id, "device-bn-r001")).status).toBe(200);
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [tx]);
    expect(await live(u, p.id)).toBe(0);
    expect((await license(u, p.id, "device-bn-r001")).status).toBe(403);
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','refund')", [tx]);
    await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,1200,'JPY',now())", [u, p.sku, tx]);
    expect((await license(u, p.id, "device-bn-r001")).status).toBe(403);
    expect(await live(u, p.id)).toBe(0);

    const v = await newUser();
    const tx2 = await buy(v, p.sku);
    expect((await license(v, p.id, "device-bn-r002")).status).toBe(200);
    await db.query("select * from apply_refund('apple','sandbox',$1,'revoke','chargeback')", [tx2]);
    expect(await live(v, p.id)).toBe(0);
    expect((await license(v, p.id, "device-bn-r002")).status).toBe(403);
  });

  it("at most 5 devices per account, counted across audio downloads, photobooks and bonuses", async () => {
    const p = await voiceProduct();
    await approve(await processedBonus(p.id, "video"));
    const u = await newUser();
    await buy(u, p.sku);
    const track = (await db.query<{ track_id: string }>("select track_id from product_tracks where product_id = $1", [p.id])).rows[0]!.track_id;
    const asset = (await db.query<{ id: string }>("select id from assets where track_id = $1", [track])).rows[0]!.id;
    await db.query(
      "insert into device_licenses(user_id, track_id, device_id, asset_id, environment, expires_at) values ($1,$2,'device-audio-b1',$3,'sandbox', now() + interval '7 days')",
      [u, track, asset],
    );
    await db.query(
      "insert into photobook_licenses(user_id, product_id, device_id, environment, expires_at) values ($1,$2,'device-photo-b2','sandbox', now() + interval '7 days')",
      [u, p.id],
    );
    for (let i = 3; i <= 5; i++) expect((await license(u, p.id, `device-bn-l00${i}`)).status).toBe(200);
    const sixth = await license(u, p.id, "device-bn-l006");
    expect(sixth.status).toBe(409);
    expect(sixth.body.error.reason).toBe("device_limit");
    // Devices that already count can still have it.
    expect((await license(u, p.id, "device-audio-b1")).status).toBe(200);
    expect((await license(u, p.id, "device-photo-b2")).status).toBe(200);
    // Audio and photobooks count bonus-only devices too.
    expect((await db.query("select other_licensed_devices($1,'device-new-y') as n", [u])).rows[0].n).toBe(5);
    await expect(db.query("select * from issue_device_license($1,$2,'device-new-y',null,'sandbox', interval '7 days')", [u, track])).rejects.toThrow(/device_limit/);
    // Expired licenses free their device.
    await db.query("update bonus_licenses set issued_at = now() - interval '8 days', expires_at = now() - interval '1 day' where user_id = $1 and device_id = 'device-bn-l005'", [u]);
    expect((await license(u, p.id, "device-bn-l006")).status).toBe(200);
  });

  it("account deletion revokes them; the table is not reachable by client roles", async () => {
    const p = await voiceProduct();
    await approve(await processedBonus(p.id, "audio"));
    const u = await newUser();
    await buy(u, p.sku);
    expect((await license(u, p.id, "device-bn-d001")).status).toBe(200);
    await db.query("select begin_account_deletion($1)", [u]);
    expect(await live(u, p.id)).toBe(0);
    const r = await db.query<{ rls: boolean; force: boolean }>("select relrowsecurity as rls, relforcerowsecurity as force from pg_class where relname = 'bonus_licenses'");
    expect(r.rows[0]).toEqual({ rls: true, force: true });
    for (const role of ["anon", "authenticated"]) {
      for (const priv of ["select", "insert", "update", "delete"]) {
        expect((await db.query<{ ok: boolean }>("select has_table_privilege($1, 'public.bonus_licenses', $2) as ok", [role, priv])).rows[0]?.ok).toBe(false);
      }
    }
  });
});

describe("database posture", () => {
  it("bonus tables and functions are not reachable by client roles; the DB refuses inconsistent rows", async () => {
    const r = await db.query<{ rls: boolean; force: boolean }>("select relrowsecurity as rls, relforcerowsecurity as force from pg_class where relname = 'bonus_items'");
    expect(r.rows[0]).toEqual({ rls: true, force: true });
    for (const role of ["anon", "authenticated"]) {
      for (const priv of ["select", "insert", "update", "delete"]) {
        expect((await db.query<{ ok: boolean }>("select has_table_privilege($1, 'public.bonus_items', $2) as ok", [role, priv])).rows[0]?.ok).toBe(false);
      }
    }
    const fns = (await db.query<{ sig: string }>(
      `select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and (p.proname like '%bonus%' or p.proname in ('photobook_order_markable','finish_media_job'))`,
    )).rows.map((x) => x.sig);
    expect(fns.length).toBeGreaterThanOrEqual(12);
    for (const f of fns) {
      for (const role of ["anon", "authenticated"]) {
        expect((await db.query<{ ok: boolean }>("select has_function_privilege($1, $2, 'execute') as ok", [role, f])).rows[0]?.ok, `${role} ${f}`).toBe(false);
      }
    }
    const p = await voiceProduct();
    const b = await processedBonus(p.id, "video");
    // Keys stay in the item's own folder; ready needs the media; a video needs its length.
    await expect(db.query("update bonus_items set media_key = 'bonuses/other/x.mp4' where id = $1", [b])).rejects.toThrow();
    await expect(db.query("update bonus_items set media_key = null where id = $1", [b])).rejects.toThrow();
    await expect(db.query("update bonus_items set duration_ms = null where id = $1", [b])).rejects.toThrow();
    // Approval without a contract reference or by the uploader is refused.
    await expect(db.query("update bonus_items set approved = true, reviewed_by = $2, title = 't', description = 'd' where id = $1", [b, REVIEWER])).rejects.toThrow();
    // Identity cannot move to another product.
    const other = await voiceProduct();
    await expect(db.query("update bonus_items set product_id = $2 where id = $1", [b, other.id])).rejects.toThrow();
    // 30 per product.
    for (let i = 0; i < 29; i++) await processedBonus(p.id, "audio");
    const over = await cms("POST", "bonuses/upload", EDITOR, { productId: p.id, kind: "audio", bytes: 100, sha256: "c".repeat(64), contentType: "audio/wav" });
    expect(over.status).toBe(409);
  });
});
