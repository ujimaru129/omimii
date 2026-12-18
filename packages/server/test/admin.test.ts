import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { adminApi, type AdminDeps, createFileStore } from "../src/index";
import { db, makeDeps, newUser, SEED, tokenFor } from "./helpers";

const STORAGE_BASE = "https://storage.test/api/dev/storage";

function makeAdmin(over: Partial<AdminDeps> = {}) {
  const { deps } = makeDeps();
  const store = createFileStore({ root: mkdtempSync(join(tmpdir(), "cms-")), baseUrl: STORAGE_BASE, secret: "test-secret" });
  const api = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store, ...over });
  const call = async (method: string, path: string, user: string, body?: unknown, aal = "aal2") => {
    const res = await api(
      new Request(`https://api.test/v1/admin/${path}`, {
        method,
        headers: { authorization: `Bearer ${await tokenFor(user, { aal })}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      path.split("?")[0]!.split("/"),
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  /** Plays the browser's part: PUT to the signed URL. */
  const put = (upload: { url: string; headers: Record<string, string> }, data: Uint8Array<ArrayBuffer>) =>
    store.handler(
      new Request(upload.url, { method: "PUT", headers: { ...upload.headers, "content-length": String(data.byteLength) }, body: data }),
      new URL(upload.url).pathname.replace("/api/dev/storage/", "").split("/"),
    );
  return { api, call, put, store };
}

async function staff(...roles: string[]) {
  const u = await newUser();
  for (const r of roles) await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, r]);
  return u;
}

const deniedCount = async (user: string, action: string) =>
  (await db.query("select count(*)::int as n from audit_logs where actor = $1 and action = $2 and outcome = 'denied'", [user, action])).rows[0].n as number;

/** Stands in for the media worker: reports results through the same SQL function. */
async function workerFinishes(trackId: string, opts: { previewSeconds?: number } = {}) {
  for (let i = 0; i < 3; i++) {
    const j = (await db.query("select * from claim_media_job()")).rows[0];
    if (!j) break;
    const m = (await db.query("select track_id, version from assets where id = $1", [j.source_asset_id])).rows[0];
    expect(m.track_id).toBe(trackId);
    const result =
      j.kind === "probe" ? { durationMs: 600_000, codec: "pcm_s24le", channels: 2, sampleRate: 48000, warnings: [] }
      : j.kind === "transcode_delivery" ? { objectKey: `delivery/${trackId}/v${m.version}/audio.m4a`, durationMs: 600_000, bytes: 19_000_000, sha256: "a".repeat(64), codec: "aac", channels: 2, sampleRate: 48000 }
      : { objectKey: `previews-staging/${trackId}/v${m.version}/preview.m4a`, durationMs: (opts.previewSeconds ?? 60) * 1000, bytes: 900_000, sha256: "b".repeat(64), codec: "aac", channels: 2, sampleRate: 48000 };
    await db.query("select finish_media_job($1,$2,true,null,$3)", [j.id, j.attempts, JSON.stringify(result)]);
  }
}

describe("CMS authorization (server-side, audited)", () => {
  it("rejects non-staff, staff without MFA, and roles without the permission", async () => {
    const { call } = makeAdmin();
    const nobody = await newUser();
    expect((await call("GET", "me", nobody)).status).toBe(403);
    expect((await call("GET", "products", nobody)).status).toBe(403);
    expect(await deniedCount(nobody, "product.list")).toBe(1);

    const editor = await staff("editor");
    expect((await call("GET", "me", editor, undefined, "aal1")).body).toMatchObject({ roles: ["editor"], mfa: false });
    expect((await call("GET", "products", editor, undefined, "aal1")).status).toBe(403); // MFA required
    expect((await call("GET", "products", editor)).status).toBe(200);

    const finance = await staff("finance");
    const support = await staff("support");
    for (const u of [finance, support]) {
      expect((await call("POST", "casts", u, { slug: `x-${u.slice(0, 8)}`, name: "x" })).status).toBe(403);
      expect((await call("POST", `products/${SEED.short(1, 1)}/publish`, u, { expectedVersion: 1 })).status).toBe(403);
    }
    expect(await deniedCount(finance, "cast.create")).toBe(1);
  });

  it("T22: editor cannot change contracts or read the audit log (403 + audit)", async () => {
    const { call } = makeAdmin();
    const editor = await staff("editor");
    const cast = (await db.query("select id from casts limit 1")).rows[0].id;
    const body = { castId: cast, agencyId: null, adultVerified: true, startsAt: "2026-01-01T00:00:00+09:00", endsAt: null, continuingAccess: true, termsRef: "x", royaltyBps: 1000 };
    expect((await call("POST", "contracts", editor, body)).status).toBe(403);
    expect(await deniedCount(editor, "contract.upsert")).toBe(1);
    expect((await call("GET", "audit", editor)).status).toBe(403);
    // editors see casts but not contract terms
    expect((await call("GET", `casts/${cast}`, editor)).body.contracts).toBeNull();

    const admin = await staff("admin");
    expect((await call("POST", "contracts", admin, body, "aal1")).status).toBe(403);
    expect((await call("POST", "contracts", admin, body)).status).toBe(201);
    expect((await call("GET", `casts/${cast}`, admin)).body.contracts.length).toBeGreaterThan(0);
    const log = await call("GET", "audit", admin);
    expect(log.body.items.some((a: { action: string; actor: string }) => a.action === "contract.upsert" && a.actor === editor)).toBe(true);
  });
});

describe("CMS: from new cast to published product", () => {
  it("builds a product end to end; every publish condition is enforced (T23)", async () => {
    const { call, put, store } = makeAdmin();
    const [ed1, ed2, admin] = [await staff("editor"), await staff("editor"), await staff("admin")];
    const slug = `cms-${Date.now()}`;

    const cast = (await call("POST", "casts", ed1, { slug, name: "テストキャスト", bio: "合成音声のみ" })).body.id as string;
    expect((await call("POST", "casts", ed1, { slug, name: "dup" })).status).toBe(409);
    const track = (await call("POST", "tracks", ed1, { castId: cast, title: "テストトラック", tags: ["耳かき"] })).body.id as string;
    const created = await call("POST", "products", ed1, { slug, title: "テスト作品", castId: cast, kind: "short", priceJpy: 480 });
    expect(created.status).toBe(201);
    const product = created.body.id as string;

    // composition: only this cast's tracks
    expect((await call("PUT", `products/${product}/tracks`, ed1, { expectedVersion: 1, trackIds: [SEED.track(1, 1)] })).status).toBe(400);
    expect((await call("PUT", `products/${product}/tracks`, ed1, { expectedVersion: 1, trackIds: [track] })).body).toEqual({ version: 2 });
    expect((await call("PATCH", `products/${product}`, ed1, { expectedVersion: 1, title: "stale" })).status).toBe(409);

    let detail = (await call("GET", `products/${product}`, ed1)).body;
    expect(detail.blockers).toEqual(expect.arrayContaining([
      "composition_not_frozen", "cast_not_adult_verified", "contract_not_active", "cast_not_published_or_image_unapproved",
      "artwork_unapproved", "delivery_asset_not_ready", "preview_asset_not_ready", "sku_inactive_apple", "second_approval_missing",
    ]));

    // ---- master upload: begin → PUT (signed) → complete (server checks the object)
    const wav = new Uint8Array(4096).fill(7);
    const sha = "c".repeat(64);
    const begin = await call("POST", "assets/upload", ed1, { trackId: track, bytes: wav.byteLength, sha256: sha, contentType: "audio/wav" });
    expect(begin.status).toBe(201);
    expect(begin.body.upload.url).toMatch(/^https:\/\/storage\.test\/api\/dev\/storage\/private\/masters\//);
    const assetId = begin.body.assetId as string;
    expect((await call("POST", `assets/${assetId}/complete`, ed1, {})).status).toBe(409); // not uploaded yet
    expect((await put(begin.body.upload, new Uint8Array(100))).status).toBe(400); // wrong length is refused by the signed URL
    expect((await put({ ...begin.body.upload, headers: { "content-type": "text/html" } }, wav)).status).toBe(403); // content type is signed
    expect((await put(begin.body.upload, wav)).status).toBe(200);
    const done = await call("POST", `assets/${assetId}/complete`, ed1, { previewStartSec: 30, previewSeconds: 45 });
    expect(done.status).toBe(202);
    expect((await call("POST", `assets/${assetId}/complete`, ed1, {})).body.jobId).toBe(done.body.jobId); // idempotent
    await workerFinishes(track, { previewSeconds: 45 });
    const t = (await call("GET", `tracks/${track}`, ed1)).body;
    expect(t.durationMs).toBe(600_000);
    expect(t.jobs.map((j: { kind: string; state: string }) => `${j.kind}:${j.state}`).sort()).toEqual(["make_preview:ready", "probe:ready", "transcode_delivery:ready"]);
    expect(t.jobs.find((j: { kind: string }) => j.kind === "make_preview").params).toEqual({ startSec: 30, seconds: 45 });
    const delivery = t.assets.find((a: { kind: string }) => a.kind === "delivery");
    const preview = t.assets.find((a: { kind: string }) => a.kind === "preview");
    expect(preview).toMatchObject({ bucket: "private", qcPassed: false }); // not public before review

    // ---- QC review: a person listens; a passed preview is copied to the public bucket
    const overview = (await call("GET", "overview", ed1)).body;
    expect(overview.pendingQc.map((p: { assetId: string }) => p.assetId)).toEqual(expect.arrayContaining([delivery.id, preview.id]));
    await store.upload("private", `previews-staging/${track}/v1/preview.m4a`, join(import.meta.dirname, "helpers.ts"), "audio/mp4"); // stand-in bytes
    const listen = await call("GET", `assets/${preview.id}/listen`, ed1);
    expect(listen.body.url).toContain("/private/previews-staging/");
    expect((await call("POST", `assets/${delivery.id}/review`, ed1, { passed: true })).status).toBe(200);
    expect((await call("POST", `assets/${preview.id}/review`, ed1, { passed: true })).status).toBe(200);
    const publicKey = `previews/${track}/v1/${preview.id}.m4a`;
    expect(await store.head("public", publicKey)).not.toBeNull();
    // rejecting it again withdraws the public copy
    expect((await call("POST", `assets/${preview.id}/review`, ed1, { passed: false, note: "冒頭が途切れる" })).status).toBe(200);
    expect(await store.head("public", publicKey)).toBeNull();
    expect((await call("POST", `assets/${preview.id}/review`, ed1, { passed: true })).status).toBe(200);

    // ---- images: signature checked, then reviewed
    const html = new TextEncoder().encode("<html><script>alert(1)</script></html>");
    let img = await call("POST", "images/upload", ed1, { target: "track", id: track, bytes: html.byteLength, contentType: "image/png" });
    expect((await put(img.body.upload, html)).status).toBe(200);
    expect((await call("POST", "images/complete", ed1, { target: "track", id: track, key: img.body.key })).status).toBe(400);
    expect(await store.head("public", img.body.key)).toBeNull(); // deleted again
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    for (const target of ["track", "cast"] as const) {
      const id = target === "track" ? track : cast;
      img = await call("POST", "images/upload", ed1, { target, id, bytes: png.byteLength, contentType: "image/png" });
      expect((await put(img.body.upload, png)).status).toBe(200);
      expect((await call("POST", "images/complete", ed1, { target, id, key: img.body.key })).body.url).toBe(`https://public.test/${img.body.key}`);
      expect((await call("POST", "images/review", ed1, { target, id, approved: true })).status).toBe(200);
    }

    // ---- cast: published + contract (admin only)
    expect((await call("PATCH", `casts/${cast}`, ed1, { published: true })).status).toBe(200);
    const contract = { castId: cast, agencyId: null, adultVerified: true, startsAt: "2025-01-01T00:00:00+09:00", endsAt: "2025-12-31T00:00:00+09:00", continuingAccess: true, termsRef: "TEST-ONLY", royaltyBps: null };
    expect((await call("POST", "contracts", admin, contract)).status).toBe(201);

    // ---- SKUs: store SKUs use "any", Stripe prices are per mode; creating one freezes the composition
    expect((await call("POST", `products/${product}/skus`, ed1, { provider: "apple", externalId: `jp.test.${slug}`, environment: "sandbox" })).status).toBe(400);
    const skuIds: string[] = [];
    for (const [provider, environment] of [["apple", "any"], ["google", "any"], ["stripe", "sandbox"]]) {
      const r = await call("POST", `products/${product}/skus`, ed1, { provider, externalId: `${provider}_${slug.replace(/-/g, "_")}`, environment });
      expect(r.status).toBe(201);
      skuIds.push(r.body.id);
    }
    expect((await call("PUT", `products/${product}/tracks`, ed1, { expectedVersion: 2, trackIds: [track] })).status).toBe(409); // frozen
    for (const id of skuIds) expect((await call("PATCH", `skus/${id}`, ed1, { active: true })).status).toBe(200);

    // ---- T23: expired contract still blocks
    detail = (await call("GET", `products/${product}`, ed1)).body;
    expect(detail.blockers).toEqual(["contract_not_active", "second_approval_missing"]);
    let pub = await call("POST", `products/${product}/publish`, ed1, { expectedVersion: detail.version });
    expect(pub.status).toBe(409);
    expect(await deniedCount(ed1, "product.publish")).toBe(1);
    expect((await call("POST", "contracts", admin, { ...contract, endsAt: null })).status).toBe(201);

    // ---- two-person rule: ed2 approves, ed1 publishes
    expect((await call("POST", `products/${product}/approve`, ed2, { expectedVersion: detail.version })).status).toBe(200);
    detail = (await call("GET", `products/${product}`, ed1)).body;
    expect(detail.status).toBe("review");
    expect(detail.blockers).toEqual([]);
    expect((await call("GET", `products/${product}`, ed2)).body.blockers).toEqual(["second_approval_missing"]); // ed2 cannot publish alone
    pub = await call("POST", `products/${product}/publish`, ed1, { expectedVersion: detail.version });
    expect(pub.status).toBe(200);
    // after publishing, the detail shows the approvals the live version was published with, not a blocker
    const live = (await call("GET", `products/${product}`, ed1)).body;
    expect(live.status).toBe("published");
    expect(live.blockers).not.toContain("second_approval_missing");
    expect(live.approvals.length).toBeGreaterThan(0);
    expect((await call("PATCH", `products/${product}`, ed1, { expectedVersion: pub.body.version, title: "x" })).status).toBe(409); // read-only on sale
    expect((await call("PATCH", `tracks/${track}`, ed1, { title: "x" })).status).toBe(409);

    // now visible in the public catalog with the reviewed public preview
    const { getProduct } = await import("../src/index");
    const { deps } = makeDeps({ previewBaseUrl: "https://public.test" });
    const res = await getProduct(deps)(new Request(`https://api.test/v1/products/${slug}`), slug);
    expect(res.status).toBe(200);
    expect((await res.json()).previewUrl).toBe(`https://public.test/${publicKey}`);

    // re-cutting the preview withdraws it from the storefront immediately
    const job = (await call("GET", `tracks/${track}`, ed1)).body.jobs.find((j: { kind: string }) => j.kind === "make_preview");
    expect((await call("POST", `jobs/${job.id}/retry`, ed1, { startSec: 0, seconds: 120 })).status).toBe(400);
    expect((await call("POST", `jobs/${job.id}/retry`, ed1, { startSec: 0, seconds: 60 })).status).toBe(202);
    expect(await store.head("public", publicKey)).toBeNull();
    expect((await (await getProduct(deps)(new Request(`https://api.test/v1/products/${slug}`), slug)).json()).previewUrl).toBeNull();

    // delist needs a reason; it stops new sales only
    expect((await call("POST", `products/${product}/delist`, ed1, { reason: "" })).status).toBe(400);
    expect((await call("POST", `products/${product}/delist`, ed1, { reason: "契約更新待ちのため" })).status).toBe(200);
    await db.query("update media_jobs set state = 'failed' where id = $1", [job.id]); // no worker in this test
  });

  it("failed jobs are listed and can be retried; a size mismatch never queues processing", async () => {
    const { call, put } = makeAdmin();
    const ed = await staff("editor");
    const cast = (await db.query("select id from casts limit 1")).rows[0].id;
    const track = (await call("POST", "tracks", ed, { castId: cast, title: "retry" })).body.id;
    const data = new Uint8Array(64);
    const begin = await call("POST", "assets/upload", ed, { trackId: track, bytes: 65, sha256: "d".repeat(64), contentType: "audio/wav" });
    expect((await put(begin.body.upload, data)).status).toBe(400); // 64 bytes against a 65-byte signature
    const b2 = await call("POST", "assets/upload", ed, { trackId: track, bytes: 64, sha256: "d".repeat(64), contentType: "audio/wav" });
    expect(b2.body.version).toBe(2);
    // FLAC masters are accepted and stored under a .flac key; lossy formats are not masters
    const flacKey = (await db.query("select object_key from assets where id = $1", [
      (await call("POST", "assets/upload", ed, { trackId: track, bytes: 64, sha256: "d".repeat(64), contentType: "audio/flac" })).body.assetId,
    ])).rows[0].object_key;
    expect(flacKey).toMatch(new RegExp(`^masters/${track}/v3/[0-9a-f-]{36}\\.flac$`));
    expect((await call("POST", "assets/upload", ed, { trackId: track, bytes: 64, sha256: "d".repeat(64), contentType: "audio/mpeg" })).status).toBe(400);
    expect((await put(b2.body.upload, data)).status).toBe(200);
    const jobId = (await call("POST", `assets/${b2.body.assetId}/complete`, ed, {})).body.jobId;
    const j = (await db.query("select * from claim_media_job()")).rows[0];
    expect(j.id).toBe(jobId);
    await db.query("select finish_media_job($1,$2,false,'master QC failed: master must be stereo (got 1 ch)',$3)", [j.id, j.attempts, JSON.stringify({ problems: ["mono"] })]);
    // a stale lease cannot overwrite the result
    await db.query("select finish_media_job($1,$2,true,null,'{}')", [j.id, j.attempts]);
    const overview = (await call("GET", "overview", ed)).body;
    expect(overview.failedJobs.find((f: { id: string }) => f.id === jobId)).toMatchObject({ kind: "probe", state: "failed", trackId: track });
    expect((await call("GET", `tracks/${track}`, ed)).body.assets.find((a: { id: string }) => a.id === b2.body.assetId).state).toBe("failed");
    expect((await call("POST", `jobs/${jobId}/retry`, ed, {})).status).toBe(202);
    expect((await call("POST", `jobs/${jobId}/retry`, ed, {})).status).toBe(409); // already queued
    expect((await db.query("select state from media_jobs where id = $1", [jobId])).rows[0].state).toBe("queued");
    await db.query("update media_jobs set state = 'failed' where id = $1", [jobId]); // leave the queue clean for other tests
  });
});

describe("wording corrections on a product on sale (ADR-0039)", () => {
  it("fixes title and description without stopping sales, audits old and new text, and refuses stale or draft edits", async () => {
    const { call } = makeAdmin();
    const ed = await staff("editor");
    const support = await staff("support");
    const cast = (await db.query("select id from casts limit 1")).rows[0].id;
    const slug = `fix-${Date.now().toString(36)}`;
    const id = (await call("POST", "products", ed, { slug, title: "帰宅（誤字あり", description: "耳もとでささやく", castId: cast, kind: "short", priceJpy: 480 })).body.id;
    const from = { title: "帰宅（誤字あり", description: "耳もとでささやく" };
    const fix = { from, title: "帰宅（誤字なし）", description: "耳元でささやく", reason: "表記ゆれの修正" };

    // drafts use the normal edit
    expect((await call("POST", `products/${id}/correct`, ed, fix)).status).toBe(409);

    await db.query("update products set status = 'published' where id = $1", [id]); // stands in for the publish flow
    const before = (await db.query("select version from products where id = $1", [id])).rows[0].version;
    expect((await call("PATCH", `products/${id}`, ed, { expectedVersion: before, title: "x" })).status).toBe(409); // other fields stay locked

    // roles, reason and a real change are required
    expect((await call("POST", `products/${id}/correct`, support, fix)).status).toBe(403);
    expect((await call("POST", `products/${id}/correct`, ed, { ...fix, reason: "誤字" })).status).toBe(400);
    expect((await call("POST", `products/${id}/correct`, ed, { ...fix, title: from.title, description: from.description })).status).toBe(400);
    expect((await call("POST", `products/${id}/correct`, ed, { ...fix, priceJpy: 0 })).status).toBe(400); // price is not a wording fix

    expect((await call("POST", `products/${id}/correct`, ed, fix)).status).toBe(200);
    const row = (await db.query("select status, title, description, version from products where id = $1", [id])).rows[0];
    expect(row).toMatchObject({ status: "published", title: "帰宅（誤字なし）", description: "耳元でささやく", version: before });

    // a second editor working from the old text gets a conflict instead of overwriting
    expect((await call("POST", `products/${id}/correct`, ed, { ...fix, title: "別の題名" })).status).toBe(409);

    const log = (await db.query("select detail from audit_logs where action = 'product.correct' and entity_id = $1 and outcome = 'ok'", [id])).rows;
    expect(log).toHaveLength(1);
    expect(log[0].detail).toMatchObject({ from, to: { title: fix.title, description: fix.description }, reason: "表記ゆれの修正" });

    // delisted products can be corrected too; clearing the description is allowed
    await db.query("update products set status = 'delisted' where id = $1", [id]);
    expect((await call("POST", `products/${id}/correct`, ed, { from: { title: fix.title, description: fix.description }, title: fix.title, description: "", reason: "説明文を削除" })).status).toBe(200);
    expect((await db.query("select description from products where id = $1", [id])).rows[0].description).toBeNull();
  });

  it("fixes a track title of a product on sale, keeps audio locked, and audits the change", async () => {
    const { call } = makeAdmin();
    const ed = await staff("editor");
    const finance = await staff("finance");
    const cast = (await db.query("select id from casts limit 1")).rows[0].id;
    const slug = `tfix-${Date.now().toString(36)}`;
    const product = (await call("POST", "products", ed, { slug, title: "トラック修正", castId: cast, kind: "short", priceJpy: 480 })).body.id;
    const track = (await call("POST", "tracks", ed, { castId: cast, title: "膝枕耳かき（誤字", description: null })).body.id;
    expect((await call("PUT", `products/${product}/tracks`, ed, { expectedVersion: 1, trackIds: [track] })).status).toBe(200);
    const fix = { from: { title: "膝枕耳かき（誤字", description: null }, title: "膝枕耳かき", description: null, reason: "括弧の閉じ忘れ" };

    expect((await call("POST", `tracks/${track}/correct`, ed, fix)).status).toBe(409); // draft product: use the normal edit
    await db.query("update products set status = 'published' where id = $1", [product]);
    expect((await call("PATCH", `tracks/${track}`, ed, { title: "x" })).status).toBe(409); // normal edit stays locked
    expect((await call("POST", `tracks/${track}/correct`, finance, fix)).status).toBe(403);
    expect((await call("POST", `tracks/${track}/correct`, ed, { ...fix, tags: ["x"] })).status).toBe(400); // only wording
    expect((await call("POST", `tracks/${track}/correct`, ed, fix)).status).toBe(200);
    expect((await db.query("select title from tracks where id = $1", [track])).rows[0].title).toBe("膝枕耳かき");
    expect((await call("POST", `tracks/${track}/correct`, ed, { ...fix, title: "別の題名" })).status).toBe(409); // stale text
    const log = (await db.query("select detail from audit_logs where action = 'track.correct' and entity_id = $1 and outcome = 'ok'", [track])).rows;
    expect(log).toHaveLength(1);
    expect(log[0].detail).toMatchObject({ from: { title: "膝枕耳かき（誤字" }, to: { title: "膝枕耳かき" }, reason: "括弧の閉じ忘れ" });
  });
});
