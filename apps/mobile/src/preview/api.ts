import { type CastDetail, isPhotobookKind, type EmailSettings, type CatalogItem, type FollowItem, isPlayable, type NotificationSettings, NotificationSettingsUpdate, PushDeviceRegister, PushDeviceRemove, type LibraryItem, type MediaPurpose, type MediaTicketResponse, type PhotobookDetail, type SceneBookResponse,
  type PhotobookLicenseResponse,
  type BonusLicenseResponse, type BonusListResponse, type PhotobookListResponse, photobookPageCount, PLAYLIST_MAX, PlaylistCreate, type PlaylistDetail, type PlaylistSummary, PlaylistUpdate, type ProductDetail } from "@mimii/domain";
import { ApiError } from "../api-error";
import type { CatalogParams } from "../api";
import { artColorOf, casts, castSummaries, previewDeliveryUrl, products, SAMPLE_BOOK_VOICE_ID, sampleBookPages, sampleBookScenes, sampleMediaReady, toCatalogItem, toDetail, tracks } from "./data";
import type { SampleMedia } from "./sample-media";
import { previewShopApi } from "./shop";
import { emitPreview, previewState } from "./state";

/** Same surface as the real API client, backed by preview/data.ts. Adds a short delay so loading states are visible. */
const wait = async (ms = 250) => {
  // 見本アプリ: the bundled media must be ready before any answer that carries its URLs.
  await sampleMediaReady();
  await new Promise((r) => setTimeout(r, ms));
};

/** 見本アプリ only (ADR-0044): the pages of a bought sample photobook work (preview/data.ts). */
function samplePhotos(productId: string, m: SampleMedia): PhotobookDetail["photos"] {
  const src = (url: string) => ({ url, stream: { url, headers: { authorization: "Bearer preview" } } });
  const block = productId === SAMPLE_BOOK_VOICE_ID ? "2" : "1";
  return sampleBookPages(productId, m).map((p, i) => ({
    id: `5a3b1e00-0000-4000-8000-000000000${block}${String(i).padStart(2, "0")}`,
    position: i + 1, width: p.width, height: p.height, spread: p.spread, alt: p.alt, available: true, view: src(p.url), thumb: src(p.url),
  }));
}
async function sampleBook(): Promise<SampleMedia> {
  const m = await sampleMediaReady();
  if (!m) throw new ApiError(404, "not_found", "photobooks are not enabled", undefined, "feature_disabled");
  return m;
}

function requireSession() {
  if (!previewState.session) throw new ApiError(401, "unauthenticated", "missing bearer token");
  return previewState.session;
}

function owned(): Set<string> {
  return new Set([...previewState.grants].filter(([, g]) => g.active).map(([id]) => id));
}

let seeded = false;
/** Called on preview sign-in: gives the sample account a few purchases, follows and progress. */
export function seedPreviewAccount() {
  if (seeded) return;
  seeded = true;
  const now = Date.now();
  const story1 = products.find((p) => p.slug === "story-1");
  story1?.trackIds.forEach((id, i) => previewState.grants.set(id, { active: true, purchasedAt: now - 9 * 86_400_000 + i }));
  const t21 = tracks.find((t) => t.title.startsWith("帰宅（テスト02"));
  if (t21) previewState.grants.set(t21.id, { active: true, purchasedAt: now - 2 * 86_400_000 });
  const refunded = tracks.find((t) => t.title.startsWith("膝枕耳かき（テスト03"));
  if (refunded) previewState.grants.set(refunded.id, { active: false, purchasedAt: now - 5 * 86_400_000 });
  const sleep = tracks.find((t) => t.chapters);
  if (sleep) {
    previewState.grants.set(sleep.id, { active: true, purchasedAt: now - 1 * 86_400_000 });
    previewState.progress.set(sleep.id, { positionMs: 40 * 60_000, at: now - 7_200_000 });
  }
  const t12 = tracks.find((t) => t.title.startsWith("膝枕耳かき（テスト01"));
  if (t12) previewState.progress.set(t12.id, { positionMs: 250_000, at: now - 3_600_000 });
  const c1 = casts[0];
  const c4 = casts[3];
  const story = story1?.trackIds ?? [];
  previewState.playlists.set("pl-preview-1", {
    name: "寝る前に",
    version: 1,
    trackIds: [sleep?.id, story[0], story[1], refunded?.id].filter((x): x is string => !!x),
    updatedAt: now - 3_600_000,
  });
  if (c1) previewState.follows.set(c1.id, true);
  if (c4) previewState.follows.set(c4.id, false);
}

export function grantProduct(productId: string) {
  const p = products.find((x) => x.id === productId);
  if (!p) return [];
  const now = Date.now();
  if (isPhotobookKind(p.kind) && !previewState.photobooks.has(p.id)) previewState.photobooks.set(p.id, now);
  for (const id of p.trackIds) {
    const g = previewState.grants.get(id);
    if (!g?.active) previewState.grants.set(id, { active: true, purchasedAt: now });
  }
  emitPreview();
  return p.trackIds;
}

function filterCatalog(p: CatalogParams): CatalogItem[] {
  const tags = p.tags ? p.tags.split(",") : [];
  const q = p.q?.trim();
  const bounds = { lte15: [0, 15], "16to60": [15, 60], gt60: [60, Infinity] } as const;
  return products
    .map(toCatalogItem)
    .filter((i) => !p.kind || i.kind === p.kind)
    .filter((i) => !p.cast || i.cast.slug === p.cast)
    .filter((i) => !tags.length || i.tags.some((t) => tags.includes(t)))
    .filter((i) => !q || i.title.includes(q) || i.cast.name.includes(q) || i.tags.includes(q))
    .filter((i) => {
      if (!p.duration) return true;
      const [lo, hi] = bounds[p.duration];
      const min = i.durationMs / 60_000;
      return min > lo && min <= hi;
    })
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

function libraryItem(id: string): LibraryItem {
  const g = previewState.grants.get(id);
  const t = tracks.find((x) => x.id === id);
  const c = t ? casts[t.castIndex] : undefined;
  if (!t || !c) throw new Error("bad fixture");
  const pr = previewState.progress.get(id);
  return {
    trackId: id, title: t.title, cast: { slug: c.slug, name: c.name }, durationMs: t.durationMs, artworkUrl: t.art ?? null, ...artColorOf(t),
    assetVersion: g?.active ? 1 : null, positionMs: pr?.positionMs ?? null, chapters: t.chapters ?? null, grant: g?.active ? "active" : "revoked",
    purchasedAt: new Date(g?.purchasedAt ?? 0).toISOString(), lastPlayedAt: pr ? new Date(pr.at).toISOString() : null,
  };
}

// Playlists: same rules as playlist_save / playlist_add (new tracks need an active grant).
function playlistDetail(id: string): PlaylistDetail {
  const p = previewState.playlists.get(id);
  if (!p) throw new ApiError(404, "not_found", "playlist not found");
  const items = p.trackIds.map(libraryItem);
  return {
    id, name: p.name, version: p.version, trackCount: items.length, playableCount: items.filter(isPlayable).length,
    durationMs: items.reduce((n, i) => n + i.durationMs, 0),
    artworkUrls: items.map((i) => i.artworkUrl).filter((u): u is string => !!u).slice(0, 4), updatedAt: new Date(p.updatedAt).toISOString(), items,
  };
}
function playlistSummary(id: string): PlaylistSummary {
  const { items: _items, ...s } = playlistDetail(id);
  return s;
}
function checkNewTracks(before: string[], after: string[]) {
  if (after.some((t) => !before.includes(t) && !previewState.grants.get(t)?.active)) throw new ApiError(403, "forbidden", "track is not in the library");
}
function bad(e: unknown): never {
  throw new ApiError(400, "invalid_input", e instanceof Error ? e.message : "invalid request");
}

function page<T>(all: T[], cursor: string | null | undefined, limit = 20) {
  const start = cursor ? Number(cursor) : 0;
  const items = all.slice(start, start + limit);
  return { items, nextCursor: start + limit < all.length ? String(start + limit) : null };
}

export const previewApi = {
  ...previewShopApi,
  async catalog(p: CatalogParams = {}) {
    await wait();
    return page(filterCatalog(p), p.cursor, p.limit ?? 20);
  },
  async casts() {
    await wait();
    return { items: castSummaries() };
  },
  async cast(slug: string): Promise<CastDetail> {
    await wait();
    const i = casts.findIndex((c) => c.slug === slug);
    const c = casts[i];
    if (!c) throw new ApiError(404, "not_found", "cast not found");
    return { ...c, following: previewState.session ? previewState.follows.has(c.id) : false, products: filterCatalog({ cast: slug }) };
  },
  async product(idOrSlug: string): Promise<ProductDetail> {
    await wait();
    const p = products.find((x) => x.id === idOrSlug || x.slug === idOrSlug);
    if (!p) throw new ApiError(404, "not_found", "product not found");
    return toDetail(p, previewState.session ? owned() : new Set());
  },
  async library(p: { cursor?: string | null; sort?: "purchased" | "played"; limit?: number } = {}) {
    await wait();
    requireSession();
    const items: LibraryItem[] = [...previewState.grants.keys()].map(libraryItem);
    const key = (i: LibraryItem) => (p.sort === "played" ? (i.lastPlayedAt ?? "") : i.purchasedAt);
    items.sort((a, b) => key(b).localeCompare(key(a)));
    return page(items, p.cursor);
  },
  async follows() {
    await wait();
    requireSession();
    const items: FollowItem[] = [...previewState.follows].map(([castId, notify]) => {
      const c = casts.find((x) => x.id === castId);
      if (!c) throw new Error("bad fixture");
      return { castId, slug: c.slug, name: c.name, imageUrl: null, notify };
    });
    return { items };
  },
  async follow(castId: string, notify: boolean) {
    await wait(150);
    requireSession();
    previewState.follows.set(castId, notify);
    emitPreview();
    return { castId, notify };
  },
  async unfollow(castId: string) {
    await wait(150);
    requireSession();
    previewState.follows.delete(castId);
    emitPreview();
    return undefined;
  },
  async mediaTicket(trackId: string, _purpose: MediaPurpose = "stream"): Promise<MediaTicketResponse> {
    await wait(150);
    requireSession();
    if (!previewState.grants.get(trackId)?.active) throw new ApiError(403, "forbidden", "no entitlement");
    const url = await previewDeliveryUrl(trackId);
    if (!url) throw new ApiError(503, "unavailable", "EXPO_PUBLIC_PREVIEW_MEDIA_URL is not set");
    return { url, stream: { url, headers: { authorization: "Bearer preview" } }, expiresAt: new Date(Date.now() + 300_000).toISOString(), assetVersion: 1 };
  },
  async mediaLicense(trackId: string, _deviceId: string, _assetVersion: number) {
    await wait(150);
    requireSession();
    if (!previewState.grants.get(trackId)?.active) throw new ApiError(403, "forbidden", "no entitlement");
    // Preview has no signing key: the download manager treats "preview" licenses as valid for 7 days.
    return { license: "preview", expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), serverTime: new Date().toISOString() };
  },
  async saveProgress(trackId: string, positionMs: number) {
    requireSession();
    previewState.progress.set(trackId, { positionMs, at: Date.now() });
    return { positionMs };
  },
  async billingSync(_provider: "revenuecat" | "stripe") {
    await wait(900);
    requireSession();
    return { status: "verified" as const, grantedTrackIds: [...owned()] };
  },
  async notificationSettings(): Promise<NotificationSettings> {
    await wait();
    requireSession();
    return notificationSettingsView();
  },
  async saveNotificationSettings(input: NotificationSettingsUpdate): Promise<NotificationSettings> {
    await wait(200);
    requireSession();
    const body = NotificationSettingsUpdate.safeParse(input);
    if (!body.success) bad(body.error);
    previewState.notifications = {
      ...body.data,
      shopUpdates: body.data.shopUpdates ?? previewState.notifications.shopUpdates,
      giftUpdates: body.data.giftUpdates ?? previewState.notifications.giftUpdates,
    };
    return notificationSettingsView();
  },
  async emailSettings(): Promise<EmailSettings> {
    await wait();
    requireSession();
    return { updates: previewState.emailUpdates, hasAddress: true, applies: true };
  },
  async saveEmailSettings(updates: boolean): Promise<EmailSettings> {
    await wait(200);
    requireSession();
    previewState.emailUpdates = updates;
    return { updates, hasAddress: true, applies: true };
  },
  async registerPushDevice(token: string, platform: "ios" | "android") {
    await wait(150);
    requireSession();
    const body = PushDeviceRegister.safeParse({ token, platform });
    if (!body.success) bad(body.error);
    previewState.pushTokens.add(token);
    return { registered: true as const };
  },
  async unregisterPushDevice(token: string): Promise<undefined> {
    await wait(100);
    requireSession();
    if (PushDeviceRemove.safeParse({ token }).success) previewState.pushTokens.delete(token);
    return undefined;
  },
  /** 見本アプリ: the sample photobook works bought so far. Other preview builds behave like FEATURE_PHOTOBOOK_VIEWER off. */
  async photobooks(): Promise<PhotobookListResponse> {
    await wait();
    requireSession();
    const m = await sampleBook();
    const items = products
      .filter((p) => isPhotobookKind(p.kind) && previewState.photobooks.has(p.id))
      .map((p) => {
        const cast = casts[p.castIndex];
        return {
          productId: p.id, slug: p.slug, title: p.title, cast: { slug: cast?.slug ?? "sample", name: cast?.name ?? "見本" },
          photoCount: sampleBookPages(p.id, m).length, pageCount: photobookPageCount(sampleBookPages(p.id, m)), coverUrl: p.art || null, ...artColorOf(p),
          purchasedAt: new Date(previewState.photobooks.get(p.id) ?? 0).toISOString(),
        };
      })
      .sort((a, b) => b.purchasedAt.localeCompare(a.purchasedAt));
    return { items };
  },
  async photobook(productId: string): Promise<PhotobookDetail> {
    await wait();
    requireSession();
    const m = await sampleBook();
    const p = products.find((x) => x.id === productId && isPhotobookKind(x.kind));
    if (!p) throw new ApiError(404, "not_found", "no such photobook");
    if (!previewState.photobooks.has(p.id)) throw new ApiError(403, "forbidden", "photobook not purchased");
    const cast = casts[p.castIndex];
    const photos = samplePhotos(p.id, m);
    // Scene photos (ADR-0045), mapped from page indexes to the photo ids above.
    const scenes = sampleBookScenes(p.id).flatMap((x) => {
      const photo = photos[x.page];
      return photo ? [{ trackId: x.trackId, startMs: x.startMs, photoId: photo.id }] : [];
    });
    return {
      productId: p.id, slug: p.slug, title: p.title, cast: { slug: cast?.slug ?? "sample", name: cast?.name ?? "見本" }, ...artColorOf(p),
      status: "ready", expiresAt: new Date(Date.now() + 3_600_000).toISOString(), photos, scenes,
    };
  },
  /** Scene photos (ADR-0045): the bought sample work whose scenes cover this track. */
  async sceneBook(trackId: string): Promise<SceneBookResponse> {
    await wait();
    requireSession();
    const p = products.find((x) => previewState.photobooks.has(x.id) && sampleBookScenes(x.id).some((sc) => sc.trackId === trackId));
    return { productId: p?.id ?? null };
  },
  async photobookLicense(_productId: string, _deviceId: string): Promise<PhotobookLicenseResponse> {
    await wait();
    requireSession();
    throw new ApiError(404, "not_found", "photobooks are not enabled", undefined, "feature_disabled");
  },
  /** The preview catalog has no bonuses: behave like a server with FEATURE_BONUS_CONTENT off. */
  async bonuses(_productId: string): Promise<BonusListResponse> {
    await wait();
    requireSession();
    throw new ApiError(404, "not_found", "bonuses are not enabled", undefined, "feature_disabled");
  },
  async bonusLicense(_productId: string, _deviceId: string): Promise<BonusLicenseResponse> {
    await wait();
    requireSession();
    throw new ApiError(404, "not_found", "bonuses are not enabled", undefined, "feature_disabled");
  },
  async playlists() {
    await wait();
    requireSession();
    const ids = [...previewState.playlists].sort((a, b) => b[1].updatedAt - a[1].updatedAt).map(([id]) => id);
    return { items: ids.map(playlistSummary) };
  },
  async playlist(id: string) {
    await wait();
    requireSession();
    return playlistDetail(id);
  },
  async createPlaylist(name: string, trackIds: string[] = []) {
    await wait(200);
    requireSession();
    const body = PlaylistCreate.safeParse({ name, trackIds });
    if (!body.success) bad(body.error);
    if (previewState.playlists.size >= PLAYLIST_MAX) throw new ApiError(409, "conflict", "playlist_limit", undefined, "playlist_limit");
    checkNewTracks([], body.data.trackIds);
    const id = `pl-preview-${Date.now()}`;
    previewState.playlists.set(id, { name: body.data.name, version: 1, trackIds: body.data.trackIds, updatedAt: Date.now() });
    return playlistDetail(id);
  },
  async updatePlaylist(id: string, input: { name: string; trackIds: string[]; expectedVersion: number }) {
    await wait(150);
    requireSession();
    const p = previewState.playlists.get(id);
    if (!p) throw new ApiError(404, "not_found", "playlist not found");
    const body = PlaylistUpdate.safeParse(input);
    if (!body.success) bad(body.error);
    if (body.data.expectedVersion !== p.version) throw new ApiError(409, "conflict", "version_conflict", undefined, "version_conflict");
    checkNewTracks(p.trackIds, body.data.trackIds);
    previewState.playlists.set(id, { name: body.data.name, version: p.version + 1, trackIds: body.data.trackIds, updatedAt: Date.now() });
    return playlistDetail(id);
  },
  async addToPlaylist(id: string, trackId: string) {
    await wait(150);
    requireSession();
    const p = previewState.playlists.get(id);
    if (!p) throw new ApiError(404, "not_found", "playlist not found");
    if (p.trackIds.includes(trackId)) return playlistDetail(id);
    if (p.trackIds.length >= 200) throw new ApiError(409, "conflict", "playlist_limit", undefined, "playlist_limit");
    checkNewTracks(p.trackIds, [...p.trackIds, trackId]);
    previewState.playlists.set(id, { ...p, version: p.version + 1, trackIds: [...p.trackIds, trackId], updatedAt: Date.now() });
    return playlistDetail(id);
  },
  async deletePlaylist(id: string) {
    await wait(150);
    requireSession();
    previewState.playlists.delete(id);
    return undefined;
  },
  async deleteAccount() {
    await wait(600);
    const s = requireSession();
    if (Date.now() / 1000 - s.authTime > 300) throw new ApiError(403, "forbidden", "recent authentication required");
    return { deletionId: "preview" };
  },
};

function notificationSettingsView(): NotificationSettings {
  return {
    ...previewState.notifications,
    // The gift switch only appears for an account that has sent a gift (on the Web); the preview
    // account has not, as the store review account must not have either.
    gifts: false,
    devices: previewState.pushTokens.size,
    notifyingCasts: [...previewState.follows.values()].filter(Boolean).length,
  };
}
