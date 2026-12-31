import { z } from "zod";
import { ArtColor } from "./art-color";
import { Chapter } from "./chapters";
import { MediaPurpose } from "./media-ticket";
import { BonusTeaser } from "./bonuses";
import { PhotobookInfo } from "./photobooks";

/** API contract v1 (docs/api/API.v1.md). Shared by server (validation) and clients (typing). */

export const ErrorCode = z.enum([
  "invalid_input",   // 400
  "unauthenticated", // 401
  "forbidden",       // 403
  "not_found",       // 404
  "conflict",        // 409
  "rate_limited",    // 429
  "unavailable",     // 503
  "internal",        // 500
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const HTTP_STATUS: Record<ErrorCode, number> = {
  invalid_input: 400,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  rate_limited: 429,
  unavailable: 503,
  internal: 500,
};

/**
 * Error body. `reason` is an optional machine-readable refinement of `code` for cases a client must
 * tell apart (e.g. 409 `stale_asset` = a newer audio version exists, 409 `device_limit`).
 */
export const ErrorReason = z.enum([
  "stale_asset", "device_limit", "already_owned", "not_for_sale", "not_ready", "version_conflict", "feature_disabled", "playlist_limit",
  "report_duplicate", "report_overlap", "report_locked", "month_closed", "photos_frozen", "publish_blocked", "nothing_to_flag",
  "bonus_released", "sold_out", "too_many_open_orders", "checkout_closed", "age_required", "minor_limit", "age_locked",
  "gift_limit", "gift_state", "already_void", "not_active", "not_redeemed", "secret_changed",
  "more_than_issued", "more_than_sold", "batch_void", "batch_expired", "returns_exceed_sales", "no_contract",
]);
export type ErrorReason = z.infer<typeof ErrorReason>;
export const ApiError = z.object({
  error: z.object({ code: ErrorCode, message: z.string(), requestId: z.string(), reason: ErrorReason.optional() }),
});
export type ApiError = z.infer<typeof ApiError>;

export const Cursor = z.string().max(512);
export const Limit = z.coerce.number().int().min(1).max(50).default(20);

export const ProductKind = z.enum(["short", "story", "sleep", "premium", "photobook"]);
export type ProductKind = z.infer<typeof ProductKind>;
/**
 * Kinds that carry a photobook: `premium` (photobook + voice, ADR-0018) and `photobook`
 * (photobook only, no voice tracks, ADR-0020). Both sit behind FEATURE_PHOTOBOOK_VIEWER.
 */
export const PHOTOBOOK_KINDS = ["premium", "photobook"] as const satisfies readonly ProductKind[];
export function isPhotobookKind(kind: string): kind is (typeof PHOTOBOOK_KINDS)[number] {
  return (PHOTOBOOK_KINDS as readonly string[]).includes(kind);
}

/** Duration buckets for H02 (尺). Bounds are inclusive minutes of the product's total length. */
export const DurationBucket = z.enum(["lte15", "16to60", "gt60"]);

export const CatalogQuery = z.object({
  cursor: Cursor.optional(),
  limit: Limit,
  kind: ProductKind.optional(),
  cast: z.string().max(64).optional(),
  tags: z.string().max(200).optional(), // comma separated, any-match
  q: z.string().trim().max(100).optional(),
  duration: DurationBucket.optional(),
}).strict();
export type CatalogQuery = z.infer<typeof CatalogQuery>;

export const CastRef = z.object({ slug: z.string(), name: z.string() });

export const CatalogItem = z.object({
  id: z.uuid(),
  slug: z.string(),
  title: z.string(),
  kind: ProductKind,
  cast: CastRef,
  /** 0 for a photobook-only product (kind `photobook`, ADR-0020). */
  trackCount: z.int().nonnegative(),
  durationMs: z.int().nonnegative(),
  tags: z.array(z.string()),
  artworkUrl: z.string().nullable(),
  /** Artwork colour `#RRGGBB` for the page ground (ADR-0048 §2); null until computed. */
  artColor: ArtColor.nullable().default(null),
  /** Web price for display on the storefront. Apps show the store SDK price instead. */
  webPriceJpy: z.int().nonnegative(),
  publishedAt: z.iso.datetime(),
  /** Photobook kinds only: number of photos in the photobook. */
  photoCount: z.int().nonnegative().optional(),
  /** Photobook kinds only: pages (a two-page spread is 2). What buyers see. */
  pageCount: z.int().nonnegative().optional(),
});
export type CatalogItem = z.infer<typeof CatalogItem>;
export const CatalogResponse = z.object({ items: z.array(CatalogItem), nextCursor: z.string().nullable() });
export type CatalogResponse = z.infer<typeof CatalogResponse>;

export const CastSummary = z.object({
  slug: z.string(),
  name: z.string(),
  imageUrl: z.string().nullable(),
  productCount: z.int().nonnegative(),
});
export type CastSummary = z.infer<typeof CastSummary>;
export const CastListResponse = z.object({ items: z.array(CastSummary) });

export const CastDetail = z.object({
  id: z.uuid(),
  slug: z.string(),
  name: z.string(),
  bio: z.string().nullable(),
  imageUrl: z.string().nullable(),
  following: z.boolean(),
  products: z.array(CatalogItem),
});
export type CastDetail = z.infer<typeof CastDetail>;

export const FollowRequest = z.object({ notify: z.boolean().default(false) }).strict();
export const FollowItem = z.object({ castId: z.uuid(), slug: z.string(), name: z.string(), imageUrl: z.string().nullable(), notify: z.boolean() });
export type FollowItem = z.infer<typeof FollowItem>;
export const FollowListResponse = z.object({ items: z.array(FollowItem) });

export const TrackSummary = z.object({
  id: z.uuid(),
  title: z.string(),
  durationMs: z.int().positive(),
  position: z.int().positive(),
  tags: z.array(z.string()),
  /** Breakdown / jump points (long-form, ADR-0015). Null when the editor did not add any. */
  chapters: z.array(Chapter).nullable(),
});

export const ProductDetail = z.object({
  id: z.uuid(),
  slug: z.string(),
  title: z.string(),
  description: z.string().nullable(),
  kind: ProductKind,
  artworkUrl: z.string().nullable(),
  /** Artwork colour `#RRGGBB` for the page ground (ADR-0048 §2); null until computed. */
  artColor: ArtColor.nullable().default(null),
  cast: CastRef,
  tracks: z.array(TrackSummary),
  durationMs: z.int().nonnegative(),
  /** Store product ids per platform. Prices must be read from the store SDK, never from here. */
  skuIds: z.object({ apple: z.string().nullable(), google: z.string().nullable() }),
  /** Web (Stripe) display price, server-defined. */
  webPrice: z.object({ amount: z.int().nonnegative(), currency: z.literal("JPY"), taxIncluded: z.literal(true) }).nullable(),
  ownedTrackIds: z.array(z.uuid()),
  purchasable: z.boolean(),
  previewUrl: z.url().nullable(),
  /** Premium (photobook + voice) only; null for other kinds (ADR-0018). */
  photobook: PhotobookInfo.nullable(),
  /** Purchase bonuses (ADR-0022): reviewed, unblocked items, titles only. Empty while FEATURE_BONUS_CONTENT is off. */
  bonuses: z.array(BonusTeaser),
  /** The signed-in buyer may open this product's bonuses (has_bonus_access: a paid order of this product). */
  bonusAccess: z.boolean(),
  /**
   * File downloads on the Web (ADR-0023): what buyers of this product may keep (the rights holder
   * allowed it). Both false while FEATURE_FILE_DOWNLOAD is off. The app does not show this.
   */
  fileDownload: z.object({ audio: z.boolean(), photos: z.boolean() }),
});
export type ProductDetail = z.infer<typeof ProductDetail>;

export const CheckoutRequest = z.object({
  productId: z.uuid(),
  idempotencyKey: z.string().min(8).max(128),
}).strict(); // amount/price are never accepted from the client

/** GET /v1/orders/:id — the web purchase confirmation page (B02 for Stripe) polls this. */
export const OrderStatusResponse = z.object({
  orderId: z.uuid(),
  /** pending: payment not confirmed yet; paid: granted; closed: canceled/failed (nothing granted) */
  status: z.enum(["pending", "paid", "closed", "refunded"]),
  product: z.object({ id: z.uuid(), slug: z.string(), title: z.string() }),
  amount: z.int().nonnegative().nullable(),
});
export type OrderStatusResponse = z.infer<typeof OrderStatusResponse>;

export const BillingSyncRequest = z.object({ provider: z.enum(["revenuecat", "stripe"]) }).strict();
export const BillingSyncResponse = z.object({
  status: z.enum(["verified", "pending"]),
  grantedTrackIds: z.array(z.uuid()),
});

export const MediaTicketRequest = z.object({ trackId: z.uuid(), purpose: MediaPurpose }).strict();
export const MediaTicketResponse = z.object({
  /** Fallback form with the ticket in the path. Prefer `stream` so the ticket stays out of URLs/logs. */
  url: z.url(),
  stream: z.object({ url: z.url(), headers: z.object({ authorization: z.string() }) }),
  expiresAt: z.iso.datetime(),
  assetVersion: z.int().positive(),
  /** The server's clock when the ticket was signed: clients time renewals from it, not their own clock. */
  serverTime: z.iso.datetime().optional(),
});
export type MediaTicketResponse = z.infer<typeof MediaTicketResponse>;

export const MediaLicenseRequest = z.object({
  trackId: z.uuid(),
  deviceId: z.string().min(8).max(128),
  assetVersion: z.int().positive().max(2_147_483_647),
}).strict();
export const MediaLicenseResponse = z.object({ license: z.string(), expiresAt: z.iso.datetime(), serverTime: z.iso.datetime() });

// Database int columns: anything above is refused here (400), not by the database.
export const ProgressRequest = z.object({ positionMs: z.int().nonnegative().max(2_147_483_647) }).strict();

export const LibraryQuery = z.object({
  cursor: Cursor.optional(),
  limit: Limit,
  sort: z.enum(["purchased", "played"]).default("purchased"),
}).strict();

/**
 * One row per track the user has ever been granted (L01). Metadata only: no media URL.
 * `grant`: active = playable; revoked = refunded/revoked (DL must be deleted); blocked = playback blocked by admin.
 */
export const LibraryItem = z.object({
  trackId: z.uuid(),
  title: z.string(),
  cast: CastRef,
  durationMs: z.int().positive(),
  artworkUrl: z.string().nullable(),
  /** Artwork colour `#RRGGBB` for the page ground (ADR-0048 §2); null until computed. */
  artColor: ArtColor.nullable().default(null),
  assetVersion: z.int().positive().nullable(),
  positionMs: z.int().nonnegative().nullable(),
  /** Jump points for the player (ADR-0015). */
  chapters: z.array(Chapter).nullable(),
  grant: z.enum(["active", "revoked", "blocked"]),
  purchasedAt: z.iso.datetime(),
  lastPlayedAt: z.iso.datetime().nullable(),
});
export type LibraryItem = z.infer<typeof LibraryItem>;
export const LibraryResponse = z.object({ items: z.array(LibraryItem), nextCursor: z.string().nullable() });
export type LibraryResponse = z.infer<typeof LibraryResponse>;

/**
 * POST /v1/auth/review-login (ADR-0035): the store reviewer's sign-in. The code is the 10-digit one the
 * operator writes in the review notes; ordinary sign-in codes never reach this endpoint's success path.
 */
export const ReviewLoginRequest = z.object({
  email: z.string().trim().min(3).max(254),
  code: z.string().regex(/^\d{6,10}$/),
});
export type ReviewLoginRequest = z.infer<typeof ReviewLoginRequest>;
/** Supabase Auth token hash: the app exchanges it for a session with verifyOtp({ token_hash, type: "magiclink" }). */
export const ReviewLoginResponse = z.object({ tokenHash: z.string().min(1).max(512) });
export type ReviewLoginResponse = z.infer<typeof ReviewLoginResponse>;

