import { z } from "zod";
import { PhotoSource } from "./photobooks";

/**
 * File downloads on the Web (Phase2 P2-9, ADR-0023). Per product, when the rights holder allows it,
 * buyers may keep the voice tracks (the delivery AAC) and the photobook photos (their own copies with
 * the purchase code marked in). Behind FEATURE_FILE_DOWNLOAD (default off). The app does not offer
 * this: it keeps its in-app offline download (ADR-0007).
 */

// ----------------------------------------------------------------------------------- file names
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f"\\/:*?<>|]/g;

/** A file name every OS accepts: no path or control characters, at most 150 characters. */
export function safeFileName(base: string, ext: string): string {
  const cleaned = base.normalize("NFC").replace(UNSAFE, "_").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  const chars = Array.from(cleaned || "file");
  const max = 150 - ext.length - 1;
  return `${chars.slice(0, max).join("").trim()}.${ext}`;
}

const pad = (n: number, width: number) => String(n).padStart(width, "0");

/** "<product> 01 <track>.m4a" */
export function audioFileName(productTitle: string, position: number, trackTitle: string): string {
  return safeFileName(`${productTitle} ${pad(position, 2)} ${trackTitle}`, "m4a");
}
/** "<product> 001.jpg" */
export function photoFileName(productTitle: string, position: number): string {
  return safeFileName(`${productTitle} ${pad(position, 3)}`, "jpg");
}
/** "<product> 写真.zip" (made in the browser from the buyer's own copies). */
export function photosZipName(productTitle: string): string {
  return safeFileName(`${productTitle} 写真`, "zip");
}

// ----------------------------------------------------------------------------------- buyer API
export const FileAudioItem = z.object({
  trackId: z.uuid(),
  position: z.int().positive(),
  title: z.string(),
  durationMs: z.int().nonnegative(),
  bytes: z.int().positive().nullable(),
  fileName: z.string(),
  /** false: not owned any more (refunded part of a set) or stopped by the rights holder. */
  available: z.boolean(),
});
export type FileAudioItem = z.infer<typeof FileAudioItem>;

export const FilePhotoItem = z.object({
  photoId: z.uuid(),
  position: z.int().positive(),
  fileName: z.string(),
  available: z.boolean(),
});
export type FilePhotoItem = z.infer<typeof FilePhotoItem>;

/** GET /v1/products/:id/files */
export const ProductFiles = z.object({
  productId: z.uuid(),
  slug: z.string(),
  title: z.string(),
  audio: z.object({ allowed: z.boolean(), items: z.array(FileAudioItem) }),
  photos: z.object({
    allowed: z.boolean(),
    /** The buyer's marked copies: "preparing" right after a purchase (fetch again in a few seconds). */
    status: z.enum(["ready", "preparing", "failed"]),
    zipName: z.string(),
    items: z.array(FilePhotoItem),
  }),
});
export type ProductFiles = z.infer<typeof ProductFiles>;

/** GET /v1/files — the caller's products that offer file downloads (Web library entry point). */
export const FileProductSummary = z.object({
  productId: z.uuid(),
  slug: z.string(),
  title: z.string(),
  audio: z.boolean(),
  photos: z.boolean(),
});
export type FileProductSummary = z.infer<typeof FileProductSummary>;

/** POST /v1/products/:id/files/download */
export const FileDownloadRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("audio"), trackId: z.uuid() }).strict(),
  z.object({ kind: z.literal("photo"), photoId: z.uuid() }).strict(),
  /** Every available photo, for a ZIP made in the browser. */
  z.object({ kind: z.literal("photos") }).strict(),
]);
export type FileDownloadRequest = z.infer<typeof FileDownloadRequest>;

export const DownloadFile = PhotoSource.extend({ name: z.string() });
export type DownloadFile = z.infer<typeof DownloadFile>;
export const FileDownloadResponse = z.object({ files: z.array(DownloadFile), expiresAt: z.iso.datetime() });
export type FileDownloadResponse = z.infer<typeof FileDownloadResponse>;

// ----------------------------------------------------------------------------------- CMS
// eslint-disable-next-line no-control-regex
const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;

/** PUT /v1/admin/products/:id/file-download — widening waits for a second staff member. */
export const AdminFileDownloadSet = z.object({
  audio: z.boolean(),
  photos: z.boolean(),
  rightsRef: z.string().trim().max(200).regex(NO_CONTROL, "control characters are not allowed").optional(),
}).strict();
export const AdminFileDownloadReview = z.object({ approved: z.boolean(), note: z.string().trim().max(500).optional() }).strict()
  .refine((b) => b.approved || (b.note ?? "").length >= 3, { message: "a reason is required to reject", path: ["note"] });

export interface AdminFileDownload {
  productId: string;
  /** FEATURE_FILE_DOWNLOAD: while off, buyers see no downloads whatever is set here. */
  enabled: boolean;
  /** What this kind of product can offer (no voice in photobook-only; photos need a photobook). */
  applicable: { audio: boolean; photos: boolean };
  audio: boolean;
  photos: boolean;
  rightsRef: string | null;
  approvedAt: string | null;
  pending: { audio: boolean; photos: boolean; rightsRef: string; requestedAt: string; requestedByMe: boolean } | null;
  reviewNote: string | null;
  /** Downloads in the last 30 days (all buyers; a ZIP of photos counts once). */
  downloads30d: number;
}
