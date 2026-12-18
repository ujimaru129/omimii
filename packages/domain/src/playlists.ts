import { z } from "zod";
import { LibraryItem } from "./api";

/**
 * Playlists (Phase2 P2-2, ADR-0016): a listener's own ordering of tracks they bought, played in a row.
 * A playlist is a view over the library, never an entitlement: every track needs an active grant when
 * it is added, and playback still asks the media API per track. A track refunded later stays in the
 * list (so reordering keeps working) but is shown as not playable and skipped by "play all".
 */
export const PLAYLIST_MAX = 20;
export const PLAYLIST_ITEMS_MAX = 200;
export const PLAYLIST_NAME_MAX = 40;

// Shown as plain text everywhere and read by screen readers: no control characters.
export const PlaylistName = z.string().trim().min(1).max(PLAYLIST_NAME_MAX).regex(/^[^\p{Cc}]+$/u, "control characters are not allowed");

const TrackIds = z
  .array(z.uuid())
  .max(PLAYLIST_ITEMS_MAX)
  .refine((ids) => new Set(ids).size === ids.length, "a track can be in a playlist only once");

export const PlaylistCreate = z.object({ name: PlaylistName, trackIds: TrackIds.default([]) }).strict();
export type PlaylistCreate = z.infer<typeof PlaylistCreate>;

/** Full replacement (rename, reorder, remove) guarded by the version the client last read. */
export const PlaylistUpdate = z.object({ name: PlaylistName, trackIds: TrackIds, expectedVersion: z.int().positive().max(2_147_483_647) }).strict();
export type PlaylistUpdate = z.infer<typeof PlaylistUpdate>;

/** Appends one track; adding a track that is already in the list is a no-op. */
export const PlaylistAdd = z.object({ trackId: z.uuid() }).strict();
export type PlaylistAdd = z.infer<typeof PlaylistAdd>;

export const PlaylistSummary = z.object({
  id: z.uuid(),
  name: z.string(),
  version: z.int().positive(),
  trackCount: z.int().nonnegative(),
  /** Tracks whose grant is active and whose audio is ready. */
  playableCount: z.int().nonnegative(),
  durationMs: z.int().nonnegative(),
  /** Approved artwork of the first few tracks, for the cover mosaic. */
  artworkUrls: z.array(z.string()).max(4),
  updatedAt: z.iso.datetime(),
});
export type PlaylistSummary = z.infer<typeof PlaylistSummary>;

export const PlaylistListResponse = z.object({ items: z.array(PlaylistSummary) });
export type PlaylistListResponse = z.infer<typeof PlaylistListResponse>;

/** Items carry the library row of each track (grant state, resume position, chapters), in order. */
export const PlaylistDetail = PlaylistSummary.extend({ items: z.array(LibraryItem) });
export type PlaylistDetail = z.infer<typeof PlaylistDetail>;

// ------------------------------------------------------------------------------------- helpers
/** Moves one entry; out-of-range moves return the list unchanged. */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from < 0 || from >= list.length || to < 0 || to >= list.length || from === to) return [...list];
  const next = [...list];
  const [it] = next.splice(from, 1);
  next.splice(to, 0, it as T);
  return next;
}

/** Whether a playlist row can be played now (same rule as the library). */
export function isPlayable(i: Pick<LibraryItem, "grant" | "assetVersion">): boolean {
  return i.grant === "active" && i.assetVersion !== null;
}

/** "3本・1時間12分" style summary; refunded/blocked tracks are mentioned so the count is not misleading. */
export function playlistCountText(p: Pick<PlaylistSummary, "trackCount" | "playableCount">): string {
  const off = p.trackCount - p.playableCount;
  return off > 0 ? `${p.trackCount}本（再生できない ${off}本）` : `${p.trackCount}本`;
}
