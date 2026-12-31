import {
  type PhotobookDetail, PhotobookLicenseRequest, type PhotobookPhoto, type PhotobookSummary, type PhotoSource, SceneBookQuery, type SceneBookResponse, signMediaTicket,
  signPhotobookLicense,
} from "@mimii/domain";
import { z } from "zod";
import type { ApiDeps } from "./api";
import { requireUser } from "./auth";
import { AppError } from "./errors";
import { handle, json, readJson, type Handler } from "./http";
import { rateLimit } from "./ratelimit";

/**
 * Photobooks (Phase2 P2-5 ADR-0018, photobook-only P2-6 ADR-0020). Viewing needs a paid order
 * (has_photobook_access); refunds close the book with no extra step. Photos are private: each
 * response carries short-lived media tickets, never a storage URL. The viewing size is always the
 * buyer's own watermarked copy (ADR-0021: purchase code marked into the photo); the unmarked copy is
 * for CMS reviewers only. Behind FEATURE_PHOTOBOOK_VIEWER: while off every route answers 404.
 */
export type PhotobookDeps = Pick<ApiDeps, "db" | "log" | "verifyJwt" | "environment" | "photobookEnabled" | "mediaBaseUrl" | "mediaTicketSecret" | "mediaTicketTtlSeconds" | "previewBaseUrl" | "licenseSigningKey" | "licenseTtlDays">;

const uuid = z.uuid();

function enabled(deps: PhotobookDeps) {
  if (!deps.photobookEnabled) throw new AppError("not_found", "photobooks are not enabled", undefined, "feature_disabled");
}

/** GET /v1/photobooks — the caller's photobooks (paid, not refunded) in this billing environment. */
export function listPhotobooks(deps: PhotobookDeps): Handler {
  return handle(async (req) => {
    enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    const r = await deps.db.query<{
      product_id: string; slug: string; title: string; cast_slug: string; cast_name: string; photo_count: number; page_count: number; cover_key: string | null; cover_art_color: string | null; purchased_at: Date;
    }>(
      `select p.id as product_id, p.slug, p.title, c.slug as cast_slug, c.name as cast_name,
              (select count(*)::int from public.photos ph where ph.product_id = p.id and ph.state = 'ready' and ph.approved) as photo_count,
              (select coalesce(sum(case when ph.spread then 2 else 1 end), 0)::int from public.photos ph where ph.product_id = p.id and ph.state = 'ready' and ph.approved) as page_count,
              (select ph.sample_key from public.photos ph where ph.product_id = p.id and ph.sample_key is not null order by ph.position limit 1) as cover_key,
              (select ph.art_color from public.photos ph where ph.product_id = p.id and ph.sample_key is not null order by ph.position limit 1) as cover_art_color,
              (select min(o.paid_at) from public.orders o where o.user_id = $1 and o.product_id = p.id and o.environment = $2
                  and o.state in ('paid','partially_refunded')) as purchased_at
         from public.products p join public.casts c on c.id = p.cast_id
        where p.kind in ('premium','photobook') and public.has_photobook_access($1, p.id, $2)
        order by purchased_at desc, p.id`,
      [user.id, deps.environment],
    );
    const items: PhotobookSummary[] = r.rows.map((x) => ({
      productId: x.product_id,
      slug: x.slug,
      title: x.title,
      cast: { slug: x.cast_slug, name: x.cast_name },
      photoCount: x.photo_count,
      pageCount: x.page_count,
      coverUrl: x.cover_key ? `${deps.previewBaseUrl}/${x.cover_key}` : null,
      artColor: x.cover_key ? x.cover_art_color : null,
      purchasedAt: x.purchased_at.toISOString(),
    }));
    return json({ items });
  }, deps.log);
}

/**
 * GET /v1/photobooks/scene-book?trackId= (ADR-0045): which owned 写真集＋ボイス work has scene photos
 * for this track. Lets the players open one book instead of every book the buyer owns (opening a
 * book queues the buyer's watermarked copies). Answers null, never 403, for a track the caller does
 * not own: the answer only ever names a book the caller can already open.
 */
export function getSceneBook(deps: PhotobookDeps): Handler {
  return handle(async (req) => {
    enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    const q = SceneBookQuery.parse(Object.fromEntries(new URL(req.url).searchParams));
    const r = await deps.db.query<{ product_id: string }>(
      `select s.product_id from public.photo_scenes s
        where s.track_id = $2 and public.has_photobook_access($1, s.product_id, $3)
        group by s.product_id order by s.product_id limit 1`,
      [user.id, q.trackId, deps.environment],
    );
    const body: SceneBookResponse = { productId: r.rows[0]?.product_id ?? null };
    return json(body);
  }, deps.log);
}

/** GET /v1/photobooks/:productId — photos with tickets. Not owned and not found answer the same 403. */
export function getPhotobook(deps: PhotobookDeps): (req: Request, productId: string) => Promise<Response> {
  return (req, productId) =>
    handle(async () => {
      enabled(deps);
      const user = await requireUser(req, deps.verifyJwt);
      await rateLimit(deps.db, "photobookOpen", user.id);
      if (!uuid.safeParse(productId).success) throw new AppError("forbidden", "no entitlement");
      const access = await deps.db.query<{ ok: boolean }>("select public.has_photobook_access($1,$2,$3) as ok", [user.id, productId, deps.environment]);
      // Same response for "does not exist" and "not owned" so product ids cannot be probed (T02).
      if (!access.rows[0]?.ok) throw new AppError("forbidden", "no entitlement");
      const p = (await deps.db.query<{ slug: string; title: string; cast_slug: string; cast_name: string; cover_art_color: string | null }>(
        `select p.slug, p.title, c.slug as cast_slug, c.name as cast_name,
                -- the cover's colour (ADR-0048 §2): the first public sample, as in the list
                (select ph.art_color from public.photos ph where ph.product_id = p.id and ph.sample_key is not null
                  order by ph.position limit 1) as cover_art_color
           from public.products p join public.casts c on c.id = p.cast_id where p.id = $1`,
        [productId],
      )).rows[0];
      if (!p) throw new AppError("forbidden", "no entitlement");
      // The buyer's copies are made from their first paid order (queued at payment; queued here too
      // for orders paid before watermarking existed, or retried after a failure).
      const order = (await deps.db.query<{ id: string }>(
        `select id from public.orders where user_id = $1 and product_id = $2 and environment = $3
            and state in ('paid','partially_refunded') order by paid_at nulls last, created_at limit 1`,
        [user.id, productId, deps.environment],
      )).rows[0];
      if (!order) throw new AppError("forbidden", "no entitlement");
      let markState = (await deps.db.query<{ s: string | null }>("select public.queue_photobook_mark($1) as s", [order.id])).rows[0]?.s ?? null;
      const copies = new Map<string, string>();
      if (markState === "ready") {
        const c = await deps.db.query<{ photo_id: string; view_key: string }>(
          "select photo_id, view_key from public.photobook_mark_copies where order_id = $1 and photo_id is not null", [order.id],
        );
        for (const r of c.rows) copies.set(r.photo_id, r.view_key);
      }
      // Only photos that passed review are part of what was sold (publishing requires all of them).
      const photos = await deps.db.query<{
        id: string; position: number; width: number; height: number; alt_text: string | null; blocked: boolean; thumb_key: string; spread: boolean;
      }>(
        `select id, position, width, height, alt_text, blocked, thumb_key, spread from public.photos
          where product_id = $1 and state = 'ready' and approved order by position`,
        [productId],
      );
      let expiresAt = new Date(Date.now() + deps.mediaTicketTtlSeconds * 1000);
      const source = async (photoId: string, key: string): Promise<PhotoSource> => {
        const t = await signMediaTicket(
          { sub: user.id, trk: photoId, ast: productId, ver: 1, key, pur: "photo" },
          deps.mediaTicketSecret,
          { ttlSeconds: deps.mediaTicketTtlSeconds },
        );
        if (t.expiresAt < expiresAt) expiresAt = t.expiresAt;
        return { url: `${deps.mediaBaseUrl}/m/${t.ticket}`, stream: { url: `${deps.mediaBaseUrl}/m`, headers: { authorization: `Bearer ${t.ticket}` } } };
      };
      if (markState === "ready" && photos.rows.some((ph) => !copies.has(ph.id))) {
        // A copy is missing (should not happen: the photo set is fixed once sold): make them again.
        markState = (await deps.db.query<{ s: string | null }>("select public.queue_photobook_mark($1, true) as s", [order.id])).rows[0]?.s ?? null;
        copies.clear();
      }
      const status: PhotobookDetail["status"] = markState === "ready" ? "ready" : markState === "failed" ? "failed" : "preparing";
      if (markState === "failed") deps.log?.("photobook copies failed", { orderId: order.id });
      const items: PhotobookPhoto[] = [];
      for (const ph of photos.rows) {
        const available = !ph.blocked;
        const viewKey = copies.get(ph.id);
        items.push({
          id: ph.id,
          position: ph.position,
          width: ph.width,
          height: ph.height,
          alt: available ? (ph.alt_text ?? "") : "掲載を終了した写真",
          spread: ph.spread,
          available,
          view: available && viewKey ? await source(ph.id, viewKey) : null,
          thumb: available ? await source(ph.id, ph.thumb_key) : null,
        });
      }
      // Scene photos (ADR-0045): only those whose photo the buyer can see.
      const usable = new Set(items.filter((x) => x.available).map((x) => x.id));
      const scenes = (await deps.db.query<{ track_id: string; start_ms: number; photo_id: string }>(
        "select track_id, start_ms, photo_id from public.photo_scenes where product_id = $1 order by track_id, start_ms",
        [productId],
      )).rows.filter((r) => usable.has(r.photo_id)).map((r) => ({ trackId: r.track_id, startMs: r.start_ms, photoId: r.photo_id }));
      const body: PhotobookDetail = {
        productId,
        slug: p.slug,
        title: p.title,
        cast: { slug: p.cast_slug, name: p.cast_name },
        artColor: p.cover_art_color,
        photos: items,
        status,
        expiresAt: expiresAt.toISOString(),
        scenes,
      };
      return json(body);
    }, deps.log)(req);
}

/**
 * POST /v1/photobooks/:productId/license — a signed offline license for this device (ADR-0026).
 * Same rules as audio downloads: 7 days, renewed online, at most 5 devices per account (audio and
 * photobooks together). Not owned / not found: 403; copies not made yet: 409 not_ready.
 */
export function photobookLicense(deps: PhotobookDeps): (req: Request, productId: string) => Promise<Response> {
  return (req, productId) =>
    handle(async () => {
      enabled(deps);
      const user = await requireUser(req, deps.verifyJwt);
      const body = await readJson(req, PhotobookLicenseRequest);
      await rateLimit(deps.db, "license", user.id);
      if (!uuid.safeParse(productId).success) throw new AppError("forbidden", "no entitlement");
      const r = await deps.db.query<{ license_id: string; expires_at: Date; issued_at: Date }>(
        "select * from public.issue_photobook_license($1,$2,$3,$4, make_interval(days => $5))",
        [user.id, productId, body.deviceId, deps.environment, deps.licenseTtlDays],
      );
      const row = r.rows[0];
      if (!row) throw new AppError("internal", "license not issued");
      const license = signPhotobookLicense(
        {
          v: 1, lid: row.license_id, sub: user.id, pbk: productId, dev: body.deviceId, env: deps.environment,
          iat: Math.floor(row.issued_at.getTime() / 1000), exp: Math.floor(row.expires_at.getTime() / 1000),
        },
        deps.licenseSigningKey,
      );
      return json({ license, expiresAt: row.expires_at.toISOString(), serverTime: new Date().toISOString() });
    }, deps.log)(req);
}
