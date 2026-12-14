import { type PhotobookDetail, type PhotobookPhoto, type PhotobookSummary, type PhotoSource, signMediaTicket } from "@mimii/domain";
import { z } from "zod";
import type { ApiDeps } from "./api";
import { requireUser } from "./auth";
import { AppError } from "./errors";
import { handle, json, type Handler } from "./http";
import { rateLimit } from "./ratelimit";

/**
 * Premium photobooks (Phase2 P2-5, ADR-0018). Viewing needs a paid premium order with an unrevoked
 * grant (has_photobook_access); refunds close the book with no extra step. Photos are private: each
 * response carries short-lived media tickets for the viewing size and the thumbnail, never a storage
 * URL. Behind FEATURE_PHOTOBOOK_VIEWER: while off every route answers 404 `feature_disabled`.
 */
export type PhotobookDeps = Pick<ApiDeps, "db" | "log" | "verifyJwt" | "environment" | "photobookEnabled" | "mediaBaseUrl" | "mediaTicketSecret" | "mediaTicketTtlSeconds" | "previewBaseUrl">;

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
      product_id: string; slug: string; title: string; cast_slug: string; cast_name: string; photo_count: number; cover_key: string | null; purchased_at: Date;
    }>(
      `select p.id as product_id, p.slug, p.title, c.slug as cast_slug, c.name as cast_name,
              (select count(*)::int from public.photos ph where ph.product_id = p.id and ph.state = 'ready' and ph.approved) as photo_count,
              (select ph.sample_key from public.photos ph where ph.product_id = p.id and ph.sample_key is not null order by ph.position limit 1) as cover_key,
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
      coverUrl: x.cover_key ? `${deps.previewBaseUrl}/${x.cover_key}` : null,
      purchasedAt: x.purchased_at.toISOString(),
    }));
    return json({ items });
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
      const p = (await deps.db.query<{ slug: string; title: string; cast_slug: string; cast_name: string }>(
        `select p.slug, p.title, c.slug as cast_slug, c.name as cast_name from public.products p join public.casts c on c.id = p.cast_id where p.id = $1`,
        [productId],
      )).rows[0];
      if (!p) throw new AppError("forbidden", "no entitlement");
      // Only photos that passed review are part of what was sold (publishing requires all of them).
      const photos = await deps.db.query<{
        id: string; position: number; width: number; height: number; alt_text: string | null; blocked: boolean; view_key: string; thumb_key: string;
      }>(
        `select id, position, width, height, alt_text, blocked, view_key, thumb_key from public.photos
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
      const items: PhotobookPhoto[] = [];
      for (const ph of photos.rows) {
        const available = !ph.blocked;
        items.push({
          id: ph.id,
          position: ph.position,
          width: ph.width,
          height: ph.height,
          alt: available ? (ph.alt_text ?? "") : "掲載を終了した写真",
          available,
          view: available ? await source(ph.id, ph.view_key) : null,
          thumb: available ? await source(ph.id, ph.thumb_key) : null,
        });
      }
      const body: PhotobookDetail = {
        productId,
        slug: p.slug,
        title: p.title,
        cast: { slug: p.cast_slug, name: p.cast_name },
        photos: items,
        expiresAt: expiresAt.toISOString(),
      };
      return json(body);
    }, deps.log)(req);
}
