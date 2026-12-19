import { z } from "zod";
import { ProductKind } from "./api";
import { type Chapter, Chapters } from "./chapters";

/** CMS API contract (/v1/admin/*). Every call needs a staff role AND an MFA (aal2) session. */

export const StaffRole = z.enum(["admin", "editor", "finance", "support"]);
export type StaffRole = z.infer<typeof StaffRole>;

const Slug = z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/, "lowercase letters, digits and hyphens");
const Text = (max: number) => z.string().trim().min(1).max(max);
const OptText = (max: number) => z.string().trim().max(max).nullable().optional();
const Tags = z.array(z.string().trim().min(1).max(20)).max(10);
const When = z.iso.datetime({ offset: true }).nullable().optional();
const Version = z.int().positive().max(2_147_483_647);

export const AdminCastCreate = z.object({ slug: Slug, name: Text(60), bio: OptText(2000) }).strict();
export const AdminCastUpdate = z.object({ name: Text(60).optional(), bio: OptText(2000), published: z.boolean().optional() }).strict();

export const AdminTrackCreate = z.object({ castId: z.uuid(), title: Text(120), description: OptText(4000), tags: Tags.default([]) }).strict();
export const AdminTrackUpdate = z.object({ title: Text(120).optional(), description: OptText(4000), tags: Tags.optional(), chapters: Chapters.nullable().optional() }).strict();

export const AdminProductCreate = z.object({
  slug: Slug,
  title: Text(120),
  description: OptText(4000),
  castId: z.uuid(),
  kind: ProductKind,
  priceJpy: z.int().min(0).max(100_000),
  saleStartsAt: When,
  saleEndAt: When,
}).strict();
export const AdminProductUpdate = z.object({
  expectedVersion: Version,
  title: Text(120).optional(),
  description: OptText(4000),
  kind: ProductKind.optional(),
  priceJpy: z.int().min(0).max(100_000).optional(),
  saleStartsAt: When,
  saleEndAt: When,
}).strict();
export const AdminProductTracks = z.object({ expectedVersion: Version, trackIds: z.array(z.uuid()).min(1).max(20) }).strict();
export const AdminVersioned = z.object({ expectedVersion: Version }).strict();
export const AdminDelist = z.object({ reason: Text(500) }).strict();
/** Sold only on download cards (ADR-0040 §10), or also in the store. Both ways, any time. */
export const AdminCardOnly = z.object({ cardOnly: z.boolean(), expectedVersion: Version }).strict();
/**
 * Corrects the wording of a product on sale (or delisted) without stopping sales: typos and
 * notation only (ADR-0039). `from` is the text the editor saw; a different current text is a
 * conflict, so two people cannot overwrite each other. Price, kind, tracks and files stay locked.
 */
export const AdminTextCorrection = z.object({
  from: z.object({ title: z.string(), description: z.string().nullable() }).strict(),
  title: Text(120),
  description: z.string().trim().max(4000).nullable(),
  reason: z.string().trim().min(5).max(300),
}).strict();
export const AdminProductCorrection = AdminTextCorrection;
/** The same wording fix for a track in a product on sale (its title shows in buyers' libraries). */
export const AdminTrackCorrection = AdminTextCorrection;

export const SkuProvider = z.enum(["apple", "google", "stripe"]);
export const AdminSkuCreate = z.object({
  provider: SkuProvider,
  externalId: z.string().trim().regex(/^[A-Za-z0-9._-]{3,100}$/),
  environment: z.enum(["any", "sandbox", "production"]),
}).strict();
export const AdminSkuUpdate = z.object({ active: z.boolean() }).strict();

/**
 * Master upload (SPEC 6): lossless 48 kHz / 24-bit / stereo as WAV (PCM) or FLAC. FLAC carries the
 * same samples in roughly half the bytes. The browser hashes the file; the worker verifies the hash
 * and that the file really is the declared container.
 */
/** Single PUT. 180 min of 48 kHz / 24-bit stereo WAV is 3.11 GB, so long-form masters fit (ADR-0015). */
export const MASTER_MAX_BYTES = 4 * 1024 ** 3;
export const MASTER_CONTENT_TYPES = {
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
} as const;
export type MasterContentType = keyof typeof MASTER_CONTENT_TYPES;
export type MasterFormat = (typeof MASTER_CONTENT_TYPES)[MasterContentType];
export const AdminMasterUpload = z.object({
  trackId: z.uuid(),
  bytes: z.int().positive().max(MASTER_MAX_BYTES),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  contentType: z.enum(Object.keys(MASTER_CONTENT_TYPES) as [MasterContentType, ...MasterContentType[]]),
}).strict();
export const AdminMasterComplete = z.object({
  previewStartSec: z.int().min(0).max(36_000).default(0),
  previewSeconds: z.int().min(30).max(90).default(60),
}).strict();

/** Stopping playback for existing buyers (SPEC 7): admin only, with the legal/contract basis. */
export const AdminPlaybackBlock = z.object({ basis: z.string().trim().min(10).max(1000) }).strict();
export const AdminPlaybackUnblock = z.object({ note: z.string().trim().min(3).max(1000) }).strict();

export const IMAGE_MAX_BYTES = 5 * 1024 ** 2;
/** prize / shop_item: goods and lottery images (ADR-0031). */
export const ImageTarget = z.enum(["cast", "track", "shop_item", "prize"]);
export type ImageTarget = z.infer<typeof ImageTarget>;
export const AdminImageUpload = z.object({
  target: ImageTarget,
  id: z.uuid(),
  bytes: z.int().positive().max(IMAGE_MAX_BYTES),
  contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
}).strict();
export const AdminImageComplete = z.object({ target: ImageTarget, id: z.uuid(), key: z.string().max(300) }).strict();
export const AdminImageReview = z.object({ target: ImageTarget, id: z.uuid(), approved: z.boolean() }).strict();

export const AdminAssetReview = z.object({ passed: z.boolean(), note: z.string().trim().max(500).optional() }).strict();
export const AdminJobRetry = z.object({ startSec: z.int().min(0).max(36_000), seconds: z.int().min(30).max(90) }).strict().partial();

// ----------------------------------------------------------------------------------- responses
export type AssetState = "uploading" | "queued" | "processing" | "ready" | "failed";
export type JobState = "queued" | "processing" | "ready" | "failed";
export type ContentStatus = "draft" | "review" | "published" | "delisted";

export interface AdminMe {
  userId: string;
  roles: StaffRole[];
  mfa: boolean;
}

export interface AdminAsset {
  id: string;
  kind: "master" | "delivery" | "preview";
  version: number;
  state: AssetState;
  bucket: "private" | "public";
  durationMs: number | null;
  bytes: number | null;
  codec: string | null;
  channels: number | null;
  sampleRate: number | null;
  qcPassed: boolean;
  qcAt: string | null;
  qcNote: string | null;
  createdAt: string;
}

export interface AdminJob {
  id: string;
  kind: "probe" | "transcode_delivery" | "make_preview";
  state: JobState;
  attempts: number;
  sourceAssetId: string;
  sourceVersion: number;
  params: Record<string, unknown>;
  result: { warnings?: string[]; loudness?: { integratedLufs: number; truePeakDbtp: number }; problems?: string[] } | null;
  lastError: string | null;
  updatedAt: string;
}

export interface AdminTrack {
  id: string;
  castId: string;
  castName: string;
  title: string;
  description: string | null;
  tags: string[];
  /** Breakdown / jump points (ADR-0015); required for a long-form (sleep) product. */
  chapters: Chapter[] | null;
  durationMs: number | null;
  status: ContentStatus;
  artworkUrl: string | null;
  artworkApproved: boolean;
  playbackBlocked: boolean;
  /** Recorded legal/contract basis while blocked. */
  playbackBlockedReason: string | null;
  /** In a product that is not a draft: no new master can be uploaded (buyers would hear it unreviewed). */
  contentLocked: boolean;
  assets: AdminAsset[];
  jobs: AdminJob[];
  products: { id: string; title: string; status: ContentStatus }[];
}

export interface AdminContract {
  id: string;
  adultVerified: boolean;
  startsAt: string;
  endsAt: string | null;
  continuingAccess: boolean;
  termsRef: string;
  active: boolean;
  agencyId: string | null;
  agencyName: string | null;
  /** Royalty rate in basis points (3000 = 30%); null = not agreed. */
  royaltyBps: number | null;
  /** Months from each product's first publication; null = no limit. */
  royaltyMonths: number | null;
  royaltyBase: "net" | "gross";
  withholding: boolean;
  /** Rate for download cards, on the list price (ADR-0040 §15); null = the royalty rate. */
  cardRoyaltyBps: number | null;
}

export interface AdminCast {
  id: string;
  slug: string;
  name: string;
  bio: string | null;
  imageUrl: string | null;
  imageApproved: boolean;
  published: boolean;
  productCount: number;
  trackCount: number;
  contractActive: boolean;
  adultVerified: boolean;
}

export interface AdminCastDetail extends AdminCast {
  contracts: AdminContract[] | null; // null when the caller may not see contracts
  tracks: { id: string; title: string; durationMs: number | null; status: ContentStatus; deliveryReady: boolean; previewReady: boolean }[];
}

export interface AdminProductSummary {
  id: string;
  slug: string;
  title: string;
  kind: z.infer<typeof ProductKind>;
  status: ContentStatus;
  version: number;
  priceJpy: number;
  castName: string;
  trackCount: number;
  updatedAt: string;
  /** Sold only on download cards: not listed, not bought in the store (ADR-0040 §10). */
  cardOnly: boolean;
}

export interface AdminProductDetail extends AdminProductSummary {
  description: string | null;
  castId: string;
  compositionFrozen: boolean;
  saleStartsAt: string | null;
  saleEndAt: string | null;
  publishedAt: string | null;
  tracks: { id: string; position: number; title: string; durationMs: number | null; deliveryReady: boolean; previewReady: boolean; artworkApproved: boolean }[];
  skus: { id: string; provider: "apple" | "google" | "stripe"; externalId: string; environment: string; active: boolean }[];
  approvals: { approver: string; approvedAt: string; mine: boolean }[];
  /** Unmet publish conditions for this environment (empty = publishable). */
  blockers: string[];
}

export interface AdminOverview {
  products: Record<ContentStatus, number>;
  reviewQueue: AdminProductSummary[];
  failedJobs: (AdminJob & { trackId: string; trackTitle: string })[];
  pendingQc: { assetId: string; kind: "delivery" | "preview"; trackId: string; trackTitle: string; version: number }[];
  /**
   * Casts with products on sale or delisted but no active contract. New sales already stopped by
   * themselves; whether existing buyers keep playback is an admin decision (continuingAccess hints it).
   */
  contractEnded: {
    castId: string;
    castName: string;
    endedAt: string | null;
    continuingAccess: boolean;
    trackCount: number;
    blockedTrackCount: number;
  }[];
}

export interface AdminAuditEntry {
  id: number;
  actor: string | null;
  /** Staff e-mail for display (admin-only view). */
  actorEmail: string | null;
  action: string;
  outcome: "ok" | "denied" | "error";
  entityId: string | null;
  detail: unknown;
  createdAt: string;
}

/** Japanese labels for publish blockers (publish_blockers() in SQL). */
export const PUBLISH_BLOCKER_LABELS: Record<string, string> = {
  composition_not_frozen: "収録内容が確定していない（ストアの販売 ID を登録すると確定します）",
  no_tracks: "トラックがない",
  cast_not_adult_verified: "キャストの成人確認が済んでいない",
  contract_not_active: "キャストの契約期間外",
  cast_not_published_or_image_unapproved: "キャストが非公開、または画像が未審査",
  multi_cast_not_supported_in_phase1: "別キャストのトラックが含まれている（Phase1 は 1 キャストのみ）",
  artwork_unapproved: "トラックのジャケット画像が未審査",
  delivery_asset_not_ready: "配信用の音源を聴いて確認していない",
  preview_asset_not_ready: "試聴を聴いて確認していない",
  sku_inactive_apple: "App Store の販売 ID が無効",
  sku_inactive_google: "Google Play の販売 ID が無効",
  sku_inactive_stripe: "Web（Stripe）の販売 ID が無効",
  second_approval_missing: "公開する人とは別の担当者の承認がない",
  sleep_needs_one_track: "長尺（睡眠）はトラック 1 本だけ",
  sleep_duration_out_of_range: "長尺（睡眠）の音源が 60〜120 分ではない",
  sleep_chapters_missing: "長尺（睡眠）の内訳（チャプター）がない、または音源の長さと合わない",
  sleep_not_enabled: "長尺（睡眠）の販売が有効になっていない（FEATURE_SLEEP_SHELF）",
  photobook_no_photos: "写真集に写真がない",
  photobook_photo_not_ready: "処理中・失敗した写真がある",
  photobook_photo_unapproved: "未審査・差し戻しの写真がある",
  photobook_alt_missing: "写真の説明（読み上げ用）が未入力",
  photobook_photo_blocked: "掲載を止めた写真が含まれている",
  photobook_no_sample: "公開サンプルの写真が選ばれていない",
  photo_rights_missing: "写真の権利（契約）が登録されていない",
  photo_rights_not_active: "写真の権利の期間外",
  photobook_not_enabled: "写真集の販売が有効になっていない（FEATURE_PHOTOBOOK_VIEWER）",
};
