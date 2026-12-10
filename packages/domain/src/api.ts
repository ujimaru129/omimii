import { z } from "zod";
import { MediaPurpose } from "./media-ticket";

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

export const ApiError = z.object({
  error: z.object({ code: ErrorCode, message: z.string(), requestId: z.string() }),
});
export type ApiError = z.infer<typeof ApiError>;

export const Cursor = z.string().max(512);
export const Limit = z.coerce.number().int().min(1).max(50).default(20);

export const CatalogQuery = z.object({
  cursor: Cursor.optional(),
  limit: Limit,
  kind: z.enum(["short", "story", "sleep", "premium"]).optional(),
  cast: z.string().max(64).optional(),
  tags: z.string().max(200).optional(), // comma separated
  q: z.string().max(100).optional(),
});

export const TrackSummary = z.object({
  id: z.uuid(),
  title: z.string(),
  durationMs: z.int().positive(),
  position: z.int().positive(),
  tags: z.array(z.string()),
});

export const ProductDetail = z.object({
  id: z.uuid(),
  slug: z.string(),
  title: z.string(),
  kind: z.enum(["short", "story", "sleep", "premium"]),
  cast: z.object({ slug: z.string(), name: z.string() }),
  tracks: z.array(TrackSummary),
  durationMs: z.int().nonnegative(),
  /** Store product ids per platform. Prices must be read from the store SDK, never from here. */
  skuIds: z.object({ apple: z.string().nullable(), google: z.string().nullable() }),
  /** Web (Stripe) display price, server-defined. */
  webPrice: z.object({ amount: z.int().nonnegative(), currency: z.literal("JPY"), taxIncluded: z.literal(true) }).nullable(),
  ownedTrackIds: z.array(z.uuid()),
  purchasable: z.boolean(),
  previewUrl: z.url().nullable(),
});
export type ProductDetail = z.infer<typeof ProductDetail>;

export const CheckoutRequest = z.object({
  productId: z.uuid(),
  idempotencyKey: z.string().min(8).max(128),
}).strict(); // amount/price are never accepted from the client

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
});
export type MediaTicketResponse = z.infer<typeof MediaTicketResponse>;

export const MediaLicenseRequest = z.object({
  trackId: z.uuid(),
  deviceId: z.string().min(8).max(128),
  assetVersion: z.int().positive(),
}).strict();
export const MediaLicenseResponse = z.object({ license: z.string(), expiresAt: z.iso.datetime(), serverTime: z.iso.datetime() });

export const ProgressRequest = z.object({ positionMs: z.int().nonnegative() }).strict();

export const LibraryItem = z.object({
  trackId: z.uuid(),
  title: z.string(),
  castName: z.string(),
  durationMs: z.int().positive(),
  assetVersion: z.int().positive().nullable(),
  positionMs: z.int().nonnegative().nullable(),
  grant: z.enum(["active", "revoked", "blocked"]),
});
export const LibraryResponse = z.object({ items: z.array(LibraryItem), nextCursor: z.string().nullable() });
