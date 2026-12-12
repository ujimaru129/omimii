import type { CastDetail, CatalogItem, FollowItem, LibraryItem, MediaPurpose, MediaTicketResponse, ProductDetail } from "@mimii/domain";
import { ApiError } from "../api-error";
import type { CatalogParams } from "../api";
import { casts, castSummaries, mediaUrl, products, toCatalogItem, toDetail, tracks } from "./data";
import { emitPreview, previewState } from "./state";

/** Same surface as the real API client, backed by preview/data.ts. Adds a short delay so loading states are visible. */
const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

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
  if (c1) previewState.follows.set(c1.id, true);
  if (c4) previewState.follows.set(c4.id, false);
}

export function grantProduct(productId: string) {
  const p = products.find((x) => x.id === productId);
  if (!p) return [];
  const now = Date.now();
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

function page<T>(all: T[], cursor: string | null | undefined, limit = 20) {
  const start = cursor ? Number(cursor) : 0;
  const items = all.slice(start, start + limit);
  return { items, nextCursor: start + limit < all.length ? String(start + limit) : null };
}

export const previewApi = {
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
    const items: LibraryItem[] = [...previewState.grants].map(([id, g]) => {
      const t = tracks.find((x) => x.id === id);
      const c = t ? casts[t.castIndex] : undefined;
      if (!t || !c) throw new Error("bad fixture");
      const pr = previewState.progress.get(id);
      return {
        trackId: id, title: t.title, cast: { slug: c.slug, name: c.name }, durationMs: t.durationMs, artworkUrl: null,
        assetVersion: g.active ? 1 : null, positionMs: pr?.positionMs ?? null, chapters: t.chapters ?? null, grant: g.active ? "active" : "revoked",
        purchasedAt: new Date(g.purchasedAt).toISOString(), lastPlayedAt: pr ? new Date(pr.at).toISOString() : null,
      };
    });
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
    const url = mediaUrl("delivery");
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
  async deleteAccount() {
    await wait(600);
    const s = requireSession();
    if (Date.now() / 1000 - s.authTime > 300) throw new ApiError(403, "forbidden", "recent authentication required");
    return { deletionId: "preview" };
  },
};
