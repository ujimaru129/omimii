import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { deleteFollow, getCast, getLibrary, getProduct, listCasts, listCatalog, listFollows, putFollow } from "../src/index";
import { db, makeDeps, newUser, SEED, tokenFor } from "./helpers";

/**
 * Catalog fixtures are created here with a unique cast so assertions do not depend on what other
 * test files change in the shared seed (e.g. delisting short-3-5).
 */
const run = randomUUID().slice(0, 8);
const castSlug = `it-cast-${run}`;
const castId = randomUUID();
const tagUnique = `itタグ${run}`;
const P = {
  a: randomUUID(), // published 10 min, published earliest
  b: randomUUID(), // published 10 min
  c: randomUUID(), // published 90 min (sleep)
  delisted: randomUUID(),
  ended: randomUUID(),
  future: randomUUID(),
  draft: randomUUID(),
};

async function track(title: string, minutes: number, tags: string[], approvedArt = true) {
  const id = randomUUID();
  await db.query(
    `insert into tracks(id, cast_id, title, duration_ms, tags, artwork_url, artwork_approved, status)
     values ($1,$2,$3,$4,$5,$6,$7,'published')`,
    [id, castId, title, minutes * 60_000, tags, `https://art.test/${id}.png`, approvedArt],
  );
  return id;
}

async function product(id: string, slug: string, title: string, kind: string, trackIds: string[], opts: Record<string, unknown> = {}) {
  await db.query(
    `insert into products(id, slug, title, cast_id, kind, price_jpy, status, published_at, sale_starts_at, sale_end_at)
     values ($1,$2,$3,$4,$5,480,'draft',$6,$7,$8)`,
    [id, slug, title, castId, kind, opts.publishedAt === undefined ? new Date() : opts.publishedAt, opts.saleStarts ?? null, opts.saleEnd ?? null],
  );
  // Composition is added while draft (published products are frozen), then the status is set directly:
  // these fixtures test catalog visibility, not the publish gate (covered in access.test.ts).
  for (const [i, t] of trackIds.entries()) await db.query("insert into product_tracks values ($1,$2,$3)", [id, t, i + 1]);
  await db.query("update products set status = $2 where id = $1", [id, opts.status ?? "published"]);
}

beforeAll(async () => {
  await db.query(
    "insert into casts(id, slug, name, bio, image_url, image_approved, published) values ($1,$2,$3,'bio','https://img.test/x.png',false,true)",
    [castId, castSlug, `ITキャスト${run}`],
  );
  // Products are only on sale while the cast has an active contract (product_on_sale()).
  await db.query("insert into cast_contracts(cast_id, adult_verified, starts_at, terms_ref) values ($1, true, '2025-01-01', 'IT')", [castId]);
  const t1 = await track("帰宅_A", 10, ["会話", tagUnique]);
  const t2 = await track("100%_耳かき", 10, ["耳かき"], false);
  const t3 = await track("長尺", 90, ["睡眠"]);
  const base = Date.parse("2026-01-01T00:00:00Z");
  await product(P.a, `it-a-${run}`, "作品A", "short", [t1], { publishedAt: new Date(base) });
  await product(P.b, `it-b-${run}`, "作品B 100%", "short", [t2], { publishedAt: new Date(base + 1000) });
  await product(P.c, `it-c-${run}`, "作品C", "sleep", [t3], { publishedAt: new Date(base + 2000) });
  await product(P.delisted, `it-d-${run}`, "停止", "short", [t1], { status: "delisted" });
  await product(P.ended, `it-e-${run}`, "販売終了", "short", [t1], { saleStarts: new Date(base - 2000), saleEnd: new Date(base - 1000) });
  await product(P.future, `it-f-${run}`, "予約前", "short", [t1], { saleStarts: new Date(Date.now() + 86_400_000) });
  await product(P.draft, `it-g-${run}`, "下書き", "short", [t1], { status: "draft", publishedAt: null });
});

const get = (path: string, token?: string) =>
  new Request(`https://api.test${path}`, token ? { headers: { authorization: `Bearer ${token}` } } : {});

async function catalog(qs: string) {
  const res = await listCatalog(makeDeps().deps)(get(`/v1/catalog?${qs}`));
  return { status: res.status, body: await res.json(), res };
}

describe("GET /v1/catalog", () => {
  it("lists only published, on-sale products of the cast, newest first, without media URLs", async () => {
    const { status, body, res } = await catalog(`cast=${castSlug}`);
    expect(status).toBe(200);
    expect(body.items.map((i: { id: string }) => i.id)).toEqual([P.c, P.b, P.a]);
    expect(body.nextCursor).toBeNull();
    const b = body.items[1];
    expect(b).toMatchObject({ kind: "short", trackCount: 1, durationMs: 600_000, tags: ["耳かき"], webPriceJpy: 480 });
    expect(b.artworkUrl).toBeNull(); // artwork not approved yet
    expect(body.items[2].artworkUrl).toMatch(/^https:\/\/art\.test\//);
    expect(JSON.stringify(body)).not.toMatch(/delivery|previews\//);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });

  it("pages with an opaque cursor and rejects tampered or foreign cursors", async () => {
    const p1 = await catalog(`cast=${castSlug}&limit=2`);
    expect(p1.body.items).toHaveLength(2);
    expect(p1.body.nextCursor).toEqual(expect.any(String));
    const p2 = await catalog(`cast=${castSlug}&limit=2&cursor=${p1.body.nextCursor}`);
    expect(p2.body.items.map((i: { id: string }) => i.id)).toEqual([P.a]);
    expect(p2.body.nextCursor).toBeNull();
    expect((await catalog(`cursor=${p1.body.nextCursor}x!`)).status).toBe(400);
    const lib = Buffer.from(JSON.stringify(["library:purchased", new Date().toISOString(), randomUUID()])).toString("base64url");
    expect((await catalog(`cursor=${lib}`)).status).toBe(400);
  });

  it("filters by kind, tags, duration and text; LIKE wildcards are literal", async () => {
    const ids = async (qs: string) => (await catalog(`cast=${castSlug}&${qs}`)).body.items.map((i: { id: string }) => i.id);
    expect(await ids("kind=sleep")).toEqual([P.c]);
    expect(await ids(`tags=${encodeURIComponent(`${tagUnique},睡眠`)}`)).toEqual([P.c, P.a]);
    expect(await ids("duration=gt60")).toEqual([P.c]);
    expect(await ids("duration=lte15")).toEqual([P.b, P.a]);
    expect(await ids(`q=${encodeURIComponent("100%")}`)).toEqual([P.b]);
    expect(await ids(`q=${encodeURIComponent("%")}`)).toEqual([P.b]); // not "match everything"
    expect(await ids(`q=${encodeURIComponent(tagUnique)}`)).toEqual([P.a]); // exact tag match
    expect(await ids(`q=${encodeURIComponent(`ITキャスト${run}`)}`)).toHaveLength(3); // cast name
  });

  it("rejects unknown parameters and out-of-range limits", async () => {
    expect((await catalog("limit=500")).status).toBe(400);
    expect((await catalog("kind=adult")).status).toBe(400);
    expect((await catalog("price=0")).status).toBe(400);
  });

  it("seed catalog is browsable as a guest (T01)", async () => {
    const { body } = await catalog("cast=test-cast-02");
    expect(body.items).toHaveLength(6);
    expect(body.items.filter((i: { kind: string }) => i.kind === "story")[0]).toMatchObject({ trackCount: 5, durationMs: 3_000_000 });
  });
});

describe("casts", () => {
  it("GET /v1/casts lists published casts; unapproved images are hidden", async () => {
    const res = await listCasts(makeDeps().deps)(get("/v1/casts"));
    const body = await res.json();
    const mine = body.items.find((c: { slug: string }) => c.slug === castSlug);
    // Same rule as the catalog (product_on_sale): A, B, C. Not the delisted, ended, future or draft ones.
    expect(mine).toEqual({ slug: castSlug, name: `ITキャスト${run}`, imageUrl: null, productCount: 3 });
    // Once approved, the same image is shown.
    await db.query("update casts set image_approved = true where id = $1", [castId]);
    try {
      const again = await (await listCasts(makeDeps().deps)(get("/v1/casts"))).json();
      expect(again.items.find((c: { slug: string }) => c.slug === castSlug).imageUrl).toBe("https://img.test/x.png");
    } finally {
      await db.query("update casts set image_approved = false where id = $1", [castId]);
    }
  });

  it("GET /v1/casts/:slug returns profile and on-sale products; follow state needs a token", async () => {
    const { deps } = makeDeps();
    const guest = await (await getCast(deps)(get("/x"), castSlug)).json();
    expect(guest.products.map((p: { id: string }) => p.id)).toEqual([P.c, P.b, P.a]);
    expect(guest.following).toBe(false);
    expect((await getCast(deps)(get("/x"), "no-such-cast")).status).toBe(404);
    expect((await getCast(deps)(get("/x"), "../etc")).status).toBe(404);
    const u = await newUser();
    const t = await tokenFor(u);
    await putFollow(deps)(new Request("https://api.test/x", { method: "PUT", headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: "{}" }), castId);
    expect((await (await getCast(deps)(get("/x", t), castSlug)).json()).following).toBe(true);
  });
});

describe("product detail by slug (W01)", () => {
  it("resolves slug and id to the same product; unpublished is 404", async () => {
    const { deps } = makeDeps();
    const bySlug = await (await getProduct(deps)(get("/x"), "story-2")).json();
    expect(bySlug.id).toBe(SEED.story(2));
    // Seed artwork is unset until approved images exist (placeholder art is drawn by the clients).
    expect(bySlug.artworkUrl).toBeNull();
    expect((await getProduct(deps)(get("/x"), `it-g-${run}`)).status).toBe(404);
    expect((await getProduct(deps)(get("/x"), "Bad Slug")).status).toBe(404);
  });
});

describe("follows (F01)", () => {
  const put = (t: string, id: string, body: unknown) =>
    new Request("https://api.test/x", { method: "PUT", headers: { authorization: `Bearer ${t}`, "content-type": "application/json" }, body: JSON.stringify(body) });

  it("requires auth, upserts idempotently, deletes with 204, and isolates users", async () => {
    const { deps } = makeDeps();
    expect((await listFollows(deps)(get("/v1/follows"))).status).toBe(401);
    const [u1, u2] = [await newUser(), await newUser()];
    const [t1, t2] = [await tokenFor(u1), await tokenFor(u2)];
    expect((await putFollow(deps)(put(t1, castId, { notify: true }), castId)).status).toBe(200);
    expect((await putFollow(deps)(put(t1, castId, { notify: false }), castId)).status).toBe(200);
    const list = await (await listFollows(deps)(get("/v1/follows", t1))).json();
    expect(list.items).toEqual([{ castId, slug: castSlug, name: `ITキャスト${run}`, imageUrl: null, notify: false }]);
    expect((await (await listFollows(deps)(get("/v1/follows", t2))).json()).items).toEqual([]);
    expect((await putFollow(deps)(put(t1, randomUUID(), {}), randomUUID())).status).toBe(404);
    expect((await putFollow(deps)(put(t1, castId, { notify: true, userId: u2 }), castId)).status).toBe(400);
    const del = () => deleteFollow(deps)(new Request("https://api.test/x", { method: "DELETE", headers: { authorization: `Bearer ${t1}` } }), castId);
    expect((await del()).status).toBe(204);
    expect((await del()).status).toBe(204);
    expect((await (await listFollows(deps)(get("/v1/follows", t1))).json()).items).toEqual([]);
  });
});

describe("GET /v1/library (L01)", () => {
  async function grant(user: string, slug: string, tx: string) {
    await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,480,'JPY',now())", [user, SEED.sku(slug), tx]);
  }

  it("lists granted tracks once, with status and progress, never a media URL; other users see nothing (T11/T21)", async () => {
    const { deps } = makeDeps();
    const u = await newUser();
    await grant(u, "short-2-1", `lib-${u}-1`);
    await grant(u, "story-2", `lib-${u}-2`); // includes 2-1 again: still one row
    await db.query("select save_progress($1,$2,$3,'sandbox')", [u, SEED.track(2, 3), 90_000]);
    const res = await getLibrary(deps)(get("/v1/library", await tokenFor(u)));
    const body = await res.json();
    expect(body.items).toHaveLength(5);
    expect(new Set(body.items.map((i: { trackId: string }) => i.trackId)).size).toBe(5);
    expect(body.items.every((i: { grant: string; assetVersion: number }) => i.grant === "active" && i.assetVersion === 1)).toBe(true);
    expect(body.items.find((i: { trackId: string }) => i.trackId === SEED.track(2, 3)).positionMs).toBe(90_000);
    expect(JSON.stringify(body)).not.toMatch(/https:\/\/media|delivery\/|\/m\//);

    const played = await (await getLibrary(deps)(get("/v1/library?sort=played&limit=1", await tokenFor(u)))).json();
    expect(played.items[0].trackId).toBe(SEED.track(2, 3));
    expect((await getLibrary(deps)(get(`/v1/library?cursor=${played.nextCursor}`, await tokenFor(u)))).status).toBe(400); // sort mismatch

    const other = await newUser();
    expect((await (await getLibrary(deps)(get("/v1/library", await tokenFor(other)))).json()).items).toEqual([]);
    expect((await getLibrary(deps)(get("/v1/library"))).status).toBe(401);
  });

  it("T07/T20: refunding the set keeps the single; fully refunded tracks show as revoked without an asset", async () => {
    const { deps } = makeDeps();
    const u = await newUser();
    await grant(u, "short-4-2", `lib-r-${u}-1`);
    await grant(u, "story-4", `lib-r-${u}-2`);
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','test refund')", [`lib-r-${u}-2`]);
    const body = await (await getLibrary(deps)(get("/v1/library?limit=50", await tokenFor(u)))).json();
    const byTrack = Object.fromEntries(body.items.map((i: { trackId: string }) => [i.trackId, i]));
    expect(byTrack[SEED.track(4, 2)]).toMatchObject({ grant: "active", assetVersion: 1 });
    expect(byTrack[SEED.track(4, 1)]).toMatchObject({ grant: "revoked", assetVersion: null });
  });

  it("production tokens do not see sandbox purchases (T25)", async () => {
    const u = await newUser();
    await grant(u, "short-2-2", `lib-env-${u}`);
    const prod = makeDeps({ environment: "production" }).deps;
    expect((await (await getLibrary(prod)(get("/v1/library", await tokenFor(u)))).json()).items).toEqual([]);
  });
});
