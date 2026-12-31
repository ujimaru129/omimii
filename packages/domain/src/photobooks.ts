import { z } from "zod";
import { ArtColor } from "./art-color";

// Same shape as api.ts CastRef (not imported: api.ts imports this module for ProductDetail).
const CastRef = z.object({ slug: z.string(), name: z.string() });

/**
 * PREMIUM = digital photobook + voice (Phase2 P2-5, ADR-0018); PHOTOBOOK = the photobook alone, no
 * voice (P2-6, ADR-0020). Photos are private content: buyers view them through the media Worker with
 * short-lived tickets; only reviewed sample photos are public.
 */

export const PHOTO_MASTER_MAX_BYTES = 40 * 1024 ** 2;
export const PHOTOS_MAX = 120;
export const PHOTO_SAMPLES_MAX = 3;
export const PHOTO_ALT_MAX = 200;
/** Long edge of the processed sizes (the worker resizes; it never enlarges). */
/**
 * view: 3000 px (operator, 2026-12-28: 「長辺3000くらいはあってもいいかも？画質的に」; was 2560, the
 * Kindle size). A landscape photo (a two-page spread) keeps the page height instead: up to 3000 high
 * and 4500 wide (`PHOTO_VIEW_LANDSCAPE`), so each half of a 3:2 spread is as sharp as a page.
 */
export const PHOTO_SIZES = { view: 3000, sample: 1200, thumb: 480 } as const;
/** The box a landscape viewing copy fits in: the page height, 3:2 wide (a 4500 × 3000 spread is kept whole). */
export const PHOTO_VIEW_LANDSCAPE = { width: 4500, height: 3000 } as const;
/** The box the viewing copy of a photo this size is fitted into (never enlarged). */
export function photoViewBox(width: number, height: number): { width: number; height: number } {
  return width > height ? { ...PHOTO_VIEW_LANDSCAPE } : { width: PHOTO_SIZES.view, height: PHOTO_SIZES.view };
}
export const PHOTO_CONTENT_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as const;
export type PhotoContentType = keyof typeof PHOTO_CONTENT_TYPES;

// eslint-disable-next-line no-control-regex
const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
const Alt = z.string().trim().min(1).max(PHOTO_ALT_MAX).regex(NO_CONTROL, "control characters are not allowed");

// ----------------------------------------------------------------------------------- CMS input
export const AdminPhotoUpload = z.object({
  productId: z.uuid(),
  bytes: z.int().positive().max(PHOTO_MASTER_MAX_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  contentType: z.enum(Object.keys(PHOTO_CONTENT_TYPES) as [PhotoContentType, ...PhotoContentType[]]),
}).strict();
export const AdminPhotoAlt = z.object({ altText: Alt }).strict();
export const AdminPhotoReview = z.object({ approved: z.boolean(), note: z.string().trim().max(500).optional() }).strict()
  .refine((b) => b.approved || (b.note ?? "").length >= 3, { message: "a reason is required to reject", path: ["note"] });
export const AdminPhotoSample = z.object({ sample: z.boolean() }).strict();
/** Mark a landscape photo as a two-page spread (only while the photo set can change). */
export const AdminPhotoSpread = z.object({ spread: z.boolean() }).strict();
export const AdminPhotoReorder = z.object({ expectedVersion: z.int().positive().max(2_147_483_647), photoIds: z.array(z.uuid()).min(1).max(PHOTOS_MAX) }).strict();
export const AdminPhotoBlock = z.object({ basis: z.string().trim().min(10).max(1000) }).strict();
export const AdminPhotoUnblock = z.object({ note: z.string().trim().min(3).max(1000) }).strict();
export const AdminPhotoRightsInput = z.object({
  id: z.uuid().nullable().optional(),
  holder: z.string().trim().min(1).max(100),
  termsRef: z.string().trim().min(1).max(200),
  startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }).nullable(),
  continuingAccess: z.boolean(),
}).strict().refine((r) => r.endsAt === null || Date.parse(r.endsAt) > Date.parse(r.startsAt), { message: "endsAt must be after startsAt", path: ["endsAt"] });

// ----------------------------------------------------------------------------------- CMS output
export type PhotoState = "uploading" | "queued" | "processing" | "ready" | "failed";

export interface AdminPhoto {
  id: string;
  position: number;
  altText: string | null;
  state: PhotoState;
  width: number | null;
  height: number | null;
  masterBytes: number;
  approved: boolean;
  /** A two-page spread: split into halves on an upright screen, whole when turned sideways. */
  spread: boolean;
  reviewedAt: string | null;
  reviewNote: string | null;
  /** Public sample copy, shown on the product page. */
  sampleUrl: string | null;
  blocked: boolean;
  blockedReason: string | null;
  /** Short-lived signed URLs to the private sizes, for reviewers (null until processed). */
  thumbUrl: string | null;
  viewUrl: string | null;
  lastError: string | null;
}

export interface AdminPhotoRights {
  id: string;
  holder: string;
  termsRef: string;
  startsAt: string;
  endsAt: string | null;
  continuingAccess: boolean;
  active: boolean;
}

export interface AdminPhotobook {
  productId: string;
  version: number;
  /** Photo set fixed (product not a draft, or it has orders): no upload / delete / reorder. */
  locked: boolean;
  /** Published or delisted: review and samples are read-only; only alt text and blocking remain. */
  readOnly: boolean;
  photos: AdminPhoto[];
  /** 写真集＋ボイス: scene photos of every voice track (ADR-0045); empty for 写真集のみ. */
  scenes: PhotoScene[];
  rightsActive: boolean;
  /** Agreement details: admin / finance only (null for other roles), like cast contracts. */
  rights: AdminPhotoRights[] | null;
}

// ----------------------------------------------------------------------------------- public API
export const PhotoSample = z.object({ url: z.url(), width: z.int().positive(), height: z.int().positive(), alt: z.string() });
export type PhotoSample = z.infer<typeof PhotoSample>;

/** Product detail (P01/W01) for a premium product. */
export const PhotobookInfo = z.object({
  photoCount: z.int().nonnegative(),
  /** Pages, the way people count them: a two-page spread is 2 (shown to buyers; `photoCount` is files). */
  pageCount: z.int().nonnegative(),
  samples: z.array(PhotoSample),
  /** The signed-in user can view this photobook (paid, not refunded). */
  owned: z.boolean(),
});
export type PhotobookInfo = z.infer<typeof PhotobookInfo>;

/** A ticketed private image. Prefer `stream` (Authorization header) so the ticket stays out of URLs. */
export const PhotoSource = z.object({
  url: z.url(),
  stream: z.object({ url: z.url(), headers: z.object({ authorization: z.string() }) }),
});
export type PhotoSource = z.infer<typeof PhotoSource>;

export const PhotobookPhoto = z.object({
  id: z.uuid(),
  position: z.int().positive(),
  width: z.int().positive(),
  height: z.int().positive(),
  alt: z.string(),
  /**
   * A two-page spread (landscape): shown as its left and right halves, one page each, on an upright
   * screen, and whole when the device is turned sideways. Defaults to false for data saved before.
   */
  spread: z.boolean().default(false),
  /** false: removed for existing buyers (rights / legal), shown as a placeholder. */
  available: z.boolean(),
  view: PhotoSource.nullable(),
  thumb: PhotoSource.nullable(),
});
export type PhotobookPhoto = z.infer<typeof PhotobookPhoto>;

export const PhotobookSummary = z.object({
  productId: z.uuid(),
  slug: z.string(),
  title: z.string(),
  cast: CastRef,
  photoCount: z.int().nonnegative(),
  /** Pages: a two-page spread is 2 (what the library shows). */
  pageCount: z.int().nonnegative(),
  /** First public sample (cover). */
  coverUrl: z.url().nullable(),
  /** The cover's artwork colour `#RRGGBB` (ADR-0048 §2); null until computed or without a cover. */
  artColor: ArtColor.nullable().default(null),
  purchasedAt: z.iso.datetime(),
});
export type PhotobookSummary = z.infer<typeof PhotobookSummary>;
export const PhotobookListResponse = z.object({ items: z.array(PhotobookSummary) });
export type PhotobookListResponse = z.infer<typeof PhotobookListResponse>;

/**
 * Scene photos (ADR-0045): in a 写真集＋ボイス work, from `startMs` of a voice track the player shows
 * this photo of the work's photobook, until the next scene. Set per track in the CMS; before the
 * first scene (or with none) the player shows the work's cover as before.
 */
export const PHOTO_SCENES_MAX = 100;
export const PhotoScene = z.object({ trackId: z.uuid(), startMs: z.int().nonnegative(), photoId: z.uuid() });
export type PhotoScene = z.infer<typeof PhotoScene>;
/** PUT /admin/products/:id/tracks/:trackId/scenes — replaces that track's scenes. */
export const AdminTrackScenes = z.object({
  scenes: z.array(z.object({ startMs: z.int().nonnegative().max(2_147_483_647), photoId: z.uuid() }).strict()).max(PHOTO_SCENES_MAX)
    .refine((a) => new Set(a.map((x) => x.startMs)).size === a.length, "scenes must start at different times"),
}).strict();

/**
 * GET /v1/photobooks/scene-book?trackId= — the 写真集＋ボイス work the caller owns whose scene photos
 * cover this voice track (ADR-0045), so a player opens only that book. null when there is none.
 */
export const SceneBookQuery = z.object({ trackId: z.uuid() }).strict();
export const SceneBookResponse = z.object({ productId: z.uuid().nullable() });
export type SceneBookResponse = z.infer<typeof SceneBookResponse>;

/** The photo shown at `positionMs` of a track: the last scene that has started, or null (cover). */
export function sceneAt(scenes: readonly Pick<PhotoScene, "startMs" | "photoId">[], positionMs: number): string | null {
  let photo: string | null = null;
  let best = -1;
  for (const s of scenes) if (s.startMs <= positionMs && s.startMs > best) { best = s.startMs; photo = s.photoId; }
  return photo;
}

export const PhotobookDetail = z.object({
  productId: z.uuid(),
  slug: z.string(),
  title: z.string(),
  cast: CastRef,
  /** Artwork colour `#RRGGBB` of the cover (first public sample, ADR-0048 §2); null until computed. */
  artColor: ArtColor.nullable().default(null),
  photos: z.array(PhotobookPhoto),
  /**
   * The buyer's own watermarked copies (ADR-0021): "preparing" the first time after a purchase (views
   * are null; fetch again in a few seconds), "failed" when making them failed (retried later).
   */
  status: z.enum(["ready", "preparing", "failed"]),
  /** Tickets expire at this time; fetch the photobook again for new ones. */
  expiresAt: z.iso.datetime(),
  /** 写真集＋ボイス: scene photos of its voice tracks (ADR-0045). Empty when none are set. */
  scenes: z.array(PhotoScene).default([]),
});
export type PhotobookDetail = z.infer<typeof PhotobookDetail>;

/** POST /v1/photobooks/:productId/license — offline viewing on this device (ADR-0026). */
export const PhotobookLicenseRequest = z.object({ deviceId: z.string().min(8).max(128) }).strict();
export const PhotobookLicenseResponse = z.object({ license: z.string(), expiresAt: z.iso.datetime(), serverTime: z.iso.datetime() });
export type PhotobookLicenseResponse = z.infer<typeof PhotobookLicenseResponse>;

/** Purchase codes are shown and searched as XXXX-XXXX (Crockford base32, ADR-0021). */
export const PHOTOBOOK_MARK_CODE = /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/i;
export function formatMarkCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** Milliseconds between polls while a photobook is being prepared. */
export const PHOTOBOOK_PREPARING_POLL_MS = 4000;

/**
 * One page of the viewer. A spread (ADR-0043) is one photo but two pages on an upright screen: its
 * left half, then its right half (the viewer turns pages left to right). Turned sideways, or on a wide
 * screen, every photo is one page and spreads are shown whole.
 */
export interface PhotobookPage {
  /** Index into the photobook's photos. */
  photo: number;
  /** Which half of a spread this page shows; null = the whole photo. */
  half: "left" | "right" | null;
}

export function photobookPages(photos: readonly { spread?: boolean; available?: boolean }[], splitSpreads: boolean): PhotobookPage[] {
  const pages: PhotobookPage[] = [];
  photos.forEach((ph, i) => {
    // A photo removed for buyers is one placeholder page either way.
    if (splitSpreads && ph.spread && ph.available !== false) pages.push({ photo: i, half: "left" }, { photo: i, half: "right" });
    else pages.push({ photo: i, half: null });
  });
  return pages;
}

/**
 * How much of a spread one upright half shows, as a fraction of the whole image's width (ADR-0043 §2a).
 * A spread wider than two 2:3 pages (4:3) — a camera's 3:2, say — has its halves cut to the page
 * shape, so they stand as tall as the other pages: the outer edges go, the middle stays. A spread of
 * 4:3 or narrower is not cut (0.5). Sideways the spread is always shown whole.
 */
export function spreadHalfFraction(width: number, height: number): number {
  if (!(width > 0 && height > 0)) return 0.5;
  return Math.min(0.5, (height * 2) / 3 / width);
}

/**
 * The page to show after the layout changes (the device turned): the first page of the same photo,
 * or the same half when it is still split.
 */
export function pageForPhoto(pages: readonly PhotobookPage[], photo: number, half: PhotobookPage["half"] = null): number {
  const exact = pages.findIndex((p) => p.photo === photo && p.half === half);
  if (exact >= 0) return exact;
  const first = pages.findIndex((p) => p.photo === photo);
  return first >= 0 ? first : 0;
}

// ------------------------------------------------------------------------------- zoom (2026-12-28)
/**
 * Zoom in the viewer (operator: 「各端末合わせの画面いっぱいまでの拡大で止める」). A page starts whole
 * (fitted, the black bands showing) and zooms up to filling the screen of that device and no further:
 * the larger of the two ratios between the screen and the fitted page. 1 = no zoom (the page already fills it).
 */
export function pageFitSize(aspect: number, boxW: number, boxH: number): { width: number; height: number } {
  if (!(aspect > 0 && boxW > 0 && boxH > 0)) return { width: Math.max(0, boxW), height: Math.max(0, boxH) };
  const width = boxW / boxH > aspect ? boxH * aspect : boxW;
  return { width, height: width / aspect };
}

/** The most a fitted page zooms: until it fills the box (both sides covered). */
export function pageFillScale(fitW: number, fitH: number, boxW: number, boxH: number): number {
  if (!(fitW > 0 && fitH > 0 && boxW > 0 && boxH > 0)) return 1;
  return Math.max(1, boxW / fitW, boxH / fitH);
}

/** Keeps a zoomed page's edges on or beyond the screen's edges (offset from the centre, one axis). */
export function clampPageOffset(offset: number, fitted: number, scale: number, box: number): number {
  const room = Math.max(0, (fitted * scale - box) / 2);
  return Math.min(room, Math.max(-room, offset));
}

/**
 * Photobooks are counted in pages everywhere buyers see a number (2026-12-28, operator: 「表記の仕方は
 * ほんと同じに」「見開きは 2p 扱い」): a two-page spread is 2 pages, any other photo 1.
 */
export function photobookPageCount(photos: readonly { spread?: boolean }[]): number {
  return photos.reduce((n, p) => n + (p.spread ? 2 : 1), 0);
}

/** 「80ページ」: the one way a photobook's size is written (product pages, lists, library). */
export function photobookPagesLabel(pages: number): string {
  return `${pages}ページ`;
}

/** The first page number of a photo (1-based): the pages of the photos before it, plus one. */
function firstPageOf(photos: readonly { spread?: boolean }[], index: number): number {
  return photobookPageCount(photos.slice(0, index)) + 1;
}

/**
 * Position text for a viewer page: 「14ページ（全80ページ）」. Upright, the halves of a spread are
 * pages of their own (「15ページ」「16ページ」); a spread shown whole is 「15-16ページ」.
 */
export function pagePositionLabel(page: PhotobookPage, photos: readonly { spread?: boolean }[]): string {
  const first = firstPageOf(photos, page.photo);
  const total = photobookPageCount(photos);
  const spread = photos[page.photo]?.spread ?? false;
  const at = page.half === "right" ? `${first + 1}` : page.half === "left" || !spread ? `${first}` : `${first}-${first + 1}`;
  return `${at}ページ（全${total}ページ）`;
}

/** Position text for a whole photo (thumbnails, scene photos): 「15-16ページ（全80ページ）」 for a spread. */
export function photoPositionLabel(index: number, photos: readonly { spread?: boolean }[]): string {
  return pagePositionLabel({ photo: index, half: null }, photos);
}
