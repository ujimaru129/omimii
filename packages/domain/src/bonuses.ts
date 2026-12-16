import { z } from "zod";
import { PhotoSource } from "./photobooks";

/**
 * Purchase bonuses (Phase2 P2-8, ADR-0022): wallpapers, voice and video that come with a product,
 * for everyone who owns it. Wallpapers can be saved (the buyer's own copy with the purchase code
 * marked in, ADR-0021); voice and video play in the app / site only, and the app may keep them in its
 * private storage for offline play under a signed license (ADR-0027). All files are private and
 * served with short-lived media tickets. Behind FEATURE_BONUS_CONTENT (default off).
 */

export const BONUS_KINDS = ["wallpaper", "audio", "video"] as const;
export const BonusKind = z.enum(BONUS_KINDS);
export type BonusKind = z.infer<typeof BonusKind>;
export const BONUS_KIND_LABEL: Record<BonusKind, string> = { wallpaper: "壁紙", audio: "ボイス", video: "動画" };

export const BONUSES_MAX = 30;
export const BONUS_TITLE_MAX = 60;
export const BONUS_DESCRIPTION_MAX = 500;
/** Upload limits per kind: a wallpaper image, a lossless voice master (as for tracks), a video master. */
export const BONUS_MASTER_MAX_BYTES: Record<BonusKind, number> = {
  wallpaper: 40 * 1024 ** 2,
  audio: 2 * 1024 ** 3,
  video: 4 * 1024 ** 3,
};
/** Longest voice / video bonus (minutes): the worker refuses longer masters. */
export const BONUS_MAX_MINUTES = 60;
/** Processed sizes: wallpapers keep up to this long edge (a current large phone is 2868 px). */
export const BONUS_WALLPAPER_LONG_EDGE = 3000;
export const BONUS_VIDEO_LONG_EDGE = 1920;
export const BONUS_CONTENT_TYPES = {
  wallpaper: { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" },
  audio: { "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/flac": "flac", "audio/x-flac": "flac" },
  video: { "video/mp4": "mp4", "video/quicktime": "mov" },
} as const satisfies Record<BonusKind, Record<string, string>>;
export type BonusContentType = { [K in BonusKind]: keyof (typeof BONUS_CONTENT_TYPES)[K] }[BonusKind];

export function bonusExtension(kind: BonusKind, contentType: string): string | null {
  return (BONUS_CONTENT_TYPES[kind] as Record<string, string>)[contentType] ?? null;
}

// eslint-disable-next-line no-control-regex
const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
// eslint-disable-next-line no-control-regex
const NO_CONTROL_EXCEPT_NEWLINE = /^[^\u0000-\u0009\u000b-\u001f\u007f]*$/;

// ----------------------------------------------------------------------------------- CMS input
export const AdminBonusUpload = z.object({
  productId: z.uuid(),
  kind: BonusKind,
  bytes: z.int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  contentType: z.string().max(40),
}).strict().superRefine((b, ctx) => {
  if (!bonusExtension(b.kind, b.contentType)) ctx.addIssue({ code: "custom", message: `unsupported format for ${b.kind}`, path: ["contentType"] });
  if (b.bytes > BONUS_MASTER_MAX_BYTES[b.kind]) ctx.addIssue({ code: "custom", message: "file too large", path: ["bytes"] });
});
export type AdminBonusUpload = z.infer<typeof AdminBonusUpload>;
export const AdminBonusText = z.object({
  title: z.string().trim().min(1).max(BONUS_TITLE_MAX).regex(NO_CONTROL, "control characters are not allowed"),
  description: z.string().trim().min(1).max(BONUS_DESCRIPTION_MAX).regex(NO_CONTROL_EXCEPT_NEWLINE, "control characters are not allowed"),
  rightsRef: z.string().trim().min(1).max(200).regex(NO_CONTROL, "control characters are not allowed"),
}).strict();
export const AdminBonusReview = z.object({ approved: z.boolean(), note: z.string().trim().max(500).optional() }).strict()
  .refine((b) => b.approved || (b.note ?? "").length >= 3, { message: "a reason is required to reject", path: ["note"] });
export const AdminBonusReorder = z.object({ bonusIds: z.array(z.uuid()).min(1).max(BONUSES_MAX) }).strict();
export const AdminBonusBlock = z.object({ basis: z.string().trim().min(10).max(1000) }).strict();
export const AdminBonusUnblock = z.object({ note: z.string().trim().min(3).max(1000) }).strict();

// ----------------------------------------------------------------------------------- CMS output
export type BonusState = "uploading" | "queued" | "processing" | "ready" | "failed";

export interface AdminBonus {
  id: string;
  kind: BonusKind;
  position: number;
  title: string | null;
  description: string | null;
  rightsRef: string | null;
  state: BonusState;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  masterBytes: number;
  mediaBytes: number | null;
  /** Uploaded by the viewer: they cannot review it themselves. */
  uploadedByMe: boolean;
  approved: boolean;
  reviewedAt: string | null;
  reviewNote: string | null;
  /** Buyers have had it: no delete, no withdrawal, no text change (an admin can block it). */
  released: boolean;
  blocked: boolean;
  blockedReason: string | null;
  /** A digital lottery prize (ADR-0031): buyers of the product do not get it. */
  lotteryOnly: boolean;
  /** Short-lived signed URLs for reviewers (null until processed). */
  mediaUrl: string | null;
  thumbUrl: string | null;
  lastError: string | null;
}

export interface AdminBonuses {
  productId: string;
  /** FEATURE_BONUS_CONTENT: while off, reviewed bonuses are not shown to buyers. */
  enabled: boolean;
  items: AdminBonus[];
}

// ----------------------------------------------------------------------------------- public API
/** Product page (P01/W01): what comes with the product. Titles only, no media before purchase. */
export const BonusTeaser = z.object({ kind: BonusKind, title: z.string() });
export type BonusTeaser = z.infer<typeof BonusTeaser>;

export const BonusItem = z.object({
  id: z.uuid(),
  kind: BonusKind,
  title: z.string(),
  description: z.string(),
  /** false: stopped for existing buyers (rights / legal); shown as a placeholder without media. */
  available: z.boolean(),
  width: z.int().positive().nullable(),
  height: z.int().positive().nullable(),
  durationMs: z.int().positive().nullable(),
  /**
   * Wallpaper: the buyer's own copy (purchase code marked in) to show and save — null while it is
   * being prepared. Voice / video: the file to play in the app (not offered for saving).
   */
  media: PhotoSource.nullable(),
  /** Wallpaper thumbnail / video poster. */
  thumb: PhotoSource.nullable(),
  /** The file may be saved to the device (wallpapers only). */
  saveable: z.boolean(),
  /** Size of `media` in bytes for voice / video (offline storage check, ADR-0027); null otherwise. */
  bytes: z.int().positive().nullable(),
});
export type BonusItem = z.infer<typeof BonusItem>;

export const BonusListResponse = z.object({
  productId: z.uuid(),
  slug: z.string(),
  title: z.string(),
  items: z.array(BonusItem),
  /** Wallpaper copies: "preparing" right after a purchase (fetch again in a few seconds). */
  status: z.enum(["ready", "preparing", "failed"]),
  expiresAt: z.iso.datetime(),
});
export type BonusListResponse = z.infer<typeof BonusListResponse>;

export function bonusSummary(items: Array<{ kind: BonusKind }>): string {
  const n = (k: BonusKind) => items.filter((i) => i.kind === k).length;
  return BONUS_KINDS.filter((k) => n(k) > 0).map((k) => `${BONUS_KIND_LABEL[k]}${n(k)}点`).join("・");
}

/** Wallpaper file name for saving, e.g. "wallpaper-<item>.jpg" (no names or codes in it). */
export function bonusFileName(itemId: string): string {
  return `wallpaper-${itemId.slice(0, 8)}.jpg`;
}

/** Kinds the app may keep offline in its private storage (ADR-0027). Wallpapers go to Photos instead. */
export const BONUS_OFFLINE_KINDS: readonly BonusKind[] = ["audio", "video"];
export const bonusKeptOffline = (b: { kind: BonusKind; available: boolean }) => b.available && BONUS_OFFLINE_KINDS.includes(b.kind);

export const BonusLicenseRequest = z.object({ deviceId: z.string().min(8).max(128) }).strict();
export const BonusLicenseResponse = z.object({ license: z.string(), expiresAt: z.iso.datetime(), serverTime: z.iso.datetime() });
export type BonusLicenseResponse = z.infer<typeof BonusLicenseResponse>;
