/** In-memory account state for preview mode (resets on reload). */
type Listener = () => void;
const listeners = new Set<Listener>();

export const previewState = {
  session: null as null | { userId: string; email: string; authTime: number },
  /** trackId -> grant */
  grants: new Map<string, { active: boolean; purchasedAt: number }>(),
  /** 見本アプリ: photobook productId -> purchased at (ADR-0044). */
  photobooks: new Map<string, number>(),
  follows: new Map<string, boolean>(),
  progress: new Map<string, { positionMs: number; at: number }>(),
  /** playlistId -> playlist (Phase2 P2-2) */
  playlists: new Map<string, { name: string; version: number; trackIds: string[]; updatedAt: number }>(),
  /** Notification settings and registered push tokens (Phase2 P2-3). Preview behaves as if the flag is on. */
  notifications: { enabled: false, quietStart: "22:00", quietEnd: "08:00", timeZone: "Asia/Tokyo", showDetails: false, shopUpdates: true, giftUpdates: true },
  pushTokens: new Set<string>(),
  emailUpdates: true,
};

export function emitPreview() {
  for (const l of listeners) l();
}
export function subscribePreview(l: Listener): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
