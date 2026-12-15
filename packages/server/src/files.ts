import {
  audioFileName,
  type DownloadFile,
  type FileProductSummary,
  FileDownloadRequest,
  type FileDownloadResponse,
  isPhotobookKind,
  photoFileName,
  photosZipName,
  type ProductFiles,
  signMediaTicket,
} from "@mimii/domain";
import { z } from "zod";
import type { ApiDeps } from "./api";
import { requireUser } from "./auth";
import type { Db } from "./db";
import { AppError } from "./errors";
import { handle, json, readJson, type Handler } from "./http";
import { rateLimit } from "./ratelimit";

/**
 * File downloads on the Web (Phase2 P2-9, ADR-0023). Per product, when the rights holder allowed it
 * (two-person approval in the CMS), buyers may keep:
 *   - voice tracks they own (has_track_access): the delivery AAC, never a master;
 *   - photobook photos (has_photobook_access): their own copies with the purchase code marked in
 *     (ADR-0021), never the unmarked viewing size.
 * Files go out through attachment tickets (purpose "file") on the media Worker. Every download is
 * logged. Not owned and not found answer the same 403. Behind FEATURE_FILE_DOWNLOAD (404 while off).
 */
export type FileDeps = Pick<ApiDeps, "db" | "log" | "verifyJwt" | "environment" | "fileDownloadEnabled" | "photobookEnabled" | "mediaBaseUrl" | "mediaTicketSecret">;

/**
 * Download tickets: long enough to start a large file on a slow line (the longest track, 120 minutes,
 * is about 230 MB). The Worker checks the ticket when a request starts, so a transfer in progress finishes;
 * resuming after it expires needs a new click.
 */
export const FILE_TICKET_TTL_SECONDS = 900;

const uuid = z.uuid();

/** What a product allows (photos only for photobook kinds, voice only for kinds with tracks). */
export async function loadFileDownloadSetting(db: Db, productId: string, kind: string): Promise<{ audio: boolean; photos: boolean }> {
  const r = (await db.query<{ audio: boolean; photos: boolean }>("select * from public.product_file_download($1)", [productId])).rows[0];
  return {
    audio: (r?.audio ?? false) && kind !== "photobook",
    photos: (r?.photos ?? false) && isPhotobookKind(kind),
  };
}

interface Context {
  userId: string;
  productId: string;
  slug: string;
  title: string;
  kind: string;
  allowed: { audio: boolean; photos: boolean };
}

/** Checks the flag, the product and that the caller owns something of it; same 403 otherwise. */
async function context(deps: FileDeps, req: Request, productId: string): Promise<Context> {
  if (!deps.fileDownloadEnabled) throw new AppError("not_found", "file downloads are not enabled", undefined, "feature_disabled");
  const user = await requireUser(req, deps.verifyJwt);
  if (!uuid.safeParse(productId).success) throw new AppError("forbidden", "no entitlement");
  const p = (await deps.db.query<{ slug: string; title: string; kind: string; owns: boolean }>(
    `select p.slug, p.title, p.kind,
            (exists (select 1 from public.owned_track_ids($1, p.id, $3))
             or (p.kind in ('premium','photobook') and public.has_photobook_access($1, p.id, $3))) as owns
       from public.products p where p.id = $2`,
    [user.id, productId, deps.environment],
  )).rows[0];
  // Same response for "does not exist" and "not owned" so product ids cannot be probed (T02).
  if (!p || !p.owns) throw new AppError("forbidden", "no entitlement");
  // Photobook kinds exist only while FEATURE_PHOTOBOOK_VIEWER is on (ADR-0018).
  if (isPhotobookKind(p.kind) && !deps.photobookEnabled) throw new AppError("forbidden", "no entitlement");
  const allowed = await loadFileDownloadSetting(deps.db, productId, p.kind);
  return { userId: user.id, productId, slug: p.slug, title: p.title, kind: p.kind, allowed };
}

interface TrackRow { track_id: string; position: number; title: string; duration_ms: number; owned: boolean; asset_id: string | null; object_key: string | null; version: number | null; bytes: string | null }

async function tracks(deps: FileDeps, c: Context): Promise<TrackRow[]> {
  return (await deps.db.query<TrackRow>(
    `select pt.track_id, pt.position, t.title, t.duration_ms,
            public.has_track_access($1, pt.track_id, $3) as owned,
            a.id as asset_id, a.object_key, a.version, a.bytes
       from public.product_tracks pt join public.tracks t on t.id = pt.track_id
       left join lateral (select id, object_key, version, bytes from public.assets
                           where track_id = t.id and kind = 'delivery' and bucket = 'private' and state = 'ready' and qc_passed
                           order by version desc limit 1) a on true
      where pt.product_id = $2 order by pt.position`,
    [c.userId, c.productId, deps.environment],
  )).rows;
}

interface PhotoState { orderId: string | null; status: "ready" | "preparing" | "failed"; photos: Array<{ id: string; position: number; blocked: boolean; copyKey: string | null }> }

/** The buyer's marked copies, made from their first paid order (as in the photobook viewer). */
async function photoState(deps: FileDeps, c: Context): Promise<PhotoState> {
  const access = (await deps.db.query<{ ok: boolean }>("select public.has_photobook_access($1,$2,$3) as ok", [c.userId, c.productId, deps.environment])).rows[0]?.ok;
  if (!access) return { orderId: null, status: "ready", photos: [] };
  const order = (await deps.db.query<{ id: string }>(
    `select id from public.orders where user_id = $1 and product_id = $2 and environment = $3
        and state in ('paid','partially_refunded') order by paid_at nulls last, created_at limit 1`,
    [c.userId, c.productId, deps.environment],
  )).rows[0];
  if (!order) return { orderId: null, status: "ready", photos: [] };
  let mark = (await deps.db.query<{ s: string | null }>("select public.queue_photobook_mark($1) as s", [order.id])).rows[0]?.s ?? null;
  const rows = (await deps.db.query<{ id: string; position: number; blocked: boolean; copy_key: string | null }>(
    `select ph.id, ph.position, ph.blocked, c.view_key as copy_key
       from public.photos ph
       left join public.photobook_mark_copies c on c.photo_id = ph.id and c.order_id = $2
      where ph.product_id = $1 and ph.state = 'ready' and ph.approved order by ph.position`,
    [c.productId, order.id],
  )).rows;
  if (mark === "ready" && rows.some((r) => !r.copy_key)) {
    mark = (await deps.db.query<{ s: string | null }>("select public.queue_photobook_mark($1, true) as s", [order.id])).rows[0]?.s ?? null;
  }
  const status = mark === "ready" ? "ready" : mark === "failed" ? "failed" : "preparing";
  return {
    orderId: order.id,
    status,
    photos: rows.map((r) => ({ id: r.id, position: r.position, blocked: r.blocked, copyKey: status === "ready" ? r.copy_key : null })),
  };
}

/** GET /v1/files — the caller's products (this billing environment) that offer file downloads. */
export function listFileProducts(deps: FileDeps): Handler {
  return handle(async (req) => {
    if (!deps.fileDownloadEnabled) throw new AppError("not_found", "file downloads are not enabled", undefined, "feature_disabled");
    const user = await requireUser(req, deps.verifyJwt);
    const r = await deps.db.query<{ id: string; slug: string; title: string; kind: string; audio: boolean; photos: boolean; owns_tracks: boolean; owns_book: boolean }>(
      `select p.id, p.slug, p.title, p.kind, d.audio, d.photos,
              exists (select 1 from public.owned_track_ids($1, p.id, $2)) as owns_tracks,
              (p.kind in ('premium','photobook') and public.has_photobook_access($1, p.id, $2)) as owns_book
         from public.product_file_downloads d join public.products p on p.id = d.product_id
        where (d.audio or d.photos)
          and exists (select 1 from public.orders o where o.user_id = $1 and o.product_id = p.id and o.environment = $2
                         and o.state in ('paid','partially_refunded'))
        order by p.title, p.id`,
      [user.id, deps.environment],
    );
    const items: FileProductSummary[] = [];
    for (const x of r.rows) {
      if (isPhotobookKind(x.kind) && !deps.photobookEnabled) continue;
      const audio = x.audio && x.kind !== "photobook" && x.owns_tracks;
      const photos = x.photos && isPhotobookKind(x.kind) && x.owns_book;
      if (audio || photos) items.push({ productId: x.id, slug: x.slug, title: x.title, audio, photos });
    }
    return json({ items });
  }, deps.log);
}

/** GET /v1/products/:productId/files — what the caller may download (no tickets). */
export function getProductFiles(deps: FileDeps): (req: Request, productId: string) => Promise<Response> {
  return (req, productId) =>
    handle(async () => {
      const c = await context(deps, req, productId);
      const audio = c.allowed.audio ? await tracks(deps, c) : [];
      const ps = c.allowed.photos ? await photoState(deps, c) : { orderId: null, status: "ready" as const, photos: [] };
      const body: ProductFiles = {
        productId: c.productId,
        slug: c.slug,
        title: c.title,
        audio: {
          allowed: c.allowed.audio,
          items: audio.map((t) => ({
            trackId: t.track_id,
            position: t.position,
            title: t.title,
            durationMs: t.duration_ms,
            bytes: t.bytes === null ? null : Number(t.bytes),
            fileName: audioFileName(c.title, t.position, t.title),
            available: t.owned && t.object_key !== null,
          })),
        },
        photos: {
          allowed: c.allowed.photos && ps.orderId !== null,
          status: ps.status,
          zipName: photosZipName(c.title),
          items: ps.photos.map((p) => ({ photoId: p.id, position: p.position, fileName: photoFileName(c.title, p.position), available: !p.blocked })),
        },
      };
      return json(body);
    }, deps.log)(req);
}

/** POST /v1/products/:productId/files/download — attachment tickets for one file or every photo. */
export function downloadProductFile(deps: FileDeps): (req: Request, productId: string) => Promise<Response> {
  return (req, productId) =>
    handle(async () => {
      const c = await context(deps, req, productId);
      const body = await readJson(req, FileDownloadRequest);
      await rateLimit(deps.db, "fileDownload", c.userId);
      await rateLimit(deps.db, "fileDownloadDaily", c.userId);
      const sign = async (trk: string, ast: string, ver: number, key: string, name: string): Promise<{ file: DownloadFile; expiresAt: Date }> => {
        const t = await signMediaTicket({ sub: c.userId, trk, ast, ver, key, pur: "file", fn: name }, deps.mediaTicketSecret, { ttlSeconds: FILE_TICKET_TTL_SECONDS });
        return {
          file: { name, url: `${deps.mediaBaseUrl}/m/${t.ticket}`, stream: { url: `${deps.mediaBaseUrl}/m`, headers: { authorization: `Bearer ${t.ticket}` } } },
          expiresAt: t.expiresAt,
        };
      };
      const files: DownloadFile[] = [];
      let expiresAt = new Date(Date.now() + FILE_TICKET_TTL_SECONDS * 1000);
      let orderId: string | null;
      let itemId: string | null;

      if (body.kind === "audio") {
        if (!c.allowed.audio) throw new AppError("forbidden", "downloads are not offered for this product");
        const t = (await tracks(deps, c)).find((x) => x.track_id === body.trackId);
        // Not part of this product, not owned (refunded part of a set) or stopped: the same answer.
        if (!t || !t.owned) throw new AppError("forbidden", "no entitlement");
        if (!t.object_key || !t.asset_id || t.version === null) throw new AppError("unavailable", "audio not available");
        const s = await sign(t.track_id, t.asset_id, t.version, t.object_key, audioFileName(c.title, t.position, t.title));
        files.push(s.file);
        expiresAt = s.expiresAt;
        itemId = t.track_id;
        orderId = (await deps.db.query<{ id: string }>(
          `select o.id from public.purchase_grants g join public.orders o on o.id = g.order_id
            where g.user_id = $1 and g.track_id = $2 and g.revoked_at is null and o.environment = $3
              and o.state in ('paid','partially_refunded') order by o.paid_at nulls last limit 1`,
          [c.userId, t.track_id, deps.environment],
        )).rows[0]?.id ?? null;
      } else {
        if (!c.allowed.photos) throw new AppError("forbidden", "downloads are not offered for this product");
        const ps = await photoState(deps, c);
        if (!ps.orderId) throw new AppError("forbidden", "no entitlement");
        if (ps.status !== "ready") throw new AppError("conflict", `photos are ${ps.status}`, undefined, "not_ready");
        const wanted = body.kind === "photo" ? ps.photos.filter((p) => p.id === body.photoId) : ps.photos;
        if (body.kind === "photo" && wanted.length === 0) throw new AppError("forbidden", "no entitlement");
        for (const p of wanted) {
          if (p.blocked || !p.copyKey) {
            if (body.kind === "photo") throw new AppError("forbidden", "photo not available");
            continue;
          }
          const s = await sign(p.id, c.productId, 1, p.copyKey, photoFileName(c.title, p.position));
          files.push(s.file);
          if (s.expiresAt < expiresAt) expiresAt = s.expiresAt;
        }
        orderId = ps.orderId;
        itemId = body.kind === "photo" ? body.photoId : null;
      }

      await deps.db.query(
        "insert into public.file_downloads(user_id, product_id, order_id, kind, item_id, environment) values ($1,$2,$3,$4,$5,$6)",
        [c.userId, c.productId, orderId, body.kind, itemId, deps.environment],
      );
      const res: FileDownloadResponse = { files, expiresAt: expiresAt.toISOString() };
      return json(res);
    }, deps.log)(req);
}
