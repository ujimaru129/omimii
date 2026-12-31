import {
  type Chapter,
  type LibraryItem,
  PlaylistAdd,
  PlaylistCreate,
  type PlaylistDetail,
  type PlaylistSummary,
  PlaylistUpdate,
} from "@mimii/domain";
import { z } from "zod";
import type { ApiDeps } from "./api";
import { requireUser } from "./auth";
import type { Db } from "./db";
import { AppError } from "./errors";
import { handle, json, readJson, type Handler } from "./http";
import { rateLimit } from "./ratelimit";

/**
 * Playlists (Phase2 P2-2, ADR-0016). All routes need a signed-in user and only ever touch that user's
 * rows: another user's playlist id answers 404, never 403, so ids cannot be probed. Writes go through
 * playlist_save / playlist_add, which check the entitlement of every track that is new to the list.
 * Behind FEATURE_PLAYLISTS: while off every route answers 404 with reason `feature_disabled`, which
 * the apps read as "hide the playlist entry points".
 */
export type PlaylistDeps = Pick<ApiDeps, "db" | "log" | "verifyJwt" | "environment" | "playlistsEnabled">;

const uuid = z.uuid();

function enabled(deps: PlaylistDeps) {
  if (!deps.playlistsEnabled) throw new AppError("not_found", "playlists are not enabled", undefined, "feature_disabled");
}

function playlistId(id: string): string {
  if (!uuid.safeParse(id).success) throw new AppError("not_found", "playlist not found");
  return id;
}

// One row per playlist item with the same grant/asset rules as the library (catalog.ts LIBRARY_SQL):
// active while any grant of the track is active in this billing environment; the asset version is only
// reported for active, unblocked tracks with QC-passed private audio. Never a media URL.
const ITEMS_SQL = `
  select i.playlist_id, i.position, i.added_at,
         t.id as track_id, t.title, c.slug as cast_slug, c.name as cast_name, t.duration_ms, t.chapters,
         case when t.artwork_approved then t.artwork_url end as artwork_url,
         case when t.artwork_approved then t.art_color end as art_color,
         case when coalesce(g.active, false) and not t.playback_blocked then
           (select max(a.version) from public.assets a
             where a.track_id = t.id and a.kind = 'delivery' and a.bucket = 'private' and a.state = 'ready' and a.qc_passed)
         end as asset_version,
         case when not coalesce(g.active, false) then 'revoked' when t.playback_blocked then 'blocked' else 'active' end as grant_state,
         coalesce(g.purchased_at, i.added_at) as purchased_at,
         pp.position_ms, pp.updated_at as last_played_at
    from public.playlist_items i
    join public.playlists pl on pl.id = i.playlist_id and pl.user_id = $1
    join public.tracks t on t.id = i.track_id
    join public.casts c on c.id = t.cast_id
    left join lateral (
      select bool_or(g.revoked_at is null and o.state in ('paid','partially_refunded')) as active, min(g.granted_at) as purchased_at
        from public.purchase_grants g join public.orders o on o.id = g.order_id
       where g.user_id = $1 and g.track_id = t.id and o.environment = $2
    ) g on true
    left join public.playback_progress pp on pp.user_id = $1 and pp.track_id = t.id`;

interface ItemRow {
  playlist_id: string;
  position: number;
  track_id: string;
  title: string;
  cast_slug: string;
  cast_name: string;
  duration_ms: number;
  chapters: Chapter[] | null;
  artwork_url: string | null;
  art_color: string | null;
  asset_version: number | null;
  grant_state: LibraryItem["grant"];
  purchased_at: Date;
  position_ms: number | null;
  last_played_at: Date | null;
}

interface PlaylistRow {
  id: string;
  name: string;
  version: number;
  updated_at: Date;
}

const toItem = (x: ItemRow): LibraryItem => ({
  trackId: x.track_id,
  title: x.title,
  cast: { slug: x.cast_slug, name: x.cast_name },
  durationMs: x.duration_ms,
  artworkUrl: x.artwork_url,
  artColor: x.art_color,
  assetVersion: x.asset_version,
  positionMs: x.position_ms,
  chapters: x.chapters ?? null,
  grant: x.grant_state,
  purchasedAt: x.purchased_at.toISOString(),
  lastPlayedAt: x.last_played_at?.toISOString() ?? null,
});

function summarize(p: PlaylistRow, items: LibraryItem[]): PlaylistSummary {
  return {
    id: p.id,
    name: p.name,
    version: p.version,
    trackCount: items.length,
    playableCount: items.filter((i) => i.grant === "active" && i.assetVersion !== null).length,
    durationMs: items.reduce((s, i) => s + i.durationMs, 0),
    artworkUrls: items.map((i) => i.artworkUrl).filter((u): u is string => !!u).slice(0, 4),
    updatedAt: p.updated_at.toISOString(),
  };
}

export async function loadPlaylists(db: Db, userId: string, environment: string): Promise<PlaylistSummary[]> {
  const [pl, it] = await Promise.all([
    db.query<PlaylistRow>("select id, name, version, updated_at from public.playlists where user_id = $1 order by updated_at desc, id", [userId]),
    db.query<ItemRow>(`${ITEMS_SQL} order by i.playlist_id, i.position`, [userId, environment]),
  ]);
  const byList = new Map<string, LibraryItem[]>();
  for (const r of it.rows) byList.set(r.playlist_id, [...(byList.get(r.playlist_id) ?? []), toItem(r)]);
  return pl.rows.map((p) => summarize(p, byList.get(p.id) ?? []));
}

export async function loadPlaylist(db: Db, userId: string, environment: string, id: string): Promise<PlaylistDetail | null> {
  const p = await db.query<PlaylistRow>("select id, name, version, updated_at from public.playlists where id = $1 and user_id = $2", [id, userId]);
  const row = p.rows[0];
  if (!row) return null;
  const it = await db.query<ItemRow>(`${ITEMS_SQL} where i.playlist_id = $3 order by i.position`, [userId, environment, id]);
  const items = it.rows.map(toItem);
  return { ...summarize(row, items), items };
}

async function detailOr404(deps: PlaylistDeps, userId: string, id: string): Promise<PlaylistDetail> {
  const d = await loadPlaylist(deps.db, userId, deps.environment, id);
  if (!d) throw new AppError("not_found", "playlist not found");
  return d;
}

/** GET /v1/playlists — the caller's playlists, most recently changed first. */
export function listPlaylists(deps: PlaylistDeps): Handler {
  return handle(async (req) => {
    enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    return json({ items: await loadPlaylists(deps.db, user.id, deps.environment) });
  }, deps.log);
}

/** POST /v1/playlists {name, trackIds?} — 201 with the new playlist. */
export function createPlaylist(deps: PlaylistDeps): Handler {
  return handle(async (req) => {
    enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    await rateLimit(deps.db, "playlistWrite", user.id);
    const body = await readJson(req, PlaylistCreate);
    const r = await deps.db.query<{ saved_id: string }>("select saved_id from public.playlist_save($1, null, $2, $3::uuid[], null, $4)", [
      user.id, body.name, body.trackIds, deps.environment,
    ]);
    const id = r.rows[0]?.saved_id;
    if (!id) throw new AppError("internal", "playlist not created");
    return json(await detailOr404(deps, user.id, id), 201);
  }, deps.log);
}

/** GET /v1/playlists/:id */
export function getPlaylist(deps: PlaylistDeps): (req: Request, id: string) => Promise<Response> {
  return (req, id) =>
    handle(async () => {
      enabled(deps);
      const user = await requireUser(req, deps.verifyJwt);
      return json(await detailOr404(deps, user.id, playlistId(id)));
    }, deps.log)(req);
}

/** PUT /v1/playlists/:id {name, trackIds, expectedVersion} — rename / reorder / remove in one write. */
export function updatePlaylist(deps: PlaylistDeps): (req: Request, id: string) => Promise<Response> {
  return (req, id) =>
    handle(async () => {
      enabled(deps);
      const user = await requireUser(req, deps.verifyJwt);
      const pid = playlistId(id);
      await rateLimit(deps.db, "playlistWrite", user.id);
      const body = await readJson(req, PlaylistUpdate);
      await deps.db.query("select * from public.playlist_save($1, $2, $3, $4::uuid[], $5, $6)", [
        user.id, pid, body.name, body.trackIds, body.expectedVersion, deps.environment,
      ]);
      return json(await detailOr404(deps, user.id, pid));
    }, deps.log)(req);
}

/** POST /v1/playlists/:id/items {trackId} — append (no-op when already there). */
export function addPlaylistItem(deps: PlaylistDeps): (req: Request, id: string) => Promise<Response> {
  return (req, id) =>
    handle(async () => {
      enabled(deps);
      const user = await requireUser(req, deps.verifyJwt);
      const pid = playlistId(id);
      await rateLimit(deps.db, "playlistWrite", user.id);
      const body = await readJson(req, PlaylistAdd);
      await deps.db.query("select * from public.playlist_add($1, $2, $3, $4)", [user.id, pid, body.trackId, deps.environment]);
      return json(await detailOr404(deps, user.id, pid));
    }, deps.log)(req);
}

/** DELETE /v1/playlists/:id — 204 whether or not it existed (same as unfollow). */
export function deletePlaylist(deps: PlaylistDeps): (req: Request, id: string) => Promise<Response> {
  return (req, id) =>
    handle(async () => {
      enabled(deps);
      const user = await requireUser(req, deps.verifyJwt);
      if (uuid.safeParse(id).success) await deps.db.query("delete from public.playlists where id = $1 and user_id = $2", [id, user.id]);
      return new Response(null, { status: 204, headers: { "cache-control": "private, no-store" } });
    }, deps.log)(req);
}
