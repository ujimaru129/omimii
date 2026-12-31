import { randomUUID } from "node:crypto";
import { contrastRatio } from "@mimii/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { createPlaylist, getLibrary, getPlaylist, listCatalog, loadCast, loadProduct } from "../src/index";
import { db, makeDeps, newUser, tokenFor } from "./helpers";

// Artwork colour (ADR-0048 §2): computed by the media worker (jobs/transcode, tested there with real
// images), stored in tracks.art_color, returned as `artColor` wherever the artwork URL is returned.

const run = randomUUID().slice(0, 8);
const castId = randomUUID();
const castSlug = `art-cast-${run}`;
const { deps } = makeDeps();
const COLOR = "#2F4A6B";
const artUrl = (track: string) => `https://public.test/artwork/tracks/${track}/${randomUUID()}.png`;

async function track(url: string | null, approved: boolean) {
  const id = randomUUID();
  await db.query(
    `insert into tracks(id, cast_id, title, duration_ms, tags, artwork_url, artwork_approved, status)
     values ($1,$2,'色のテスト',600000,'{}',$3,$4,'published')`,
    [id, castId, url, approved],
  );
  return id;
}
async function product(slug: string, tracks: string[]) {
  const id = randomUUID();
  await db.query(
    `insert into products(id, slug, title, cast_id, kind, price_jpy, status, published_at) values ($1,$2,'色の作品',$3,'short',480,'draft',now())`,
    [id, slug, castId],
  );
  for (const [i, t] of tracks.entries()) await db.query("insert into product_tracks values ($1,$2,$3)", [id, t, i + 1]);
  await db.query("insert into skus(product_id, provider, external_id, environment, active) values ($1,'apple',$2,'any',true)", [id, `jp.example.art.${slug.replace(/-/g, "_")}`]);
  await db.query("update products set status = 'published' where id = $1", [id]);
  return id;
}
const setColor = async (trackId: string, url: string | null, color: string | null) =>
  (await db.query<{ ok: boolean }>("select set_track_art_color($1,$2,$3) as ok", [trackId, url, color])).rows[0]!.ok;
const urlOf = async (trackId: string) => (await db.query<{ u: string }>("select artwork_url as u from tracks where id = $1", [trackId])).rows[0]!.u;

let colored: string;
let unapproved: string;
let P: { colored: string; unapproved: string; none: string };

beforeAll(async () => {
  await db.query("insert into casts(id, slug, name, image_approved, published) values ($1,$2,'色テスト用キャスト',true,true)", [castId, castSlug]);
  await db.query("insert into cast_contracts(cast_id, adult_verified, starts_at, terms_ref) values ($1, true, '2025-01-01', 'IT')", [castId]);
  colored = await track(null, false);
  await db.query("update tracks set artwork_url = $2, artwork_approved = true where id = $1", [colored, artUrl(colored)]);
  expect(await setColor(colored, await urlOf(colored), COLOR)).toBe(true);
  unapproved = await track(null, false);
  await db.query("update tracks set artwork_url = $2 where id = $1", [unapproved, artUrl(unapproved)]);
  expect(await setColor(unapproved, await urlOf(unapproved), "#101010")).toBe(true);
  const none = await track(null, false);
  P = {
    colored: await product(`art-a-${run}`, [colored]),
    unapproved: await product(`art-b-${run}`, [unapproved]),
    none: await product(`art-c-${run}`, [none]),
  };
});

describe("artColor in the catalog payloads", () => {
  it("catalog list, cast page and product page return the colour of the approved artwork, null otherwise", async () => {
    const res = await listCatalog(deps)(new Request(`https://api.test/v1/catalog?cast=${castSlug}`));
    const items = (await res.json()).items as { id: string; artColor: string | null; artworkUrl: string | null }[];
    const by = Object.fromEntries(items.map((i) => [i.id, i]));
    expect(by[P.colored]).toMatchObject({ artColor: COLOR, artworkUrl: expect.stringContaining("/artwork/tracks/") });
    expect(by[P.unapproved]).toMatchObject({ artColor: null, artworkUrl: null }); // not shown before review
    expect(by[P.none]).toMatchObject({ artColor: null, artworkUrl: null });
    expect(Object.keys(by[P.none]!)).toContain("artColor"); // always present (null), never missing

    const cast = await loadCast(db, castSlug, null);
    expect(cast?.products.find((p) => p.id === P.colored)?.artColor).toBe(COLOR);
    expect((await loadProduct(deps, P.colored, null))?.artColor).toBe(COLOR);
    expect((await loadProduct(deps, P.unapproved, null))?.artColor).toBeNull();
    expect((await loadProduct(deps, P.none, null))?.artColor).toBeNull();
  });

  it("library and playlist items carry the colour too", async () => {
    const u = await newUser();
    const r = await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,480,'JPY',now())", [u, `jp.example.art.art_a_${run}`, `art-${u}`]);
    expect(r.rows[0].outcome).toBe("granted");
    const token = await tokenFor(u);
    const lib = await (await getLibrary(deps)(new Request("https://api.test/v1/library", { headers: { authorization: `Bearer ${token}` } }))).json();
    expect(lib.items).toEqual([expect.objectContaining({ trackId: colored, artColor: COLOR })]);

    const pd = { ...deps, playlistsEnabled: true };
    const created = await createPlaylist(pd)(new Request("https://api.test/v1/playlists", {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ name: "色", trackIds: [colored] }),
    }));
    expect(created.status).toBe(201);
    const id = (await created.json()).id as string;
    const pl = await (await getPlaylist(pd)(new Request(`https://api.test/v1/playlists/${id}`, { headers: { authorization: `Bearer ${token}` } }), id)).json();
    expect(pl.items).toEqual([expect.objectContaining({ trackId: colored, artColor: COLOR })]);
  });
});

describe("tracks.art_color storage rules", () => {
  it("a new artwork clears the colour; a result for an old artwork is not stored; only #RRGGBB", async () => {
    const t = await track(null, false);
    const first = artUrl(t);
    await db.query("update tracks set artwork_url = $2 where id = $1", [t, first]);
    expect(await setColor(t, first, "#334455")).toBe(true);
    const second = artUrl(t);
    await db.query("update tracks set artwork_url = $2, artwork_approved = false where id = $1", [t, second]);
    const row = async () => (await db.query("select art_color, art_color_source from tracks where id = $1", [t])).rows[0];
    expect(await row()).toEqual({ art_color: null, art_color_source: null });
    expect(await setColor(t, first, "#334455")).toBe(false); // computed from the replaced image
    expect(await row()).toEqual({ art_color: null, art_color_source: null });
    // An unreadable image is recorded without a colour (the worker does not retry it).
    expect(await setColor(t, second, null)).toBe(true);
    expect(await row()).toEqual({ art_color: null, art_color_source: second });
    await expect(setColor(t, second, "#abcdef")).rejects.toThrow(/#RRGGBB/);
    await expect(setColor(t, second, "red")).rejects.toThrow(/#RRGGBB/);
    await expect(db.query("update tracks set art_color = '#12345' where id = $1", [t])).rejects.toThrow(/check/);
    // Changing other columns keeps the colour.
    expect(await setColor(t, second, "#0A0B0C")).toBe(true);
    await db.query("update tracks set title = 'x', artwork_approved = true where id = $1", [t]);
    expect((await row()).art_color).toBe("#0A0B0C");
    expect(contrastRatio("#0A0B0C", "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });

  it("the new columns and functions are not reachable by anon / authenticated", async () => {
    const r = await db.query<{ n: number }>(
      `select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace, (values ('anon'), ('authenticated'), ('public')) r(role)
        where n.nspname = 'public' and p.proname in ('set_track_art_color','set_photo_art_color','tracks_art_color_reset','finish_media_job','finish_media_job_shop')
          and r.role <> 'public' and has_function_privilege(r.role, p.oid, 'EXECUTE')`,
    );
    expect(r.rows[0]!.n).toBe(0);
    for (const role of ["anon", "authenticated"]) {
      for (const [table, column] of [["tracks", "art_color"], ["photos", "art_color"], ["tracks", "art_color_source"]]) {
        const c = await db.query<{ ok: boolean }>("select has_column_privilege($1, $2, $3, 'SELECT') as ok", [role, `public.${table}`, column]);
        expect(c.rows[0]!.ok).toBe(false);
      }
    }
  });
});
