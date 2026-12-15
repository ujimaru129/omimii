import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Chapter } from "@mimii/domain";
import { describe, expect, it } from "vitest";
import { adminApi, type AdminDeps, createFileStore, getLibrary, getProduct } from "../src/index";
import { db, makeDeps, newUser, SEED, tokenFor } from "./helpers";

// Phase2 sprint 1: long-form (SLEEP) products — chapters, publish rules, feature flag (ADR-0015).

const MIN = 60_000;
// Own cast, so publishing here never changes what the parallel catalog tests count for the seed casts.
const CAST = randomUUID();
await db.query(
  "insert into casts(id, slug, name, image_approved, published) values ($1, $2, '長尺テスト用キャスト', true, true)",
  [CAST, `lf-cast-${CAST.slice(0, 8)}`],
);
await db.query(
  `insert into cast_contracts(cast_id, adult_verified, starts_at, continuing_access, terms_ref, royalty_bps)
   values ($1, true, '2026-01-01T00:00:00+09', true, 'TEST-ONLY-NOT-A-CONTRACT', 2000)`,
  [CAST],
);
const GOOD: Chapter[] = [
  { startMs: 0, kind: "voice", label: "おやすみ前のおしゃべり" },
  { startMs: 10 * MIN, kind: "ambient", label: "雨音（声なし）" },
  { startMs: 110 * MIN, kind: "loop", label: "雨音のループ" },
];

const { deps } = makeDeps();
function cmsApi(over: Partial<AdminDeps> = {}) {
  const store = createFileStore({ root: mkdtempSync(join(tmpdir(), "lf-")), baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
  const api = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store, ...over });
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

async function staff(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}

/** A draft track of the seeded cast with reviewed artwork and QC-passed delivery + preview audio. */
async function readyTrack(durationMs: number, chapters: Chapter[] | null): Promise<string> {
  const id = randomUUID();
  await db.query(
    `insert into tracks(id, cast_id, title, duration_ms, tags, artwork_approved, status, chapters)
     values ($1, $2, '長尺テスト', $3, '{睡眠}', true, 'draft', $4::jsonb)`,
    [id, CAST, durationMs, chapters ? JSON.stringify(chapters) : null],
  );
  await db.query(
    `insert into assets(track_id, kind, bucket, object_key, version, duration_ms, bytes, codec, channels, sample_rate, state, qc_passed)
     values ($1::uuid,'delivery','private','delivery/'||$1::text||'/v1/a.m4a',1,$2,$3,'aac',2,48000,'ready',true),
            ($1::uuid,'preview','public','previews/'||$1::text||'/v1/p.m4a',1,60000,1920000,'aac',2,48000,'ready',true)`,
    [id, durationMs, Math.round(durationMs * 32)],
  );
  return id;
}

/** A sleep product over `trackIds` with SKUs on every channel (which freezes the composition). */
async function sleepProduct(trackIds: string[], kind = "sleep"): Promise<{ id: string; slug: string }> {
  const id = randomUUID();
  const slug = `lf-${id.slice(0, 8)}`;
  await db.query("insert into products(id, slug, title, cast_id, kind, price_jpy, status) values ($1,$2,'長尺テスト作品',$3,$4,1320,'draft')", [id, slug, CAST, kind]);
  for (const [i, t] of trackIds.entries()) await db.query("insert into product_tracks(product_id, track_id, position) values ($1,$2,$3)", [id, t, i + 1]);
  await db.query(
    `insert into skus(product_id, provider, external_id, environment, active)
     values ($1,'apple',$2,'any',true), ($1,'google',$2,'any',true), ($1,'stripe','price_'||$3,'sandbox',true)`,
    [id, `jp.example.audio.${slug.replace(/-/g, "_")}`, slug.replace(/-/g, "_")],
  );
  return { id, slug };
}

const blockers = async (product: string) =>
  (await db.query<{ b: string }>("select b from publish_blockers($1,'sandbox') b", [product])).rows.map((r) => r.b).sort();

describe("long-form publish rules (SPEC 2 SLEEP: one track, 60–120 min, breakdown)", () => {
  it("the DB keeps chapter starts within 120 minutes (operator decision, ADR-0015 addendum)", async () => {
    const ok = async (startMs: number) =>
      (await db.query<{ ok: boolean }>("select chapters_shape_ok($1::jsonb) as ok", [JSON.stringify([GOOD[0], { startMs, kind: "loop", label: "x" }])])).rows[0]?.ok;
    expect(await ok(120 * MIN)).toBe(true);
    expect(await ok(120 * MIN + 1)).toBe(false);
    expect(await ok(180 * MIN)).toBe(false);
  });

  it("a complete sleep product has no blockers; each rule blocks on its own", async () => {
    expect(await blockers((await sleepProduct([await readyTrack(120 * MIN, GOOD)])).id)).toEqual([]);
    expect(await blockers((await sleepProduct([await readyTrack(60 * MIN, [GOOD[0]!])])).id)).toEqual([]); // inclusive lower bound
    expect(await blockers((await sleepProduct([await readyTrack(120 * MIN, GOOD)])).id)).toEqual([]); // inclusive upper bound

    expect(await blockers((await sleepProduct([await readyTrack(59 * MIN, [GOOD[0]!])])).id)).toEqual(["sleep_duration_out_of_range"]);
    expect(await blockers((await sleepProduct([await readyTrack(121 * MIN, GOOD)])).id)).toEqual(["sleep_duration_out_of_range"]);
    expect(await blockers((await sleepProduct([await readyTrack(120 * MIN, null)])).id)).toEqual(["sleep_chapters_missing"]);
    // last chapter starts 5 s before the end: does not fit the audio
    const late: Chapter[] = [GOOD[0]!, { startMs: 120 * MIN - 5000, kind: "loop", label: "x" }];
    expect(await blockers((await sleepProduct([await readyTrack(120 * MIN, late)])).id)).toEqual(["sleep_chapters_missing"]);
    const two = [await readyTrack(120 * MIN, GOOD), await readyTrack(120 * MIN, GOOD)];
    expect(await blockers((await sleepProduct(two)).id)).toEqual(["sleep_needs_one_track"]);
  });

  it("other kinds are unchanged: no chapters needed, any length", async () => {
    expect(await blockers((await sleepProduct([await readyTrack(10 * MIN, null)], "short")).id)).toEqual([]);
    expect(await blockers(SEED.short(1, 1))).toEqual([]);
  });

  it("the database refuses malformed chapters whatever the write path", async () => {
    const bad = [
      [{ startMs: 5000, kind: "voice", label: "not at 0:00" }],
      [GOOD[0], { startMs: 5000, kind: "voice", label: "too close" }],
      [{ startMs: "0", kind: "voice", label: "string time" }],
      [{ startMs: 0, kind: "music", label: "unknown kind" }],
      [{ startMs: 0, kind: "voice", label: "" }],
      [{ startMs: 0, kind: "voice", label: "extra", url: "https://x" }],
      [],
      { startMs: 0 },
    ];
    for (const b of bad) {
      await expect(readyTrack(120 * MIN, b as unknown as Chapter[])).rejects.toMatchObject({ code: "23514" });
    }
  });
});

describe("chapters through the CMS and the public API", () => {
  it("editor saves chapters on a draft track; they must fit the audio; frozen once in review", async () => {
    const call = cmsApi();
    const editor = await staff("editor");
    const track = await readyTrack(120 * MIN, null);
    expect((await call("PATCH", `tracks/${track}`, editor, { chapters: GOOD })).status).toBe(200);
    expect((await call("GET", `tracks/${track}`, editor)).body.chapters).toEqual(GOOD);
    const audit = await db.query("select count(*)::int as n from audit_logs where actor = $1 and action = 'track.update' and entity_id = $2", [editor, track]);
    expect(audit.rows[0].n).toBe(1);

    // last chapter starts 5 s before the end of the 120 min audio (within the 120 min schema bound)
    const r = await call("PATCH", `tracks/${track}`, editor, { chapters: [GOOD[0], { startMs: 120 * MIN - 5000, kind: "loop", label: "x" }] });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/chapters/);
    // shape errors are caught by the schema (400) before the database
    expect((await call("PATCH", `tracks/${track}`, editor, { chapters: [{ startMs: 1000, kind: "voice", label: "x" }] })).status).toBe(400);
    // finance cannot edit tracks
    expect((await call("PATCH", `tracks/${track}`, await staff("finance"), { chapters: null })).status).toBe(403);
    // clearing works
    expect((await call("PATCH", `tracks/${track}`, editor, { chapters: null })).status).toBe(200);
    expect((await call("GET", `tracks/${track}`, editor)).body.chapters).toBeNull();

    // once the product is in review, buyers' view is fixed: no edits
    await call("PATCH", `tracks/${track}`, editor, { chapters: GOOD });
    const { id: product } = await sleepProduct([track]);
    await db.query("update products set status = 'review' where id = $1", [product]);
    expect((await call("PATCH", `tracks/${track}`, editor, { chapters: null })).status).toBe(409);
  });

  it("publishing a sleep product needs FEATURE_SLEEP_SHELF; published chapters reach the product page and the library", async () => {
    const [ed1, ed2] = [await staff("editor"), await staff("editor")];
    const track = await readyTrack(120 * MIN, GOOD);
    const { id: product, slug } = await sleepProduct([track]);

    const off = cmsApi(); // flag default off
    await off("POST", `products/${product}/approve`, ed2, { expectedVersion: 1 });
    const detail = (await off("GET", `products/${product}`, ed1)).body;
    expect(detail.blockers).toEqual(["sleep_not_enabled"]);
    const denied = await off("POST", `products/${product}/publish`, ed1, { expectedVersion: 1 });
    expect(denied.status).toBe(409);
    expect(denied.body.error.message).toMatch(/sleep_not_enabled/);
    expect(denied.body.error.reason).toBe("publish_blocked");
    const audited = await db.query("select count(*)::int as n from audit_logs where actor = $1 and action = 'product.publish' and outcome = 'denied'", [ed1]);
    expect(audited.rows[0].n).toBe(1);
    // the flag does not affect other kinds
    expect((await off("GET", `products/${SEED.short(2, 1)}`, ed1)).body.blockers).not.toContain("sleep_not_enabled");

    const on = cmsApi({ longFormEnabled: true });
    expect((await on("GET", `products/${product}`, ed1)).body.blockers).toEqual([]);
    expect((await on("POST", `products/${product}/publish`, ed1, { expectedVersion: 1 })).status).toBe(200);

    const page = await (await getProduct(deps)(new Request(`https://api.test/v1/products/${slug}`), slug)).json();
    expect(page.kind).toBe("sleep");
    expect(page.tracks[0].chapters).toEqual(GOOD);
    expect(JSON.stringify(page)).not.toMatch(/delivery\//); // still no full-audio location

    const buyer = await newUser();
    await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,1320,'JPY',now())", [
      buyer, `jp.example.audio.${slug.replace(/-/g, "_")}`, `tx-lf-${buyer}`,
    ]);
    const lib = await (await getLibrary(deps)(new Request("https://api.test/v1/library?limit=50", { headers: { authorization: `Bearer ${await tokenFor(buyer)}` } }))).json();
    expect(lib.items).toEqual([expect.objectContaining({ trackId: track, chapters: GOOD, grant: "active", durationMs: 120 * MIN })]);
  });
});
