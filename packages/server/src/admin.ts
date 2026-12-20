import { randomUUID } from "node:crypto";
import {
  AdminAssetReview,
  type AdminAsset,
  AdminAuditQuery,
  type AdminCast,
  AdminCastCreate,
  type AdminCastDetail,
  AdminCastUpdate,
  AdminCardOnly,
  AdminDelist,
  AdminImageComplete,
  AdminImageReview,
  isPhotobookKind,
  AdminImageUpload,
  type AdminJob,
  AdminJobRetry,
  AdminMasterComplete,
  AdminMasterUpload,
  AdminPlaybackBlock,
  AdminPlaybackUnblock,
  MASTER_CONTENT_TYPES,
  type AdminMe,
  type AdminOverview,
  AdminProductCreate,
  type AdminProductDetail,
  type AdminProductSummary,
  AdminProductTracks,
  AdminProductCorrection,
  AdminTrackCorrection,
  AdminProductUpdate,
  AdminSkuCreate,
  AdminSkuUpdate,
  type AdminTrack,
  AdminTrackCreate,
  AdminTrackUpdate,
  AdminVersioned,
  AdminAgencyCreate,
  AdminAgencyUpdate,
  AdminContact,
  AdminRoyaltyClose,
  AdminRoyaltyAdjustment,
  AdminPayoutAck,
  AdminPayoutImport,
  AdminEventQuery,
  AdminEventRequeue,
  AdminOrderQuery,
  AdminOrderReview,
  salesCsv,
  SalesQuery,
  AdminSettlementSettings,
  filterRoyaltyRows,
  MonthParam,
  royaltyCsv,
  RoyaltyBase,
  type BillingEnvironment,
  IMAGE_MAX_BYTES,
  type StaffRole,
  chapterProblems,
  type AdminPhotobook,
  AdminPhotoAlt,
  AdminPhotoBlock,
  AdminPhotoReorder,
  AdminPhotoReview,
  AdminPhotoRightsInput,
  AdminPhotoSample,
  AdminPhotoSpread,
  AdminTrackScenes,
  AdminPhotoUnblock,
  AdminPhotoUpload,
  AdminBonusBlock,
  AdminBonusReorder,
  AdminBonusReview,
  AdminBonusText,
  AdminBonusUnblock,
  AdminBonusUpload,
  type AdminBonuses,
  type AdminFileDownload,
  AdminFileDownloadReview,
  AdminFileDownloadSet,
  type BonusKind,
  bonusExtension,
  PHOTO_CONTENT_TYPES,
} from "@mimii/domain";
import type pg from "pg";
import { z } from "zod";
import { requireStaff, requireUser, type AuthUser, type JwtVerifier } from "./auth";
import { shopAdminRoutes } from "./admin-shop";
import { loadAuditPage } from "./audit";
import { cardAdminRoutes } from "./cards";
import { type Db, withTx } from "./db";
import { AppError, fromDbError } from "./errors";
import { handle, json, readJson } from "./http";
import { loadSalesCsvRows, loadSalesReport } from "./insights";
import { billingAttention, loadBillingEvents, loadOrder, queryKind, searchOrders } from "./orders";
import { rateLimit } from "./ratelimit";
import { importPayoutReport, loadPayoutIssues, loadPayoutReports } from "./payouts";
import { addMonths, currentSettings, jstMonth, loadAgencies, loadMonths, loadPayees, loadStatement, monthDate } from "./royalties";
import type { ObjectStore } from "./storage";

/**
 * CMS API (/v1/admin/*). Authorization is decided here from staff_roles + MFA on every request;
 * hiding buttons in the admin UI is not authorization (kit CLAUDE.md). Every write is audited in the
 * same transaction, and denials are audited by requireStaff.
 */
export interface AdminDeps {
  db: Db;
  verifyJwt: JwtVerifier;
  environment: BillingEnvironment;
  /** Public bucket base URL (previews/, artwork/). */
  publicBaseUrl: string;
  store: ObjectStore;
  /** Require a second approver before publishing (SPEC 7 二者承認推奨). Default true. */
  requireDualApproval?: boolean;
  /** Phase2 long-form (FEATURE_SLEEP_SHELF, default off): without it, sleep products cannot be published (ADR-0015). */
  longFormEnabled?: boolean;
  /** Phase2 premium photobooks (FEATURE_PHOTOBOOK_VIEWER, default off): premium cannot be published without it (ADR-0018). */
  photobookEnabled?: boolean;
  /** Phase2 purchase bonuses (FEATURE_BONUS_CONTENT, default off): shown to the CMS so editors know buyers cannot see them yet (ADR-0022). */
  bonusEnabled?: boolean;
  /** FEATURE_FILE_DOWNLOAD (ADR-0023): shown in the CMS; the setting can be prepared while off. */
  fileDownloadEnabled?: boolean;
  /** FEATURE_SHOP_GOODS or FEATURE_SHOP_LOTTERY (ADR-0031): shown in the CMS; items can be prepared while off. */
  shopEnabled?: boolean;
  /** Download cards (ADR-0040): the flag is shown in the CMS; batches can be issued and printed while off. */
  downloadCardsEnabled?: boolean;
  /** CARD_CODE_SECRET: needed to issue cards and to export the printer's list. */
  cardCodeSecret?: Uint8Array | undefined;
  /** For the QR links in the printer's list. */
  webBaseUrl?: string;
  log?: (msg: string, fields: Record<string, unknown>) => void;
}

const uuid = z.uuid();
const MASTER_UPLOAD_TTL = 3600;
const IMAGE_UPLOAD_TTL = 900;
const LISTEN_TTL = 300;

type Q = Pick<pg.Pool, "query"> | pg.PoolClient;
const audit = (q: Q, actor: string, action: string, entity: string | null, detail: unknown) =>
  q.query("select public.audit($1,$2,$3,$4)", [actor, action, entity, JSON.stringify(detail ?? {})]);

/** Maps constraint violations and trigger messages to API errors. */
function dbError(err: unknown): unknown {
  const mapped = fromDbError(err);
  if (mapped) return mapped;
  const e = err as { code?: string; message?: string; constraint?: string };
  if (e?.code === "23505") return new AppError("conflict", `already exists${e.constraint ? ` (${e.constraint})` : ""}`);
  if (e?.code === "23514" || e?.code === "23502" || e?.code === "22P02") return new AppError("invalid_input", "value not allowed");
  if (e?.code === "23503") return new AppError("invalid_input", "referenced row does not exist");
  if (e?.code === "P0001" && e.message) {
    if (/composition frozen|immutable after freeze/i.test(e.message)) return new AppError("conflict", "composition_frozen: " + e.message);
    if (/without tracks/i.test(e.message)) return new AppError("conflict", "empty_composition: " + e.message);
  }
  return err;
}

async function staff(deps: AdminDeps, req: Request, roles: StaffRole[], action: string): Promise<AuthUser> {
  const user = await requireUser(req, deps.verifyJwt);
  await requireStaff(deps.db, user, roles, action);
  return user;
}

/** First row of a statement that always returns one (INSERT ... RETURNING, UPDATE ... RETURNING). */
function one<T>(rows: T[]): T {
  const r = rows[0];
  if (r === undefined) throw new AppError("internal", "expected a row");
  return r;
}

const iso = (d: Date | string | null | undefined) => (d == null ? null : new Date(d).toISOString());

// ------------------------------------------------------------------------------------- readers
async function rolesOf(db: Db, userId: string): Promise<StaffRole[]> {
  const r = await db.query<{ role: StaffRole }>("select role from public.staff_roles where user_id = $1 order by role", [userId]);
  return r.rows.map((x) => x.role);
}

function mapAsset(a: Record<string, unknown>): AdminAsset {
  return {
    id: a.id as string,
    kind: a.kind as AdminAsset["kind"],
    version: a.version as number,
    state: a.state as AdminAsset["state"],
    bucket: a.bucket as AdminAsset["bucket"],
    durationMs: (a.duration_ms as number | null) ?? null,
    bytes: a.bytes == null ? null : Number(a.bytes),
    codec: (a.codec as string | null) ?? null,
    channels: (a.channels as number | null) ?? null,
    sampleRate: (a.sample_rate as number | null) ?? null,
    qcPassed: a.qc_passed as boolean,
    qcAt: iso(a.qc_at as Date | null),
    qcNote: (a.qc_note as string | null) ?? null,
    createdAt: iso(a.created_at as Date) as string,
  };
}

function mapJob(j: Record<string, unknown>): AdminJob {
  return {
    id: j.id as string,
    kind: j.kind as AdminJob["kind"],
    state: j.state as AdminJob["state"],
    attempts: j.attempts as number,
    sourceAssetId: j.source_asset_id as string,
    sourceVersion: j.source_version as number,
    params: (j.params as Record<string, unknown>) ?? {},
    result: (j.result as AdminJob["result"]) ?? null,
    lastError: (j.last_error as string | null) ?? null,
    updatedAt: iso(j.updated_at as Date) as string,
  };
}

/** Latest-version readiness per track: delivery and preview both ready AND reviewed. */
const READY_SQL = (kind: "delivery" | "preview", t = "t") =>
  `exists (select 1 from public.assets a where a.track_id = ${t}.id and a.kind = '${kind}' and a.state = 'ready' and a.qc_passed)`;

async function productSummaries(db: Db, where: string, params: unknown[]): Promise<AdminProductSummary[]> {
  const r = await db.query(
    `select p.id, p.slug, p.title, p.kind, p.status, p.version, p.price_jpy, p.updated_at, p.card_only, c.name as cast_name,
            (select count(*) from public.product_tracks pt where pt.product_id = p.id)::int as track_count
       from public.products p join public.casts c on c.id = p.cast_id
      ${where}
      order by p.updated_at desc limit 200`,
    params,
  );
  return r.rows.map((p) => ({
    id: p.id, slug: p.slug, title: p.title, kind: p.kind, status: p.status, version: p.version, priceJpy: p.price_jpy,
    castName: p.cast_name, trackCount: p.track_count, updatedAt: iso(p.updated_at) as string, cardOnly: p.card_only,
  }));
}

async function loadProductDetail(deps: AdminDeps, id: string, viewer: string): Promise<AdminProductDetail> {
  const [summary] = await productSummaries(deps.db, "where p.id = $1", [id]);
  if (!summary) throw new AppError("not_found", "product");
  const p = (await deps.db.query(
    "select description, cast_id, composition_frozen_at, sale_starts_at, sale_end_at, published_at from public.products where id = $1",
    [id],
  )).rows[0];
  const tracks = await deps.db.query(
    `select t.id, pt.position, t.title, t.duration_ms, t.artwork_approved,
            ${READY_SQL("delivery")} as delivery_ready, ${READY_SQL("preview")} as preview_ready
       from public.product_tracks pt join public.tracks t on t.id = pt.track_id
      where pt.product_id = $1 order by pt.position`,
    [id],
  );
  const skus = await deps.db.query(
    "select id, provider, external_id, environment, active from public.skus where product_id = $1 and provider <> 'card' order by provider, created_at",
    [id],
  );
  // Approvals are bound to a version. Publishing bumps the version, so for a published product show
  // the approvals of the latest approved version (the one that went live) instead of an empty list.
  const published = summary.status === "published";
  const approvals = await deps.db.query<{ approver: string; approved_at: Date }>(
    published
      ? `select approver, approved_at from public.product_approvals
          where product_id = $1 and product_version = (
            select max(product_version) from public.product_approvals where product_id = $1 and product_version <= $2)
          order by approved_at`
      : "select approver, approved_at from public.product_approvals where product_id = $1 and product_version = $2 order by approved_at",
    [id, summary.version],
  );
  const blockers = (await deps.db.query<{ b: string }>("select b from public.publish_blockers($1,$2) b", [id, deps.environment])).rows.map((r) => r.b);
  const dual = deps.requireDualApproval ?? true;
  if (dual && !published && !approvals.rows.some((a) => a.approver !== viewer)) blockers.push("second_approval_missing");
  if (summary.kind === "sleep" && !published && !deps.longFormEnabled) blockers.push("sleep_not_enabled");
  if (isPhotobookKind(summary.kind) && !published && !deps.photobookEnabled) blockers.push("photobook_not_enabled");
  return {
    ...summary,
    description: p.description,
    castId: p.cast_id,
    compositionFrozen: p.composition_frozen_at != null,
    saleStartsAt: iso(p.sale_starts_at),
    saleEndAt: iso(p.sale_end_at),
    publishedAt: iso(p.published_at),
    tracks: tracks.rows.map((t) => ({
      id: t.id, position: t.position, title: t.title, durationMs: t.duration_ms, deliveryReady: t.delivery_ready,
      previewReady: t.preview_ready, artworkApproved: t.artwork_approved,
    })),
    skus: skus.rows.map((s) => ({ id: s.id, provider: s.provider, externalId: s.external_id, environment: s.environment, active: s.active })),
    approvals: approvals.rows.map((a) => ({ approver: a.approver, approvedAt: iso(a.approved_at) as string, mine: a.approver === viewer })),
    blockers,
  };
}

/** CMS view of a premium product's photos. Private sizes are shown through short-lived signed URLs. */
async function loadAdminPhotobook(deps: AdminDeps, productId: string, viewer: string): Promise<AdminPhotobook> {
  const p = (await deps.db.query<{ kind: string; status: string; version: number; locked: boolean; rights_active: boolean }>(
    `select kind, status, version, public.photos_locked(id) as locked, public.photo_rights_active(id) as rights_active
       from public.products where id = $1`,
    [productId],
  )).rows[0];
  if (!p || !isPhotobookKind(p.kind)) throw new AppError("not_found", "photobook product");
  const photos = await deps.db.query(
    `select ph.*, j.last_error from public.photos ph
       left join public.media_jobs j on j.photo_id = ph.id and j.kind = 'photo_process'
      where ph.product_id = $1 order by ph.position`,
    [productId],
  );
  const canSeeRights = (await deps.db.query<{ ok: boolean }>("select public.staff_has_role($1, $2) as ok", [viewer, ["finance"]])).rows[0]?.ok;
  const rights = canSeeRights
    ? (await deps.db.query(
        `select id, holder, terms_ref, starts_at, ends_at, continuing_access,
                (starts_at <= now() and (ends_at is null or ends_at > now())) as active
           from public.photo_rights where product_id = $1 order by starts_at desc`,
        [productId],
      )).rows.map((r) => ({
        id: r.id, holder: r.holder, termsRef: r.terms_ref, startsAt: iso(r.starts_at) as string, endsAt: iso(r.ends_at),
        continuingAccess: r.continuing_access, active: r.active,
      }))
    : null;
  const signed = (key: string | null) => (key ? deps.store.presignGet("private", key, LISTEN_TTL) : Promise.resolve(null));
  const scenes = await deps.db.query<{ track_id: string; start_ms: number; photo_id: string }>(
    "select track_id, start_ms, photo_id from public.photo_scenes where product_id = $1 order by track_id, start_ms",
    [productId],
  );
  return {
    productId,
    version: p.version,
    scenes: scenes.rows.map((r) => ({ trackId: r.track_id, startMs: r.start_ms, photoId: r.photo_id })),
    locked: p.locked,
    readOnly: p.status === "published" || p.status === "delisted",
    rightsActive: p.rights_active,
    rights,
    photos: await Promise.all(photos.rows.map(async (ph) => ({
      id: ph.id, position: ph.position, altText: ph.alt_text, state: ph.state, width: ph.width, height: ph.height,
      masterBytes: Number(ph.master_bytes), approved: ph.approved, spread: ph.spread, reviewedAt: iso(ph.reviewed_at), reviewNote: ph.review_note,
      sampleUrl: ph.sample_key ? `${deps.publicBaseUrl}/${ph.sample_key}` : null,
      blocked: ph.blocked, blockedReason: ph.blocked_reason,
      thumbUrl: await signed(ph.thumb_key), viewUrl: await signed(ph.view_key),
      lastError: ph.state === "failed" ? (ph.last_error ?? null) : null,
    }))),
  };
}

async function loadTrack(db: Db, id: string): Promise<AdminTrack> {
  const t = (await db.query(
    `select t.*, c.name as cast_name, public.track_content_locked(t.id) as content_locked
       from public.tracks t join public.casts c on c.id = t.cast_id where t.id = $1`,
    [id],
  )).rows[0];
  if (!t) throw new AppError("not_found", "track");
  const assets = await db.query("select * from public.assets where track_id = $1 order by version desc, kind", [id]);
  const jobs = await db.query(
    `select j.*, a.version as source_version from public.media_jobs j join public.assets a on a.id = j.source_asset_id
      where a.track_id = $1 order by a.version desc, j.created_at`,
    [id],
  );
  const products = await db.query(
    `select p.id, p.title, p.status from public.product_tracks pt join public.products p on p.id = pt.product_id where pt.track_id = $1 order by p.created_at`,
    [id],
  );
  return {
    id: t.id, castId: t.cast_id, castName: t.cast_name, title: t.title, description: t.description, tags: t.tags,
    chapters: t.chapters ?? null,
    durationMs: t.duration_ms, status: t.status, artworkUrl: t.artwork_url, artworkApproved: t.artwork_approved,
    playbackBlocked: t.playback_blocked,
    playbackBlockedReason: t.playback_blocked_reason ?? null,
    contentLocked: t.content_locked,
    assets: assets.rows.map(mapAsset),
    jobs: jobs.rows.map(mapJob),
    products: products.rows.map((p) => ({ id: p.id, title: p.title, status: p.status })),
  };
}

const CAST_SQL = `
  select c.id, c.slug, c.name, c.bio, c.image_url, c.image_approved, c.published,
         (select count(*) from public.products p where p.cast_id = c.id)::int as product_count,
         (select count(*) from public.tracks t where t.cast_id = c.id)::int as track_count,
         exists (select 1 from public.cast_contracts k where k.cast_id = c.id and k.starts_at <= now() and (k.ends_at is null or k.ends_at > now())) as contract_active,
         exists (select 1 from public.cast_contracts k where k.cast_id = c.id and k.adult_verified) as adult_verified
    from public.casts c`;

const mapCast = (c: Record<string, unknown>): AdminCast => ({
  id: c.id as string, slug: c.slug as string, name: c.name as string, bio: (c.bio as string | null) ?? null,
  imageUrl: (c.image_url as string | null) ?? null, imageApproved: c.image_approved as boolean, published: c.published as boolean,
  productCount: c.product_count as number, trackCount: c.track_count as number,
  contractActive: c.contract_active as boolean, adultVerified: c.adult_verified as boolean,
});

/** Builds "col = $n" assignments for the keys actually present in a PATCH body. */
function assignments(body: Record<string, unknown>, columns: Record<string, string>, startAt: number) {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [field, column] of Object.entries(columns)) {
    if (!(field in body) || body[field] === undefined) continue;
    values.push(body[field]);
    sets.push(`${column} = $${startAt + values.length - 1}`);
  }
  return { sets, values };
}

function imageSignatureOk(bytes: Uint8Array, contentType: string): boolean {
  const b = (i: number) => bytes[i] ?? -1;
  if (contentType === "image/jpeg") return b(0) === 0xff && b(1) === 0xd8 && b(2) === 0xff;
  if (contentType === "image/png") return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b(i) === v);
  if (contentType === "image/webp") return String.fromCharCode(b(0), b(1), b(2), b(3)) === "RIFF" && String.fromCharCode(b(8), b(9), b(10), b(11)) === "WEBP";
  return false;
}
const IMAGE_EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/** Bonus masters (ADR-0022): the stored file's first bytes must match its declared format. */
function bonusSignatureOk(bytes: Uint8Array, ext: string): boolean {
  const s = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (ext === "jpg") return imageSignatureOk(bytes, "image/jpeg");
  if (ext === "png") return imageSignatureOk(bytes, "image/png");
  if (ext === "webp") return imageSignatureOk(bytes, "image/webp");
  if (ext === "wav") return s(0, 4) === "RIFF" && s(8, 12) === "WAVE";
  if (ext === "flac") return s(0, 4) === "fLaC";
  // ISO BMFF / QuickTime: the first box is ftyp (QuickTime may start with wide / free / mdat / moov).
  if (ext === "mp4") return s(4, 8) === "ftyp";
  if (ext === "mov") return ["ftyp", "wide", "free", "skip", "mdat", "moov"].includes(s(4, 8));
  return false;
}

/** CMS view of a product's bonuses; reviewers get short-lived signed URLs to the processed files. */
async function loadAdminBonuses(deps: AdminDeps, productId: string, viewer: string): Promise<AdminBonuses> {
  const p = (await deps.db.query("select 1 from public.products where id = $1", [productId])).rows[0];
  if (!p) throw new AppError("not_found", "product");
  const rows = (await deps.db.query(
    `select b.*, j.last_error from public.bonus_items b
       left join public.media_jobs j on j.bonus_id = b.id and j.kind = 'bonus_process'
      where b.product_id = $1 order by b.position`,
    [productId],
  )).rows;
  const signed = (key: string | null) => (key ? deps.store.presignGet("private", key, LISTEN_TTL) : Promise.resolve(null));
  return {
    productId,
    enabled: deps.bonusEnabled === true,
    items: await Promise.all(rows.map(async (b) => ({
      id: b.id, kind: b.kind as BonusKind, position: b.position, title: b.title, description: b.description, rightsRef: b.rights_ref,
      state: b.state, width: b.width, height: b.height, durationMs: b.duration_ms,
      masterBytes: Number(b.master_bytes), mediaBytes: b.media_bytes == null ? null : Number(b.media_bytes),
      uploadedByMe: b.uploaded_by === viewer, approved: b.approved, reviewedAt: iso(b.reviewed_at), reviewNote: b.review_note,
      released: b.released_at !== null, blocked: b.blocked, blockedReason: b.blocked_reason, lotteryOnly: b.lottery_only === true,
      mediaUrl: await signed(b.media_key), thumbUrl: await signed(b.thumb_key),
      lastError: b.state === "failed" ? (b.last_error ?? null) : null,
    }))),
  };
}

/** CMS view of a product's file-download setting (ADR-0023). */
async function loadAdminFileDownload(deps: AdminDeps, productId: string, viewer: string): Promise<AdminFileDownload> {
  const p = (await deps.db.query<{ kind: string }>("select kind from public.products where id = $1", [productId])).rows[0];
  if (!p) throw new AppError("not_found", "product");
  const d = (await deps.db.query("select * from public.product_file_downloads where product_id = $1", [productId])).rows[0];
  const n = (await deps.db.query<{ n: number }>(
    "select count(*)::int as n from public.file_downloads where product_id = $1 and created_at > now() - interval '30 days'", [productId],
  )).rows[0]?.n ?? 0;
  return {
    productId,
    enabled: deps.fileDownloadEnabled === true,
    applicable: { audio: p.kind !== "photobook", photos: p.kind === "premium" || p.kind === "photobook" },
    audio: d?.audio ?? false,
    photos: d?.photos ?? false,
    rightsRef: d?.rights_ref ?? null,
    approvedAt: iso(d?.approved_at ?? null),
    pending: d?.pending_by
      ? { audio: d.pending_audio, photos: d.pending_photos, rightsRef: d.pending_rights_ref, requestedAt: d.pending_at.toISOString(), requestedByMe: d.pending_by === viewer }
      : null,
    reviewNote: d?.review_note ?? null,
    downloads30d: n,
  };
}

/** Where each image target keeps its URL and review flag (fixed identifiers, never from input). */
const IMAGE_TABLES = {
  cast: { table: "casts", url: "image_url", approved: "image_approved" },
  track: { table: "tracks", url: "artwork_url", approved: "artwork_approved" },
  shop_item: { table: "shop_items", url: "image_url", approved: "image_approved" },
  prize: { table: "lottery_prizes", url: "image_url", approved: "image_approved" },
} as const;

// ------------------------------------------------------------------------------------- router
type Route = { method: string; pattern: string[]; run: (req: Request, p: Record<string, string>) => Promise<Response> };

export function adminApi(deps: AdminDeps): (req: Request, path: string[]) => Promise<Response> {
  const db = deps.db;
  const E: StaffRole[] = ["editor"]; // admin is implied by staff_has_role
  const F: StaffRole[] = ["finance"];
  const S: StaffRole[] = ["support", "finance"]; // order support: customer data, no payment secrets
  /** ?month=YYYY-MM, default: last month (JST), the one usually being paid. */
  const monthOf = (req: Request) => MonthParam.parse(new URL(req.url).searchParams.get("month") ?? addMonths(jstMonth(), -1));

  const routes: Route[] = [
    // --------------------------------------------------------------- session
    {
      method: "GET", pattern: ["me"], run: async (req) => {
        const user = await requireUser(req, deps.verifyJwt);
        const roles = await rolesOf(db, user.id);
        if (roles.length === 0) {
          await db.query("select public.audit($1,'admin.me',null,$2,'denied')", [user.id, JSON.stringify({ reason: "role" })]);
          throw new AppError("forbidden", "not a staff member");
        }
        return json({ userId: user.id, roles, mfa: user.aal === "aal2" } satisfies AdminMe);
      },
    },
    {
      method: "GET", pattern: ["overview"], run: async (req) => {
        const viewer = await staff(deps, req, E, "admin.overview");
        // Contract details (end date, continuing access) are for admin / finance only, as on the cast page.
        const viewerRoles = await rolesOf(db, viewer.id);
        const seesContracts = viewerRoles.includes("admin") || viewerRoles.includes("finance");
        const counts = await db.query<{ status: string; n: number }>("select status, count(*)::int as n from public.products group by status");
        const products = { draft: 0, review: 0, published: 0, delisted: 0 } as AdminOverview["products"];
        for (const c of counts.rows) products[c.status as keyof typeof products] = c.n;
        const failed = await db.query(
          `select j.*, a.version as source_version, t.id as track_id, t.title as track_title
             from public.media_jobs j join public.assets a on a.id = j.source_asset_id join public.tracks t on t.id = a.track_id
            where j.state = 'failed' order by j.updated_at desc limit 50`,
        );
        const pending = await db.query(
          `select a.id, a.kind, a.version, t.id as track_id, t.title as track_title
             from public.assets a join public.tracks t on t.id = a.track_id
            where a.kind in ('delivery','preview') and a.state = 'ready' and not a.qc_passed and a.qc_at is null
              and a.version = (select max(b.version) from public.assets b where b.track_id = a.track_id and b.kind = a.kind)
            order by a.created_at limit 50`,
        );
        const ended = await db.query(
          `select c.id, c.name, k.ends_at, coalesce(k.continuing_access, false) as continuing_access,
                  (select count(distinct pt.track_id)::int from public.product_tracks pt join public.products p on p.id = pt.product_id
                    where p.cast_id = c.id and p.status in ('published','delisted')) as track_count,
                  (select count(distinct pt.track_id)::int from public.product_tracks pt join public.products p on p.id = pt.product_id
                     join public.tracks t on t.id = pt.track_id
                    where p.cast_id = c.id and p.status in ('published','delisted') and t.playback_blocked) as blocked_count
             from public.casts c
             left join lateral (select ends_at, continuing_access from public.cast_contracts
                                 where cast_id = c.id order by starts_at desc limit 1) k on true
            where $1 and not public.cast_sales_permitted(c.id)
              and exists (select 1 from public.products p where p.cast_id = c.id and p.status in ('published','delisted'))
            order by k.ends_at desc nulls last limit 50`,
          [seesContracts],
        );
        return json({
          products,
          contractEnded: ended.rows.map((r) => ({
            castId: r.id, castName: r.name, endedAt: iso(r.ends_at), continuingAccess: r.continuing_access,
            trackCount: r.track_count, blockedTrackCount: r.blocked_count,
          })),
          reviewQueue: await productSummaries(db, "where p.status = 'review'", []),
          failedJobs: failed.rows.map((j) => ({ ...mapJob(j), trackId: j.track_id, trackTitle: j.track_title })),
          pendingQc: pending.rows.map((a) => ({ assetId: a.id, kind: a.kind, trackId: a.track_id, trackTitle: a.track_title, version: a.version })),
        } satisfies AdminOverview);
      },
    },
    {
      method: "GET", pattern: ["audit"], run: async (req) => {
        await staff(deps, req, ["admin"], "audit.read");
        const params = Object.fromEntries(new URL(req.url).searchParams);
        const q = AdminAuditQuery.safeParse(params);
        if (!q.success) throw new AppError("invalid_input", "bad audit query");
        return json(await loadAuditPage(db, q.data));
      },
    },

    // --------------------------------------------------------------- casts
    {
      method: "GET", pattern: ["casts"], run: async (req) => {
        await staff(deps, req, E, "cast.list");
        const r = await db.query(`${CAST_SQL} order by c.created_at`);
        return json({ items: r.rows.map(mapCast) });
      },
    },
    {
      method: "POST", pattern: ["casts"], run: async (req) => {
        const user = await staff(deps, req, E, "cast.create");
        const b = await readJson(req, AdminCastCreate);
        const id = await withTx(db, async (c) => {
          const r = await c.query<{ id: string }>("insert into public.casts(slug, name, bio) values ($1,$2,$3) returning id", [b.slug, b.name, b.bio ?? null]);
          const id = one(r.rows).id;
          await audit(c, user.id, "cast.create", id, { slug: b.slug });
          return id;
        });
        return json({ id }, 201);
      },
    },
    {
      method: "GET", pattern: ["casts", ":id"], run: async (req, p) => {
        const user = await staff(deps, req, E, "cast.read");
        const r = await db.query(`${CAST_SQL} where c.id = $1`, [uuid.parse(p.id)]);
        if (!r.rows[0]) throw new AppError("not_found", "cast");
        const canSeeContracts = (await db.query<{ ok: boolean }>("select public.staff_has_role($1, $2) as ok", [user.id, ["finance"]])).rows[0]?.ok;
        const contracts = canSeeContracts
          ? (await db.query(
              `select k.id, k.adult_verified, k.starts_at, k.ends_at, k.continuing_access, k.terms_ref, k.agency_id, a.name as agency_name,
                      k.royalty_bps, k.royalty_months, k.royalty_base, k.withholding, k.card_royalty_bps,
                      (k.starts_at <= now() and (k.ends_at is null or k.ends_at > now())) as active
                 from public.cast_contracts k left join public.agencies a on a.id = k.agency_id
                where k.cast_id = $1 order by k.starts_at desc`,
              [p.id],
            )).rows.map((k) => ({
              id: k.id, adultVerified: k.adult_verified, startsAt: iso(k.starts_at) as string, endsAt: iso(k.ends_at),
              continuingAccess: k.continuing_access, termsRef: k.terms_ref, active: k.active,
              agencyId: k.agency_id, agencyName: k.agency_name, royaltyBps: k.royalty_bps, royaltyMonths: k.royalty_months,
              royaltyBase: k.royalty_base, withholding: k.withholding, cardRoyaltyBps: k.card_royalty_bps,
            }))
          : null;
        const tracks = await db.query(
          `select t.id, t.title, t.duration_ms, t.status, ${READY_SQL("delivery")} as delivery_ready, ${READY_SQL("preview")} as preview_ready
             from public.tracks t where t.cast_id = $1 order by t.created_at`,
          [p.id],
        );
        return json({
          ...mapCast(r.rows[0]),
          contracts,
          tracks: tracks.rows.map((t) => ({
            id: t.id, title: t.title, durationMs: t.duration_ms, status: t.status, deliveryReady: t.delivery_ready, previewReady: t.preview_ready,
          })),
        } satisfies AdminCastDetail);
      },
    },
    {
      method: "PATCH", pattern: ["casts", ":id"], run: async (req, p) => {
        const user = await staff(deps, req, E, "cast.update");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminCastUpdate);
        const { sets, values } = assignments(b, { name: "name", bio: "bio", published: "published" }, 2);
        if (sets.length === 0) throw new AppError("invalid_input", "nothing to update");
        await withTx(db, async (c) => {
          const r = await c.query(`update public.casts set ${sets.join(", ")}, updated_at = now() where id = $1`, [id, ...values]);
          if (r.rowCount === 0) throw new AppError("not_found", "cast");
          await audit(c, user.id, "cast.update", id, b);
        });
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["contracts"], run: async (req) => {
        const user = await staff(deps, req, ["admin"], "contract.upsert");
        const b = await readJson(req, ContractBody);
        const r = await db.query<{ id: string }>(
          "select public.admin_upsert_contract($1,null,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) as id",
          [user.id, b.castId, b.agencyId, b.adultVerified, b.startsAt, b.endsAt, b.continuingAccess, b.termsRef, b.royaltyBps,
            b.royaltyMonths ?? null, b.royaltyBase ?? "net", b.withholding ?? false, b.cardRoyaltyBps ?? null],
        );
        return json({ id: r.rows[0]?.id }, 201);
      },
    },

    // --------------------------------------------------------------- sales dashboard (finance; admin implied)
    {
      method: "GET", pattern: ["sales"], run: async (req) => {
        await staff(deps, req, F, "sales.read");
        const q = SalesQuery.parse(Object.fromEntries(new URL(req.url).searchParams));
        return json(await loadSalesReport(db, deps.environment, q));
      },
    },
    {
      method: "GET", pattern: ["reports", "sales.csv"], run: async (req) => {
        const user = await staff(deps, req, F, "sales.export");
        const q = SalesQuery.parse(Object.fromEntries(new URL(req.url).searchParams));
        const rows = await loadSalesCsvRows(db, deps.environment, q);
        await audit(db, user.id, "sales.export", null, { environment: deps.environment, from: q.from, to: q.to, cast_id: q.castId ?? null, rows: rows.length });
        return new Response(salesCsv(rows), {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="sales-${q.from}_${q.to}${q.castId ? "-cast" : ""}.csv"`,
            "cache-control": "private, no-store",
          },
        });
      },
    },

    // --------------------------------------------------------------- orders / refunds (support, finance)
    {
      method: "GET", pattern: ["billing", "attention"], run: async (req) => {
        await staff(deps, req, S, "billing.read");
        return json(await billingAttention(db, deps.environment));
      },
    },
    {
      method: "GET", pattern: ["orders"], run: async (req) => {
        const user = await staff(deps, req, S, "order.search");
        const f = AdminOrderQuery.parse(Object.fromEntries(new URL(req.url).searchParams));
        const page = await searchOrders(db, deps.environment, f);
        // Customer data is being looked up: record who searched, how (not the term: it may be an e-mail).
        if (f.q) await audit(db, user.id, "order.search", null, { kind: queryKind(f.q), results: page.items.length });
        return json(page);
      },
    },
    {
      method: "GET", pattern: ["orders", ":id"], run: async (req, p) => {
        const user = await staff(deps, req, S, "order.read");
        const id = uuid.parse(p.id);
        const o = await loadOrder(db, deps.environment, id);
        if (!o) throw new AppError("not_found", "order");
        await audit(db, user.id, "order.read", id, {});
        return json(o);
      },
    },
    {
      method: "POST", pattern: ["orders", ":id", "review"], run: async (req, p) => {
        const b = await readJson(req, AdminOrderReview);
        // Revoking access is a money decision: finance (admin implied). Keeping access: support too.
        const user = await staff(deps, req, b.decision === "revoke" ? F : S, `order.review.${b.decision}`);
        const r = await db.query<{ out: string }>("select public.admin_resolve_order_review($1,$2,$3,$4) as out", [user.id, uuid.parse(p.id), b.decision, b.note]);
        return json({ outcome: r.rows[0]?.out ?? null });
      },
    },
    {
      method: "POST", pattern: ["orders", ":id", "recheck"], run: async (req, p) => {
        const user = await staff(deps, req, S, "order.recheck");
        await rateLimit(db, "adminRecheck", user.id);
        await db.query("select public.admin_request_order_recheck($1,$2)", [user.id, uuid.parse(p.id)]);
        return json({ queued: true }, 202);
      },
    },
    {
      method: "GET", pattern: ["billing-events"], run: async (req) => {
        await staff(deps, req, S, "billing.read");
        const f = AdminEventQuery.parse(Object.fromEntries(new URL(req.url).searchParams));
        return json({ items: await loadBillingEvents(db, deps.environment, f.status) });
      },
    },
    {
      method: "POST", pattern: ["billing-events", "requeue"], run: async (req) => {
        const user = await staff(deps, req, S, "billing_event.requeue");
        const b = await readJson(req, AdminEventRequeue);
        await db.query("select public.admin_requeue_billing_event($1,$2,$3,$4)", [user.id, b.provider, deps.environment, b.eventId]);
        return json({ ok: true });
      },
    },

    // --------------------------------------------------------------- royalties (finance; admin implied)
    {
      method: "GET", pattern: ["royalties", "months"], run: async (req) => {
        await staff(deps, req, F, "royalty.read");
        return json(await loadMonths(db, deps.environment));
      },
    },
    {
      method: "GET", pattern: ["royalties", "statement"], run: async (req) => {
        await staff(deps, req, F, "royalty.read");
        return json(await loadStatement(db, deps.environment, monthOf(req)));
      },
    },
    {
      method: "GET", pattern: ["royalties", "statement.csv"], run: async (req) => {
        const user = await staff(deps, req, F, "royalty.export");
        const url = new URL(req.url);
        const month = monthOf(req);
        const st = await loadStatement(db, deps.environment, month);
        const castId = url.searchParams.get("castId");
        const agencyId = url.searchParams.get("agencyId");
        const q = (url.searchParams.get("q") ?? "").slice(0, 200);
        const rows = filterRoyaltyRows(st.casts, q).filter((r) => (!castId || r.castId === castId) && (!agencyId || r.agencyId === agencyId));
        await audit(db, user.id, "royalty.export", month, { environment: deps.environment, state: st.state, q, cast_id: castId, agency_id: agencyId, rows: rows.length });
        const suffix = castId ? `-${rows[0]?.castSlug || "cast"}` : agencyId ? "-agency" : "";
        return new Response(royaltyCsv(st, rows), {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="royalty-${month}${suffix.replace(/[^a-z0-9-]/gi, "")}-${st.state === "closed" ? "final" : "estimate"}.csv"`,
            "cache-control": "private, no-store",
          },
        });
      },
    },
    {
      method: "POST", pattern: ["royalties", "close"], run: async (req) => {
        const user = await staff(deps, req, F, "royalty.close");
        const b = await readJson(req, AdminRoyaltyClose);
        const r = await db.query<{ n: number }>("select public.admin_close_royalty_month($1,$2,$3::date) as n", [user.id, deps.environment, monthDate(b.month)]);
        return json({ month: b.month, entries: r.rows[0]?.n ?? 0 });
      },
    },
    {
      method: "GET", pattern: ["royalties", "settings"], run: async (req) => {
        await staff(deps, req, F, "royalty.read");
        return json(await currentSettings(db));
      },
    },
    {
      method: "PUT", pattern: ["royalties", "settings"], run: async (req) => {
        const user = await staff(deps, req, F, "royalty.settings");
        const b = await readJson(req, AdminSettlementSettings);
        await withTx(db, async (c) => {
          const before = await currentSettings(c);
          await c.query(
            `update public.settlement_settings set tax_rate_bps = $1, fee_apple_bps = $2, fee_google_bps = $3, fee_stripe_bps = $4,
                    withholding_bps = $5, withholding_high_bps = $6, withholding_threshold = $7, updated_at = now(), updated_by = $8,
                    fee_card_bps = $9 where id`,
            [b.taxRateBps, b.feeBps.apple, b.feeBps.google, b.feeBps.stripe, b.withholdingBps, b.withholdingHighBps, b.withholdingThreshold, user.id, b.feeBps.card],
          );
          await audit(c, user.id, "royalty.settings", null, { before, after: b });
        });
        return json(await currentSettings(db));
      },
    },
    {
      method: "POST", pattern: ["royalties", "adjustments"], run: async (req) => {
        const user = await staff(deps, req, F, "royalty.adjust");
        const b = await readJson(req, AdminRoyaltyAdjustment);
        const r = await db.query<{ id: string }>(
          "select public.admin_add_royalty_adjustment($1,$2,$3::date,$4,$5,$6,$7) as id",
          [user.id, deps.environment, monthDate(b.month), b.castId, b.agencyId, b.amount, b.reason],
        );
        return json({ id: one(r.rows).id }, 201);
      },
    },
    {
      method: "DELETE", pattern: ["royalties", "adjustments", ":id"], run: async (req, p) => {
        const user = await staff(deps, req, F, "royalty.adjust_delete");
        await db.query("select public.admin_delete_royalty_adjustment($1,$2,$3)", [user.id, deps.environment, uuid.parse(p.id)]);
        return new Response(null, { status: 204 });
      },
    },

    // --------------------------------------------------------------- payout reports (finance; ADR-0017)
    {
      method: "GET", pattern: ["payouts", "reports"], run: async (req) => {
        await staff(deps, req, F, "payout.read");
        return json({ items: await loadPayoutReports(db, deps.environment) });
      },
    },
    {
      method: "POST", pattern: ["payouts", "reports"], run: async (req) => {
        const user = await staff(deps, req, F, "payout.import");
        const b = await readJson(req, AdminPayoutImport);
        return json(await importPayoutReport(db, deps.environment, user, b), 201);
      },
    },
    {
      method: "DELETE", pattern: ["payouts", "reports", ":id"], run: async (req, p) => {
        const user = await staff(deps, req, F, "payout.delete");
        await db.query("select public.admin_delete_payout_report($1,$2,$3)", [user.id, deps.environment, uuid.parse(p.id)]);
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "GET", pattern: ["payouts", "issues"], run: async (req) => {
        await staff(deps, req, F, "payout.read");
        const reportId = new URL(req.url).searchParams.get("reportId");
        return json({ items: await loadPayoutIssues(db, deps.environment, reportId ? uuid.parse(reportId) : null) });
      },
    },
    {
      method: "POST", pattern: ["payouts", "lines", ":id", "flag"], run: async (req, p) => {
        const user = await staff(deps, req, F, "payout.flag");
        const r = await db.query<{ id: string }>("select public.admin_flag_order_from_payout($1,$2,$3) as id", [user.id, deps.environment, uuid.parse(p.id)]);
        return json({ orderId: one(r.rows).id });
      },
    },
    {
      method: "POST", pattern: ["payouts", "lines", ":id", "ack"], run: async (req, p) => {
        const user = await staff(deps, req, F, "payout.ack");
        const b = await readJson(req, AdminPayoutAck);
        await db.query("select public.admin_ack_payout_line($1,$2,$3,$4)", [user.id, deps.environment, uuid.parse(p.id), b.note]);
        return json({ ok: true });
      },
    },
    {
      method: "GET", pattern: ["payees"], run: async (req) => {
        await staff(deps, req, F, "payee.read");
        return json({ items: await loadPayees(db) });
      },
    },
    {
      method: "GET", pattern: ["agencies"], run: async (req) => {
        await staff(deps, req, F, "agency.read");
        return json({ items: await loadAgencies(db) });
      },
    },
    {
      method: "POST", pattern: ["agencies"], run: async (req) => {
        const user = await staff(deps, req, F, "agency.create");
        const b = await readJson(req, AdminAgencyCreate);
        const id = await withTx(db, async (c) => {
          const r = await c.query<{ id: string }>(
            "insert into public.agencies(name, contact_name, contact_email) values ($1,$2,$3) returning id",
            [b.name, b.contactName ?? null, b.contactEmail ?? null],
          );
          await audit(c, user.id, "agency.create", one(r.rows).id, { name: b.name, contact_set: b.contactName != null || b.contactEmail != null });
          return one(r.rows).id;
        });
        return json({ id }, 201);
      },
    },
    {
      method: "PATCH", pattern: ["agencies", ":id"], run: async (req, p) => {
        const user = await staff(deps, req, F, "agency.update");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminAgencyUpdate);
        const { sets, values } = assignments(b, { name: "name", contactName: "contact_name", contactEmail: "contact_email" }, 2);
        if (sets.length === 0) throw new AppError("invalid_input", "nothing to update");
        await withTx(db, async (c) => {
          const r = await c.query(`update public.agencies set ${sets.join(", ")}, updated_at = now() where id = $1`, [id, ...values]);
          if (r.rowCount === 0) throw new AppError("not_found", "agency");
          // Contact details are personal data: the audit records which fields changed, not the values.
          await audit(c, user.id, "agency.update", id, { fields: Object.keys(b), ...(b.name ? { name: b.name } : {}) });
        });
        return json({ ok: true });
      },
    },
    {
      method: "PUT", pattern: ["casts", ":id", "payment-contact"], run: async (req, p) => {
        const user = await staff(deps, req, F, "cast.payment_contact");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminContact);
        await withTx(db, async (c) => {
          await c.query(
            `insert into public.cast_payment_contacts(cast_id, contact_name, contact_email) values ($1,$2,$3)
             on conflict (cast_id) do update set contact_name = excluded.contact_name, contact_email = excluded.contact_email, updated_at = now()`,
            [id, b.contactName, b.contactEmail],
          );
          await audit(c, user.id, "cast.payment_contact", id, { fields: ["contactName", "contactEmail"] });
        });
        return json({ ok: true });
      },
    },

    // --------------------------------------------------------------- tracks
    {
      method: "POST", pattern: ["tracks"], run: async (req) => {
        const user = await staff(deps, req, E, "track.create");
        const b = await readJson(req, AdminTrackCreate);
        const id = await withTx(db, async (c) => {
          const r = await c.query<{ id: string }>(
            "insert into public.tracks(cast_id, title, description, tags) values ($1,$2,$3,$4) returning id",
            [b.castId, b.title, b.description ?? null, b.tags],
          );
          const id = one(r.rows).id;
          await audit(c, user.id, "track.create", id, { cast_id: b.castId });
          return id;
        });
        return json({ id }, 201);
      },
    },
    {
      method: "GET", pattern: ["tracks", ":id"], run: async (req, p) => {
        await staff(deps, req, E, "track.read");
        return json(await loadTrack(db, uuid.parse(p.id)));
      },
    },
    {
      method: "PATCH", pattern: ["tracks", ":id"], run: async (req, p) => {
        const user = await staff(deps, req, E, "track.update");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminTrackUpdate);
        const { chapters, ...plain } = b;
        const { sets, values } = assignments(plain, { title: "title", description: "description", tags: "tags" }, 2);
        if (chapters !== undefined) {
          values.push(chapters === null ? null : JSON.stringify(chapters));
          sets.push(`chapters = $${values.length + 1}::jsonb`);
        }
        if (sets.length === 0) throw new AppError("invalid_input", "nothing to update");
        await withTx(db, async (c) => {
          const t = await c.query<{ status: string; locked: boolean; duration_ms: number | null }>(
            `select t.status, t.duration_ms, exists (select 1 from public.product_tracks pt join public.products pr on pr.id = pt.product_id
                                        where pt.track_id = t.id and pr.status <> 'draft') as locked
               from public.tracks t where t.id = $1 for update`,
            [id],
          );
          const row = t.rows[0];
          if (!row) throw new AppError("not_found", "track");
          // What buyers see must not change after review started: edit through a new draft product instead.
          if (row.status !== "draft" || row.locked) throw new AppError("conflict", "track is in a product under review or on sale");
          // With ready audio the breakdown must fit inside it; before that only the shape is checked.
          const problems = chapters ? chapterProblems(chapters, row.duration_ms) : [];
          if (problems.length) throw new AppError("invalid_input", `chapters: ${problems.join("; ")}`);
          await c.query(`update public.tracks set ${sets.join(", ")}, updated_at = now() where id = $1`, [id, ...values]);
          await audit(c, user.id, "track.update", id, b);
        });
        return json({ ok: true });
      },
    },

    {
      // Wording fixes on a track of a product on sale or delisted (ADR-0039): title and description only.
      // Audio, chapters and tags stay locked; the audit log keeps the old and new text and the reason.
      method: "POST", pattern: ["tracks", ":id", "correct"], run: async (req, p) => {
        const user = await staff(deps, req, E, "track.correct");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminTrackCorrection);
        const norm = (s: string | null) => (s == null || s.trim() === "" ? null : s.trim());
        const to = { title: b.title, description: norm(b.description) };
        const from = { title: b.from.title.trim(), description: norm(b.from.description) };
        if (to.title === from.title && to.description === from.description) throw new AppError("invalid_input", "nothing to update");
        await withTx(db, async (c) => {
          const cur = (await c.query<{ title: string; description: string | null; on_sale: boolean }>(
            `select t.title, t.description, exists (select 1 from public.product_tracks pt join public.products pr on pr.id = pt.product_id
                                                     where pt.track_id = t.id and pr.status in ('published', 'delisted')) as on_sale
               from public.tracks t where t.id = $1 for update of t`,
            [id],
          )).rows[0];
          if (!cur) throw new AppError("not_found", "track");
          if (!cur.on_sale) throw new AppError("conflict", "not_locked: edit tracks of draft products with PATCH");
          if (cur.title !== from.title || norm(cur.description) !== from.description) throw new AppError("conflict", "text_changed: reload and try again");
          await c.query("update public.tracks set title = $2, description = $3, updated_at = now() where id = $1", [id, to.title, to.description]);
          await audit(c, user.id, "track.correct", id, { from: { title: cur.title, description: cur.description }, to, reason: b.reason });
        });
        return json({ ok: true });
      },
    },

    {
      // Stops playback for EXISTING buyers (not the same as delisting). Admin + recorded basis (SPEC 7).
      method: "POST", pattern: ["tracks", ":id", "playback-block"], run: async (req, p) => {
        const user = await staff(deps, req, ["admin"], "track.block_playback");
        const b = await readJson(req, AdminPlaybackBlock);
        await db.query("select public.block_track_playback($1,$2,$3)", [user.id, uuid.parse(p.id), b.basis]);
        return json(await loadTrack(db, uuid.parse(p.id)));
      },
    },
    {
      method: "POST", pattern: ["tracks", ":id", "playback-unblock"], run: async (req, p) => {
        const user = await staff(deps, req, ["admin"], "track.unblock_playback");
        const b = await readJson(req, AdminPlaybackUnblock);
        await db.query("select public.unblock_track_playback($1,$2,$3)", [user.id, uuid.parse(p.id), b.note]);
        return json(await loadTrack(db, uuid.parse(p.id)));
      },
    },

    // --------------------------------------------------------------- products
    {
      method: "GET", pattern: ["products"], run: async (req) => {
        await staff(deps, req, E, "product.list");
        const status = z.enum(["draft", "review", "published", "delisted"]).optional().parse(new URL(req.url).searchParams.get("status") ?? undefined);
        return json({ items: await productSummaries(db, status ? "where p.status = $1" : "", status ? [status] : []) });
      },
    },
    {
      method: "POST", pattern: ["products"], run: async (req) => {
        const user = await staff(deps, req, E, "product.create");
        const b = await readJson(req, AdminProductCreate);
        const id = await withTx(db, async (c) => {
          const r = await c.query<{ id: string }>(
            `insert into public.products(slug, title, description, cast_id, kind, price_jpy, sale_starts_at, sale_end_at)
             values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
            [b.slug, b.title, b.description ?? null, b.castId, b.kind, b.priceJpy, b.saleStartsAt ?? null, b.saleEndAt ?? null],
          );
          const id = one(r.rows).id;
          await audit(c, user.id, "product.create", id, { slug: b.slug, cast_id: b.castId });
          return id;
        });
        return json({ id }, 201);
      },
    },
    {
      method: "GET", pattern: ["products", ":id"], run: async (req, p) => {
        const user = await staff(deps, req, E, "product.read");
        return json(await loadProductDetail(deps, uuid.parse(p.id), user.id));
      },
    },
    {
      method: "PATCH", pattern: ["products", ":id"], run: async (req, p) => {
        const user = await staff(deps, req, E, "product.update");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminProductUpdate);
        const { expectedVersion, ...fields } = b;
        const { sets, values } = assignments(fields, {
          title: "title", description: "description", kind: "kind", priceJpy: "price_jpy", saleStartsAt: "sale_starts_at", saleEndAt: "sale_end_at",
        }, 3);
        if (sets.length === 0) throw new AppError("invalid_input", "nothing to update");
        const version = await withTx(db, async (c) => {
          const cur = (await c.query<{ status: string; version: number }>("select status, version from public.products where id = $1 for update", [id])).rows[0];
          if (!cur) throw new AppError("not_found", "product");
          if (cur.version !== expectedVersion) throw new AppError("conflict", `version_conflict: current ${cur.version}`);
          if (cur.status === "published") throw new AppError("conflict", "published products are read-only; delist first");
          // Any edit invalidates approvals (they are bound to the version) and sends review back to draft.
          const r = await c.query<{ version: number }>(
            `update public.products set ${sets.join(", ")}, version = version + 1,
                    status = case when status = 'review' then 'draft' else status end
              where id = $1 and version = $2 returning version`,
            [id, expectedVersion, ...values],
          );
          await audit(c, user.id, "product.update", id, { ...fields, from_version: expectedVersion });
          return one(r.rows).version;
        });
        return json({ version });
      },
    },
    {
      // Wording fixes on a product that is on sale (or delisted): no version bump, approvals and sales
      // stay as they are; the audit log keeps the old and new text and the reason (ADR-0039).
      method: "POST", pattern: ["products", ":id", "correct"], run: async (req, p) => {
        const user = await staff(deps, req, E, "product.correct");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminProductCorrection);
        const norm = (s: string | null) => (s == null || s.trim() === "" ? null : s.trim());
        const to = { title: b.title, description: norm(b.description) };
        const from = { title: b.from.title.trim(), description: norm(b.from.description) };
        if (to.title === from.title && to.description === from.description) throw new AppError("invalid_input", "nothing to update");
        await withTx(db, async (c) => {
          const cur = (await c.query<{ status: string; title: string; description: string | null }>(
            "select status, title, description from public.products where id = $1 for update", [id],
          )).rows[0];
          if (!cur) throw new AppError("not_found", "product");
          if (cur.status !== "published" && cur.status !== "delisted") throw new AppError("conflict", "not_locked: edit drafts with PATCH");
          if (cur.title !== from.title || norm(cur.description) !== from.description) throw new AppError("conflict", "text_changed: reload and try again");
          await c.query("update public.products set title = $2, description = $3, updated_at = now() where id = $1", [id, to.title, to.description]);
          await audit(c, user.id, "product.correct", id, { from: { title: cur.title, description: cur.description }, to, reason: b.reason });
        });
        return json({ ok: true });
      },
    },
    {
      method: "PUT", pattern: ["products", ":id", "tracks"], run: async (req, p) => {
        const user = await staff(deps, req, E, "product.tracks");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminProductTracks);
        if (new Set(b.trackIds).size !== b.trackIds.length) throw new AppError("invalid_input", "duplicate track");
        const version = await withTx(db, async (c) => {
          const cur = (await c.query<{ status: string; version: number; cast_id: string }>(
            "select status, version, cast_id from public.products where id = $1 for update", [id],
          )).rows[0];
          if (!cur) throw new AppError("not_found", "product");
          if (cur.version !== b.expectedVersion) throw new AppError("conflict", `version_conflict: current ${cur.version}`);
          const own = await c.query<{ n: number }>("select count(*)::int as n from public.tracks where id = any($1::uuid[]) and cast_id = $2", [b.trackIds, cur.cast_id]);
          if (own.rows[0]?.n !== b.trackIds.length) throw new AppError("invalid_input", "tracks must exist and belong to the product's cast");
          await c.query("delete from public.product_tracks where product_id = $1", [id]);
          await c.query(
            "insert into public.product_tracks(product_id, track_id, position) select $1, t, o from unnest($2::uuid[]) with ordinality as x(t, o)",
            [id, b.trackIds],
          );
          const r = await c.query<{ version: number }>(
            "update public.products set version = version + 1, status = case when status = 'review' then 'draft' else status end where id = $1 returning version",
            [id],
          );
          await audit(c, user.id, "product.tracks", id, { track_ids: b.trackIds, from_version: b.expectedVersion });
          return one(r.rows).version;
        });
        return json({ version });
      },
    },
    {
      method: "POST", pattern: ["products", ":id", "skus"], run: async (req, p) => {
        const user = await staff(deps, req, E, "sku.create");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminSkuCreate);
        // Store SKUs are shared by sandbox/production; Stripe prices differ per mode.
        if ((b.provider === "stripe") === (b.environment === "any")) throw new AppError("invalid_input", "stripe needs sandbox|production; store SKUs use any");
        const skuId = await withTx(db, async (c) => {
          const r = await c.query<{ id: string }>(
            "insert into public.skus(product_id, provider, external_id, environment, active) values ($1,$2,$3,$4,false) returning id",
            [id, b.provider, b.externalId, b.environment],
          );
          await audit(c, user.id, "sku.create", one(r.rows).id, { product_id: id, ...b });
          return one(r.rows).id;
        });
        return json({ id: skuId }, 201);
      },
    },
    {
      method: "PATCH", pattern: ["skus", ":id"], run: async (req, p) => {
        const user = await staff(deps, req, E, "sku.update");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminSkuUpdate);
        await withTx(db, async (c) => {
          const r = await c.query("update public.skus set active = $2 where id = $1", [id, b.active]);
          if (r.rowCount === 0) throw new AppError("not_found", "sku");
          await audit(c, user.id, "sku.update", id, b);
        });
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["products", ":id", "approve"], run: async (req, p) => {
        const user = await staff(deps, req, E, "product.approve");
        const b = await readJson(req, AdminVersioned);
        await db.query("select public.approve_product($1,$2,$3)", [user.id, uuid.parse(p.id), b.expectedVersion]);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["products", ":id", "publish"], run: async (req, p) => {
        const user = await staff(deps, req, E, "product.publish");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminVersioned);
        try {
          if (!deps.longFormEnabled || !deps.photobookEnabled) {
            const k = await db.query<{ kind: string }>("select kind from public.products where id = $1", [id]);
            if (k.rows[0]?.kind === "sleep" && !deps.longFormEnabled) throw new AppError("conflict", "publish_blocked: sleep_not_enabled", undefined, "publish_blocked");
            if (isPhotobookKind(k.rows[0]?.kind ?? "") && !deps.photobookEnabled) throw new AppError("conflict", "publish_blocked: photobook_not_enabled", undefined, "publish_blocked");
          }
          const r = await db.query<{ v: number }>("select public.publish_product($1,$2,$3,$4,$5) as v", [
            user.id, id, b.expectedVersion, deps.environment, deps.requireDualApproval ?? true,
          ]);
          return json({ version: r.rows[0]?.v });
        } catch (e) {
          await db.query("select public.audit($1,'product.publish',$2,$3,'denied')", [user.id, id, JSON.stringify({ error: (e as Error).message })]);
          throw e;
        }
      },
    },
    {
      // Sold only on download cards, or also in the store (ADR-0040 §10). Owners keep access either way.
      method: "POST", pattern: ["products", ":id", "card-only"], run: async (req, p) => {
        const user = await staff(deps, req, E, "product.card_only");
        const b = await readJson(req, AdminCardOnly);
        const r = await db.query<{ v: number }>("select public.admin_set_card_only($1,$2,$3,$4,$5) as v", [
          user.id, uuid.parse(p.id), deps.environment, b.cardOnly, b.expectedVersion,
        ]);
        return json({ version: r.rows[0]?.v });
      },
    },
    {
      method: "POST", pattern: ["products", ":id", "delist"], run: async (req, p) => {
        const user = await staff(deps, req, E, "product.delist");
        const b = await readJson(req, AdminDelist);
        await db.query("select public.delist_product($1,$2,$3)", [user.id, uuid.parse(p.id), b.reason]);
        return json({ ok: true });
      },
    },

    // --------------------------------------------------------------- audio
    {
      method: "POST", pattern: ["assets", "upload"], run: async (req) => {
        const user = await staff(deps, req, E, "asset.upload_begin");
        const b = await readJson(req, AdminMasterUpload);
        const r = await db.query<{ asset_id: string; asset_version: number; asset_key: string }>(
          "select * from public.admin_begin_master_upload($1,$2,$3,$4,$5)",
          [user.id, b.trackId, b.bytes, b.sha256, MASTER_CONTENT_TYPES[b.contentType]],
        );
        const a = one(r.rows);
        const upload = await deps.store.presignPut("private", a.asset_key, { bytes: b.bytes, contentType: b.contentType, expiresInSeconds: MASTER_UPLOAD_TTL });
        return json({ assetId: a.asset_id, version: a.asset_version, upload }, 201);
      },
    },
    {
      method: "POST", pattern: ["assets", ":id", "complete"], run: async (req, p) => {
        const user = await staff(deps, req, E, "asset.upload_complete");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminMasterComplete);
        const a = (await db.query<{ object_key: string; kind: string }>("select object_key, kind from public.assets where id = $1", [id])).rows[0];
        if (!a || a.kind !== "master") throw new AppError("not_found", "asset");
        // The server checks the object itself; the client's "done" is not trusted (API.md).
        const head = await deps.store.head("private", a.object_key);
        if (!head) throw new AppError("conflict", "not_uploaded: object not found in storage");
        const r = await db.query<{ job: string }>("select public.admin_complete_master_upload($1,$2,$3,$4,$5) as job", [
          user.id, id, head.bytes, b.previewStartSec, b.previewSeconds,
        ]);
        return json({ jobId: r.rows[0]?.job }, 202);
      },
    },
    {
      method: "GET", pattern: ["assets", ":id", "listen"], run: async (req, p) => {
        const user = await staff(deps, req, E, "asset.listen");
        const id = uuid.parse(p.id);
        const a = (await db.query<{ bucket: "private" | "public"; object_key: string; kind: string; state: string }>(
          "select bucket, object_key, kind, state from public.assets where id = $1", [id],
        )).rows[0];
        if (!a || a.kind === "master") throw new AppError("not_found", "asset");
        if (a.state !== "ready") throw new AppError("conflict", "not_ready: asset");
        await audit(db, user.id, "asset.listen", id, { kind: a.kind });
        const url = a.bucket === "public" ? `${deps.publicBaseUrl}/${a.object_key}` : await deps.store.presignGet("private", a.object_key, LISTEN_TTL);
        return json({ url, expiresAt: new Date(Date.now() + LISTEN_TTL * 1000).toISOString() });
      },
    },
    {
      method: "POST", pattern: ["assets", ":id", "review"], run: async (req, p) => {
        const user = await staff(deps, req, E, "asset.review");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminAssetReview);
        const a = (await db.query<{ bucket: "private" | "public"; object_key: string; kind: string; track_id: string; version: number }>(
          "select bucket, object_key, kind, track_id, version from public.assets where id = $1", [id],
        )).rows[0];
        if (!a) throw new AppError("not_found", "asset");
        let publicKey: string | null = null;
        let copied = false;
        if (b.passed && a.kind === "preview") {
          publicKey = `previews/${a.track_id}/v${a.version}/${id}.m4a`;
          if (!(a.bucket === "public" && a.object_key === publicKey)) {
            await deps.store.copy({ bucket: a.bucket, key: a.object_key }, { bucket: "public", key: publicKey }, "audio/mp4");
            copied = true;
          }
        }
        let withdrawn: string | null;
        try {
          const r = await db.query<{ w: string | null }>("select public.admin_review_asset($1,$2,$3,$4,$5) as w", [user.id, id, b.passed, b.note ?? null, publicKey]);
          withdrawn = r.rows[0]?.w ?? null;
        } catch (e) {
          if (copied && publicKey) await deps.store.delete("public", publicKey).catch(() => undefined);
          throw e;
        }
        if (withdrawn) await deps.store.delete("public", withdrawn);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["jobs", ":id", "retry"], run: async (req, p) => {
        const user = await staff(deps, req, E, "media_job.retry");
        const b = await readJson(req, AdminJobRetry);
        const params = b.startSec != null && b.seconds != null ? JSON.stringify({ startSec: b.startSec, seconds: b.seconds }) : null;
        if ((b.startSec == null) !== (b.seconds == null)) throw new AppError("invalid_input", "startSec and seconds go together");
        const r = await db.query<{ w: string | null }>("select public.admin_retry_media_job($1,$2,$3) as w", [user.id, uuid.parse(p.id), params]);
        const withdrawn = r.rows[0]?.w;
        if (withdrawn) await deps.store.delete("public", withdrawn);
        return json({ ok: true }, 202);
      },
    },

    // --------------------------------------------------------------- photobooks (premium; ADR-0018)
    {
      method: "GET", pattern: ["products", ":id", "photobook"], run: async (req, p) => {
        const user = await staff(deps, req, E, "photobook.read");
        return json(await loadAdminPhotobook(deps, uuid.parse(p.id), user.id));
      },
    },
    {
      method: "POST", pattern: ["photos", "upload"], run: async (req) => {
        const user = await staff(deps, req, E, "photo.upload_begin");
        const b = await readJson(req, AdminPhotoUpload);
        const r = await db.query<{ photo_id: string; photo_key: string; photo_position: number }>(
          "select * from public.admin_begin_photo_upload($1,$2,$3,$4,$5)",
          [user.id, b.productId, b.bytes, b.sha256, PHOTO_CONTENT_TYPES[b.contentType]],
        );
        const ph = one(r.rows);
        const upload = await deps.store.presignPut("private", ph.photo_key, { bytes: b.bytes, contentType: b.contentType, expiresInSeconds: IMAGE_UPLOAD_TTL });
        return json({ photoId: ph.photo_id, position: ph.photo_position, upload }, 201);
      },
    },
    {
      method: "POST", pattern: ["photos", ":id", "complete"], run: async (req, p) => {
        const user = await staff(deps, req, E, "photo.upload_complete");
        const id = uuid.parse(p.id);
        const ph = (await db.query<{ master_key: string }>("select master_key from public.photos where id = $1", [id])).rows[0];
        if (!ph) throw new AppError("not_found", "photo");
        // The server checks the stored object itself; the client's "done" is not trusted.
        const head = await deps.store.head("private", ph.master_key);
        if (!head) throw new AppError("conflict", "not_uploaded: object not found in storage");
        const ext = ph.master_key.slice(ph.master_key.lastIndexOf(".") + 1);
        const contentType = Object.entries(PHOTO_CONTENT_TYPES).find(([, e]) => e === ext)?.[0] ?? "";
        const prefix = await deps.store.readPrefix("private", ph.master_key, 16);
        if (!prefix || !imageSignatureOk(prefix, contentType)) throw new AppError("invalid_input", "not a valid image");
        const r = await db.query<{ job: string }>("select public.admin_complete_photo_upload($1,$2,$3) as job", [user.id, id, head.bytes]);
        return json({ jobId: r.rows[0]?.job }, 202);
      },
    },
    {
      method: "POST", pattern: ["photos", ":id", "retry"], run: async (req, p) => {
        const user = await staff(deps, req, E, "photo.retry");
        await db.query("select public.admin_retry_photo($1,$2)", [user.id, uuid.parse(p.id)]);
        return json({ ok: true }, 202);
      },
    },
    {
      method: "DELETE", pattern: ["photos", ":id"], run: async (req, p) => {
        const user = await staff(deps, req, E, "photo.delete");
        const r = await db.query<{ bucket: "private" | "public"; object_key: string }>("select * from public.admin_delete_photo($1,$2)", [user.id, uuid.parse(p.id)]);
        for (const o of r.rows) {
          await deps.store.delete(o.bucket, o.object_key).catch((e: Error) => deps.log?.("photo object delete failed", { key: o.object_key, error: e.message }));
        }
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "PUT", pattern: ["products", ":id", "photos", "order"], run: async (req, p) => {
        const user = await staff(deps, req, E, "photo.reorder");
        const b = await readJson(req, AdminPhotoReorder);
        const r = await db.query<{ v: number }>("select public.admin_reorder_photos($1,$2,$3,$4) as v", [user.id, uuid.parse(p.id), b.expectedVersion, b.photoIds]);
        return json({ version: r.rows[0]?.v });
      },
    },
    {
      method: "PUT", pattern: ["photos", ":id", "alt"], run: async (req, p) => {
        const user = await staff(deps, req, E, "photo.alt");
        const b = await readJson(req, AdminPhotoAlt);
        await db.query("select public.admin_set_photo_alt($1,$2,$3)", [user.id, uuid.parse(p.id), b.altText]);
        return json({ ok: true });
      },
    },
    {
      method: "PUT", pattern: ["photos", ":id", "spread"], run: async (req, p) => {
        const user = await staff(deps, req, E, "photo.spread");
        const b = await readJson(req, AdminPhotoSpread);
        const r = await db.query<{ v: number }>("select public.admin_set_photo_spread($1,$2,$3) as v", [user.id, uuid.parse(p.id), b.spread]);
        return json({ version: r.rows[0]?.v });
      },
    },
    {
      // Scene photos of one voice track of a 写真集＋ボイス work (ADR-0045). Allowed after release too.
      method: "PUT", pattern: ["products", ":id", "tracks", ":trackId", "scenes"], run: async (req, p) => {
        const user = await staff(deps, req, E, "photo.scenes");
        const b = await readJson(req, AdminTrackScenes);
        const r = await db.query<{ n: number }>("select public.admin_set_track_scenes($1,$2,$3,$4::jsonb) as n", [
          user.id, uuid.parse(p.id), uuid.parse(p.trackId), JSON.stringify(b.scenes),
        ]);
        return json({ count: r.rows[0]?.n ?? 0 });
      },
    },
    {
      method: "POST", pattern: ["photos", ":id", "review"], run: async (req, p) => {
        const user = await staff(deps, req, E, "photo.review");
        const b = await readJson(req, AdminPhotoReview);
        const r = await db.query<{ w: string | null }>("select public.admin_review_photo($1,$2,$3,$4) as w", [user.id, uuid.parse(p.id), b.approved, b.note ?? null]);
        const withdrawn = r.rows[0]?.w;
        if (withdrawn) await deps.store.delete("public", withdrawn);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["photos", ":id", "sample"], run: async (req, p) => {
        const user = await staff(deps, req, E, "photo.sample");
        const id = uuid.parse(p.id);
        const b = await readJson(req, AdminPhotoSample);
        if (!b.sample) {
          const r = await db.query<{ w: string | null }>("select public.admin_set_photo_sample($1,$2,false,null) as w", [user.id, id]);
          const withdrawn = r.rows[0]?.w;
          if (withdrawn) await deps.store.delete("public", withdrawn);
          return json({ ok: true });
        }
        const ph = (await db.query<{ product_id: string; sample_staging_key: string | null; approved: boolean; blocked: boolean; sample_key: string | null }>(
          "select product_id, sample_staging_key, approved, blocked, sample_key from public.photos where id = $1", [id],
        )).rows[0];
        if (!ph) throw new AppError("not_found", "photo");
        if (ph.sample_key) return json({ ok: true });
        if (!ph.approved || ph.blocked || !ph.sample_staging_key) throw new AppError("conflict", "only approved photos can be samples");
        // Public copy first (an independent, smaller file), then the DB; undo the copy if the DB refuses.
        const key = `artwork/photobooks/${ph.product_id}/${id}.jpg`;
        await deps.store.copy({ bucket: "private", key: ph.sample_staging_key }, { bucket: "public", key }, "image/jpeg");
        try {
          await db.query("select public.admin_set_photo_sample($1,$2,true,$3)", [user.id, id, key]);
        } catch (e) {
          await deps.store.delete("public", key).catch(() => undefined);
          throw e;
        }
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["photos", ":id", "block"], run: async (req, p) => {
        const user = await staff(deps, req, ["admin"], "photo.block");
        const b = await readJson(req, AdminPhotoBlock);
        const r = await db.query<{ w: string | null }>("select public.admin_block_photo($1,$2,$3) as w", [user.id, uuid.parse(p.id), b.basis]);
        const withdrawn = r.rows[0]?.w;
        if (withdrawn) await deps.store.delete("public", withdrawn);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["photos", ":id", "unblock"], run: async (req, p) => {
        const user = await staff(deps, req, ["admin"], "photo.unblock");
        const b = await readJson(req, AdminPhotoUnblock);
        await db.query("select public.admin_unblock_photo($1,$2,$3)", [user.id, uuid.parse(p.id), b.note]);
        return json({ ok: true });
      },
    },
    // --------------------------------------------------------------- file downloads (ADR-0023)
    {
      method: "GET", pattern: ["products", ":id", "file-download"], run: async (req, p) => {
        const user = await staff(deps, req, E, "file_download.read");
        return json(await loadAdminFileDownload(deps, uuid.parse(p.id), user.id));
      },
    },
    {
      method: "PUT", pattern: ["products", ":id", "file-download"], run: async (req, p) => {
        const user = await staff(deps, req, E, "file_download.request");
        const b = await readJson(req, AdminFileDownloadSet);
        const r = await db.query<{ result: string }>(
          "select public.admin_request_file_download($1,$2,$3,$4,$5) as result",
          [user.id, uuid.parse(p.id), b.audio, b.photos, b.rightsRef ?? null],
        );
        return json({ result: r.rows[0]?.result });
      },
    },
    {
      method: "POST", pattern: ["products", ":id", "file-download", "review"], run: async (req, p) => {
        const user = await staff(deps, req, E, "file_download.review");
        const b = await readJson(req, AdminFileDownloadReview);
        await db.query("select public.admin_review_file_download($1,$2,$3,$4)", [user.id, uuid.parse(p.id), b.approved, b.note ?? null]);
        return json({ ok: true });
      },
    },
    // --------------------------------------------------------------- purchase bonuses (ADR-0022)
    {
      method: "GET", pattern: ["products", ":id", "bonuses"], run: async (req, p) => {
        const user = await staff(deps, req, E, "bonus.read");
        return json(await loadAdminBonuses(deps, uuid.parse(p.id), user.id));
      },
    },
    {
      method: "POST", pattern: ["bonuses", "upload"], run: async (req) => {
        const user = await staff(deps, req, E, "bonus.upload_begin");
        const b = await readJson(req, AdminBonusUpload);
        const r = await db.query<{ bonus_id: string; bonus_key: string; bonus_position: number }>(
          "select * from public.admin_begin_bonus_upload($1,$2,$3,$4,$5,$6)",
          [user.id, b.productId, b.kind, b.bytes, b.sha256, bonusExtension(b.kind, b.contentType)],
        );
        const x = one(r.rows);
        const ttl = b.kind === "wallpaper" ? IMAGE_UPLOAD_TTL : MASTER_UPLOAD_TTL;
        const upload = await deps.store.presignPut("private", x.bonus_key, { bytes: b.bytes, contentType: b.contentType, expiresInSeconds: ttl });
        return json({ bonusId: x.bonus_id, position: x.bonus_position, upload }, 201);
      },
    },
    {
      method: "POST", pattern: ["bonuses", ":id", "complete"], run: async (req, p) => {
        const user = await staff(deps, req, E, "bonus.upload_complete");
        const id = uuid.parse(p.id);
        const x = (await db.query<{ master_key: string }>("select master_key from public.bonus_items where id = $1", [id])).rows[0];
        if (!x) throw new AppError("not_found", "bonus");
        // The server checks the stored object itself; the client's "done" is not trusted.
        const head = await deps.store.head("private", x.master_key);
        if (!head) throw new AppError("conflict", "not_uploaded: object not found in storage");
        const prefix = await deps.store.readPrefix("private", x.master_key, 16);
        if (!prefix || !bonusSignatureOk(prefix, x.master_key.slice(x.master_key.lastIndexOf(".") + 1))) {
          throw new AppError("invalid_input", "the file does not match its format");
        }
        const r = await db.query<{ job: string }>("select public.admin_complete_bonus_upload($1,$2,$3) as job", [user.id, id, head.bytes]);
        return json({ jobId: r.rows[0]?.job }, 202);
      },
    },
    {
      method: "POST", pattern: ["bonuses", ":id", "retry"], run: async (req, p) => {
        const user = await staff(deps, req, E, "bonus.retry");
        await db.query("select public.admin_retry_bonus($1,$2)", [user.id, uuid.parse(p.id)]);
        return json({ ok: true }, 202);
      },
    },
    {
      method: "PUT", pattern: ["bonuses", ":id", "text"], run: async (req, p) => {
        const user = await staff(deps, req, E, "bonus.text");
        const b = await readJson(req, AdminBonusText);
        await db.query("select public.admin_set_bonus_text($1,$2,$3,$4,$5)", [user.id, uuid.parse(p.id), b.title, b.description, b.rightsRef]);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["bonuses", ":id", "review"], run: async (req, p) => {
        const user = await staff(deps, req, E, "bonus.review");
        const b = await readJson(req, AdminBonusReview);
        await db.query("select public.admin_review_bonus($1,$2,$3,$4)", [user.id, uuid.parse(p.id), b.approved, b.note ?? null]);
        return json({ ok: true });
      },
    },
    {
      method: "DELETE", pattern: ["bonuses", ":id"], run: async (req, p) => {
        const user = await staff(deps, req, E, "bonus.delete");
        const r = await db.query<{ object_key: string }>("select * from public.admin_delete_bonus($1,$2)", [user.id, uuid.parse(p.id)]);
        for (const o of r.rows) {
          await deps.store.delete("private", o.object_key).catch((e: Error) => deps.log?.("bonus object delete failed", { key: o.object_key, error: e.message }));
        }
        return new Response(null, { status: 204 });
      },
    },
    {
      method: "PUT", pattern: ["products", ":id", "bonuses", "order"], run: async (req, p) => {
        const user = await staff(deps, req, E, "bonus.reorder");
        const b = await readJson(req, AdminBonusReorder);
        await db.query("select public.admin_reorder_bonuses($1,$2,$3)", [user.id, uuid.parse(p.id), b.bonusIds]);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["bonuses", ":id", "block"], run: async (req, p) => {
        const user = await staff(deps, req, ["admin"], "bonus.block");
        const b = await readJson(req, AdminBonusBlock);
        await db.query("select public.admin_block_bonus($1,$2,$3)", [user.id, uuid.parse(p.id), b.basis]);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["bonuses", ":id", "unblock"], run: async (req, p) => {
        const user = await staff(deps, req, ["admin"], "bonus.unblock");
        const b = await readJson(req, AdminBonusUnblock);
        await db.query("select public.admin_unblock_bonus($1,$2,$3)", [user.id, uuid.parse(p.id), b.note]);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["products", ":id", "photo-rights"], run: async (req, p) => {
        const user = await staff(deps, req, ["admin"], "photo_rights.upsert");
        const b = await readJson(req, AdminPhotoRightsInput);
        const r = await db.query<{ id: string }>("select public.admin_upsert_photo_rights($1,$2,$3,$4,$5,$6,$7,$8) as id", [
          user.id, b.id ?? null, uuid.parse(p.id), b.holder, b.termsRef, b.startsAt, b.endsAt, b.continuingAccess,
        ]);
        return json({ id: r.rows[0]?.id }, 201);
      },
    },

    // --------------------------------------------------------------- images
    {
      method: "POST", pattern: ["images", "upload"], run: async (req) => {
        const user = await staff(deps, req, E, "image.upload_begin");
        const b = await readJson(req, AdminImageUpload);
        const exists = await db.query(`select 1 from public.${IMAGE_TABLES[b.target].table} where id = $1`, [b.id]);
        if (!exists.rows[0]) throw new AppError("not_found", b.target);
        const key = `artwork/${b.target}s/${b.id}/${randomUUID()}.${IMAGE_EXT[b.contentType]}`;
        const upload = await deps.store.presignPut("public", key, { bytes: b.bytes, contentType: b.contentType, expiresInSeconds: IMAGE_UPLOAD_TTL });
        await audit(db, user.id, "image.upload_begin", b.id, { target: b.target, key });
        return json({ key, upload }, 201);
      },
    },
    {
      method: "POST", pattern: ["images", "complete"], run: async (req) => {
        const user = await staff(deps, req, E, "image.upload_complete");
        const b = await readJson(req, AdminImageComplete);
        const m = new RegExp(`^artwork/${b.target}s/${b.id}/[0-9a-f-]{36}\\.(jpg|png|webp)$`).exec(b.key);
        if (!m) throw new AppError("invalid_input", "key");
        const head = await deps.store.head("public", b.key);
        if (!head) throw new AppError("conflict", "not_uploaded: object not found in storage");
        const contentType = Object.entries(IMAGE_EXT).find(([, ext]) => ext === m[1])?.[0] ?? "";
        const prefix = await deps.store.readPrefix("public", b.key, 16);
        // The public bucket must never serve something that is not the declared image (e.g. HTML).
        if (head.bytes > IMAGE_MAX_BYTES || !prefix || !imageSignatureOk(prefix, contentType)) {
          await deps.store.delete("public", b.key);
          throw new AppError("invalid_input", "not a valid image");
        }
        const url = `${deps.publicBaseUrl}/${b.key}`;
        await withTx(db, async (c) => {
          const t = IMAGE_TABLES[b.target];
          const r = await c.query(`update public.${t.table} set ${t.url} = $2, ${t.approved} = false, updated_at = now() where id = $1`, [b.id, url]);
          if (r.rowCount === 0) throw new AppError("not_found", b.target);
          await audit(c, user.id, "image.upload_complete", b.id, { target: b.target, key: b.key });
        });
        return json({ url });
      },
    },
    {
      method: "POST", pattern: ["images", "review"], run: async (req) => {
        const user = await staff(deps, req, E, "image.review");
        const b = await readJson(req, AdminImageReview);
        await withTx(db, async (c) => {
          const t = IMAGE_TABLES[b.target];
          const r = await c.query(`update public.${t.table} set ${t.approved} = $2, updated_at = now() where id = $1 and ${t.url} is not null`, [b.id, b.approved]);
          if (r.rowCount === 0) throw new AppError("not_found", "image");
          await audit(c, user.id, "image.review", b.id, b);
        });
        return json({ ok: true });
      },
    },
    // --------------------------------------------------------------- goods / lotteries (ADR-0031)
    ...shopAdminRoutes(deps, (req, roles, action) => staff(deps, req, roles, action)),
    ...cardAdminRoutes(deps, (req, roles, action) => staff(deps, req, roles, action)),
  ];

  return async (req, path) => {
    const route = match(routes, req.method, path);
    if (!route) return json({ error: { code: "not_found", message: "no such admin endpoint", requestId: crypto.randomUUID() } }, 404);
    return handle(async (r) => {
      try {
        return await route.r.run(r, route.params);
      } catch (e) {
        throw dbError(e);
      }
    }, deps.log)(req);
  };
}

const ContractBody = z.object({
  castId: z.uuid(), agencyId: z.uuid().nullable(), adultVerified: z.boolean(), startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }).nullable(), continuingAccess: z.boolean(), termsRef: z.string().min(1), royaltyBps: z.int().min(0).max(10000).nullable(),
  // Royalty period counted from each product's first publication; separate from the sales permission (endsAt).
  royaltyMonths: z.int().min(1).max(240).nullable().optional(), royaltyBase: RoyaltyBase.optional(), withholding: z.boolean().optional(),
  // Download cards: on the list price, at this rate (null = royaltyBps). ADR-0040 §15.
  cardRoyaltyBps: z.int().min(0).max(10000).nullable().optional(),
}).strict();

function match(routes: Route[], method: string, path: string[]) {
  for (const r of routes) {
    if (r.method !== method || r.pattern.length !== path.length) continue;
    const params: Record<string, string> = {};
    let ok = true;
    r.pattern.forEach((seg, i) => {
      const actual = path[i] ?? "";
      if (seg.startsWith(":")) params[seg.slice(1)] = actual;
      else if (seg !== actual) ok = false;
    });
    if (ok) return { r, params };
  }
  return null;
}
