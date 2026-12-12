import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  addPlaylistItem,
  createPlaylist,
  deleteAccount,
  deletePlaylist,
  getPlaylist,
  listPlaylists,
  updatePlaylist,
} from "../src/index";
import { activeTracks, db, makeDeps, newUser, SEED, tokenFor } from "./helpers";

// Phase2 P2-2 playlists (ADR-0016): a view over the library that never grants anything.
const { deps: base } = makeDeps();
const deps = { ...base, playlistsEnabled: true };

async function buy(user: string, slug: string) {
  await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,480,'JPY',now())", [user, SEED.sku(slug), `tx-pl-${user}-${slug}`]);
}

async function req(method: string, user: string | null, body?: unknown): Promise<Request> {
  return new Request("https://api.test/v1/playlists", {
    method,
    headers: { ...(user ? { authorization: `Bearer ${await tokenFor(user)}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

async function call(res: Promise<Response>) {
  const r = await res;
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
}

const T = (c: number, n: number) => SEED.track(c, n);

describe("playlists (P2-2)", () => {
  it("is hidden while FEATURE_PLAYLISTS is off and needs a signed-in user", async () => {
    const u = await newUser();
    const off = { ...base, playlistsEnabled: false };
    const r = await call(listPlaylists(off)(await req("GET", u)));
    expect(r.status).toBe(404);
    expect(r.body.error.reason).toBe("feature_disabled");
    expect((await call(createPlaylist(off)(await req("POST", u, { name: "x" })))).status).toBe(404);
    expect((await call(listPlaylists(deps)(await req("GET", null)))).status).toBe(401);
  });

  it("creates from owned tracks only, in the given order, without media URLs", async () => {
    const u = await newUser();
    await buy(u, "short-1-1");
    await buy(u, "short-2-1");
    const before = await activeTracks(u);

    // A track the user does not own: refused, and nothing is created (no partial playlist).
    const bad = await call(createPlaylist(deps)(await req("POST", u, { name: "寝る前", trackIds: [T(2, 1), T(3, 1)] })));
    expect(bad.status).toBe(403);
    expect((await db.query("select count(*)::int n from playlists where user_id = $1", [u])).rows[0].n).toBe(0);

    const ok = await call(createPlaylist(deps)(await req("POST", u, { name: "  寝る前  ", trackIds: [T(2, 1), T(1, 1)] })));
    expect(ok.status).toBe(201);
    expect(ok.body).toMatchObject({ name: "寝る前", version: 1, trackCount: 2, playableCount: 2, durationMs: 1_200_000 });
    expect(ok.body.items.map((i: { trackId: string }) => i.trackId)).toEqual([T(2, 1), T(1, 1)]);
    expect(ok.body.items[0]).toMatchObject({ grant: "active", assetVersion: 1 });
    expect(JSON.stringify(ok.body)).not.toMatch(/delivery\/|https?:\/\/media/);
    // Playlists never create or change entitlements.
    expect(await activeTracks(u)).toEqual(before);

    const list = await call(listPlaylists(deps)(await req("GET", u)));
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0]).toMatchObject({ id: ok.body.id, trackCount: 2, playableCount: 2 });
    expect(list.body.items[0].items).toBeUndefined();
  });

  it("validates names and track lists", async () => {
    const u = await newUser();
    await buy(u, "short-1-1");
    for (const body of [
      { name: "" },
      { name: "あ".repeat(41) },
      { name: "改行\nあり" },
      { name: "x", trackIds: [T(1, 1), T(1, 1)] },
      { name: "x", trackIds: Array.from({ length: 201 }, () => randomUUID()) },
      { name: "x", userId: u },
    ]) {
      expect((await call(createPlaylist(deps)(await req("POST", u, body)))).status, JSON.stringify(body).slice(0, 60)).toBe(400);
    }
  });

  it("reorders, renames and removes under optimistic locking; add is idempotent", async () => {
    const u = await newUser();
    for (const s of ["short-1-1", "short-1-2", "short-1-3"]) await buy(u, s);
    const c = await call(createPlaylist(deps)(await req("POST", u, { name: "A", trackIds: [T(1, 1), T(1, 2)] })));
    const id = c.body.id;

    const added = await call(addPlaylistItem(deps)(await req("POST", u, { trackId: T(1, 3) }), id));
    expect(added.status).toBe(200);
    expect(added.body.version).toBe(2);
    expect(added.body.items.map((i: { trackId: string }) => i.trackId)).toEqual([T(1, 1), T(1, 2), T(1, 3)]);
    const again = await call(addPlaylistItem(deps)(await req("POST", u, { trackId: T(1, 3) }), id));
    expect(again.body).toMatchObject({ version: 2, trackCount: 3 });
    expect((await call(addPlaylistItem(deps)(await req("POST", u, { trackId: T(4, 2) }), id))).status).toBe(403);

    const put = await call(updatePlaylist(deps)(await req("PUT", u, { name: "B", trackIds: [T(1, 3), T(1, 1)], expectedVersion: 2 }), id));
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ name: "B", version: 3, trackCount: 2 });
    expect(put.body.items.map((i: { trackId: string }) => i.trackId)).toEqual([T(1, 3), T(1, 1)]);

    // A stale client (another device edited first) gets 409 and nothing changes.
    const stale = await call(updatePlaylist(deps)(await req("PUT", u, { name: "C", trackIds: [], expectedVersion: 2 }), id));
    expect(stale.status).toBe(409);
    expect(stale.body.error.reason).toBe("version_conflict");
    expect((await call(getPlaylist(deps)(await req("GET", u), id))).body).toMatchObject({ name: "B", version: 3, trackCount: 2 });

    // Emptying is allowed; deleting is idempotent.
    expect((await call(updatePlaylist(deps)(await req("PUT", u, { name: "B", trackIds: [], expectedVersion: 3 }), id))).body.trackCount).toBe(0);
    expect((await call(deletePlaylist(deps)(await req("DELETE", u), id))).status).toBe(204);
    expect((await call(deletePlaylist(deps)(await req("DELETE", u), id))).status).toBe(204);
    expect((await call(getPlaylist(deps)(await req("GET", u), id))).status).toBe(404);
  });

  it("another user's playlist is 404 for every route and cannot be deleted", async () => {
    const owner = await newUser();
    const other = await newUser();
    await buy(owner, "short-2-2");
    await buy(other, "short-2-2");
    const id = (await call(createPlaylist(deps)(await req("POST", owner, { name: "mine", trackIds: [T(2, 2)] })))).body.id;
    expect((await call(getPlaylist(deps)(await req("GET", other), id))).status).toBe(404);
    expect((await call(updatePlaylist(deps)(await req("PUT", other, { name: "x", trackIds: [], expectedVersion: 1 }), id))).status).toBe(404);
    expect((await call(addPlaylistItem(deps)(await req("POST", other, { trackId: T(2, 2) }), id))).status).toBe(404);
    expect((await call(deletePlaylist(deps)(await req("DELETE", other), id))).status).toBe(204);
    expect((await call(getPlaylist(deps)(await req("GET", owner), id))).body.trackCount).toBe(1);
    expect((await call(getPlaylist(deps)(await req("GET", owner), "not-a-uuid"))).status).toBe(404);
    expect((await call(listPlaylists(deps)(await req("GET", other)))).body.items).toEqual([]);
  });

  it("a refunded track stays listed but is not playable, and the refund is never revived", async () => {
    const u = await newUser();
    await buy(u, "short-3-1");
    await buy(u, "short-3-2");
    const c = await call(createPlaylist(deps)(await req("POST", u, { name: "R", trackIds: [T(3, 1), T(3, 2)] })));
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','test refund')", [`tx-pl-${u}-short-3-1`]);
    // Duplicate refund event: still refunded, nothing changes.
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','test refund')", [`tx-pl-${u}-short-3-1`]);

    const d = await call(getPlaylist(deps)(await req("GET", u), c.body.id));
    expect(d.body).toMatchObject({ trackCount: 2, playableCount: 1 });
    expect(d.body.items[0]).toMatchObject({ trackId: T(3, 1), grant: "revoked", assetVersion: null });

    // Reordering with the refunded track still in the list works…
    const put = await call(updatePlaylist(deps)(await req("PUT", u, { name: "R", trackIds: [T(3, 2), T(3, 1)], expectedVersion: 1 }), c.body.id));
    expect(put.status).toBe(200);
    expect(put.body.items[1]).toMatchObject({ trackId: T(3, 1), grant: "revoked" });
    // …but it cannot be added to another playlist, and no grant comes back.
    const other = await call(createPlaylist(deps)(await req("POST", u, { name: "S", trackIds: [T(3, 1)] })));
    expect(other.status).toBe(403);
    const removed = await call(updatePlaylist(deps)(await req("PUT", u, { name: "R", trackIds: [T(3, 2)], expectedVersion: 2 }), c.body.id));
    expect(removed.status).toBe(200);
    const readd = await call(updatePlaylist(deps)(await req("PUT", u, { name: "R", trackIds: [T(3, 2), T(3, 1)], expectedVersion: 3 }), c.body.id));
    expect(readd.status).toBe(403);
    expect(await activeTracks(u)).toEqual([T(3, 2)]);
  });

  it("limits playlists per user to 20 and tracks per playlist to 200", async () => {
    const u = await newUser();
    for (let i = 0; i < 20; i++) expect((await call(createPlaylist(deps)(await req("POST", u, { name: `P${i}` })))).status).toBe(201);
    const over = await call(createPlaylist(deps)(await req("POST", u, { name: "P20" })));
    expect(over.status).toBe(409);
    expect(over.body.error.reason).toBe("playlist_limit");

    // 200 tracks per playlist: the API schema refuses 201 (see "validates"), and the database caps it
    // structurally — positions are 0..199 and unique, so a 201st row cannot exist.
    const id = (await db.query("select id from playlists where user_id = $1 limit 1", [u])).rows[0].id;
    await expect(db.query("insert into playlist_items(playlist_id, track_id, position) values ($1, $2, 200)", [id, T(5, 4)])).rejects.toThrow(/check/);
  });

  it("the database refuses malformed names and a duplicate position at commit", async () => {
    const u = await newUser();
    await expect(db.query("insert into playlists(user_id, name) values ($1, ' x')", [u])).rejects.toThrow(/check/);
    await expect(db.query("insert into playlists(user_id, name) values ($1, E'a\\tb')", [u])).rejects.toThrow(/check/);
    const id = (await db.query("insert into playlists(user_id, name) values ($1, 'ok') returning id", [u])).rows[0].id;
    await expect(
      db.query("insert into playlist_items(playlist_id, track_id, position) values ($1, $2, 0), ($1, $3, 0)", [id, T(1, 1), T(1, 2)]),
    ).rejects.toThrow(/playlist_items_position_key/);
  });

  it("account deletion removes playlists (T26)", async () => {
    const u = await newUser();
    await buy(u, "short-4-3");
    await call(createPlaylist(deps)(await req("POST", u, { name: "消える", trackIds: [T(4, 3)] })));
    const del = new Request("https://api.test/v1/account", { method: "DELETE", headers: { authorization: `Bearer ${await tokenFor(u)}` } });
    expect((await deleteAccount(deps)(del)).status).toBe(202);
    expect((await db.query("select count(*)::int n from playlists where user_id = $1", [u])).rows[0].n).toBe(0);
  });
});
