import {
  type BonusItem, BonusLicenseRequest, type BonusListResponse, type BonusTeaser, isPhotobookKind, type PhotoSource, signBonusLicense, signMediaTicket,
} from "@mimii/domain";
import { z } from "zod";
import type { ApiDeps } from "./api";
import { requireUser } from "./auth";
import type { Db } from "./db";
import { AppError } from "./errors";
import { handle, json, readJson } from "./http";
import { rateLimit } from "./ratelimit";

/**
 * Purchase bonuses (Phase2 P2-8, ADR-0022). Opening them needs a paid order of the product
 * (has_bonus_access); refunds and revocations close them with no extra step. Files are private:
 * responses carry short-lived media tickets, never a storage URL. Wallpapers are the buyer's own
 * copy with the purchase code marked in (ADR-0021) and may be saved; voice and video only play in
 * the app / site (the app may keep them in its private storage for offline play under a signed
 * license, ADR-0027). Behind FEATURE_BONUS_CONTENT: while off the routes answer 404 and products list none.
 */
export type BonusDeps = Pick<ApiDeps, "db" | "log" | "verifyJwt" | "environment" | "bonusEnabled" | "photobookEnabled" | "mediaBaseUrl" | "mediaTicketSecret" | "mediaTicketTtlSeconds">;
export type BonusLicenseDeps = BonusDeps & Pick<ApiDeps, "licenseSigningKey" | "licenseTtlDays">;

/**
 * Voice and video tickets last long enough for a typical play-through without letting a copied URL
 * live for long; players fetch the list again when one expires and resume where they were.
 */
export const BONUS_PLAY_TTL_SECONDS = 900;

const uuid = z.uuid();
// Lottery-only items are prizes of a digital lottery (ADR-0031): never part of the product's bonuses.
const VISIBLE = "b.state = 'ready' and b.approved and not b.blocked and not b.lottery_only";

/** Product page: titles of the reviewed, unblocked bonuses (no media before purchase). */
export async function loadBonusTeasers(db: Db, productId: string): Promise<BonusTeaser[]> {
  const r = await db.query<{ kind: BonusTeaser["kind"]; title: string }>(
    `select b.kind, b.title from public.bonus_items b where b.product_id = $1 and ${VISIBLE} order by b.position`,
    [productId],
  );
  return r.rows;
}

/** The product, if the user may open its bonuses. Not owned and not found answer the same 403 (T02). */
async function ownedProduct(deps: BonusDeps, userId: string, productId: string): Promise<{ slug: string; title: string; kind: string }> {
  if (!uuid.safeParse(productId).success) throw new AppError("forbidden", "no entitlement");
  const access = await deps.db.query<{ ok: boolean }>("select public.has_bonus_access($1,$2,$3) as ok", [userId, productId, deps.environment]);
  if (!access.rows[0]?.ok) throw new AppError("forbidden", "no entitlement");
  const p = (await deps.db.query<{ slug: string; title: string; kind: string }>(
    "select slug, title, kind from public.products where id = $1", [productId],
  )).rows[0];
  // Photobook kinds exist only while FEATURE_PHOTOBOOK_VIEWER is on (ADR-0018).
  if (!p || (isPhotobookKind(p.kind) && !deps.photobookEnabled)) throw new AppError("forbidden", "no entitlement");
  return p;
}

/** GET /v1/products/:productId/bonuses — the bonuses with tickets. Not owned and not found answer the same 403. */
export function getBonuses(deps: BonusDeps): (req: Request, productId: string) => Promise<Response> {
  return (req, productId) =>
    handle(async () => {
      if (!deps.bonusEnabled) throw new AppError("not_found", "bonuses are not enabled", undefined, "feature_disabled");
      const user = await requireUser(req, deps.verifyJwt);
      await rateLimit(deps.db, "bonusOpen", user.id);
      const p = await ownedProduct(deps, user.id, productId);

      // Every item that buyers have been shown stays listed; a blocked one is a placeholder.
      const rows = (await deps.db.query<{
        id: string; kind: BonusItem["kind"]; title: string; description: string; blocked: boolean;
        width: number | null; height: number | null; duration_ms: number | null; media_key: string; thumb_key: string | null; media_bytes: string;
      }>(
        `select b.id, b.kind, b.title, b.description, b.blocked, b.width, b.height, b.duration_ms, b.media_key, b.thumb_key, b.media_bytes
           from public.bonus_items b
          where b.product_id = $1 and b.state = 'ready' and b.approved and not b.lottery_only
          order by b.position`,
        [productId],
      )).rows;

      // Wallpapers: the buyer's own marked copies, made from their first paid order.
      const walls = rows.filter((b) => b.kind === "wallpaper" && !b.blocked);
      const copies = new Map<string, string>();
      let markState: string | null = "ready";
      if (walls.length > 0) {
        const order = (await deps.db.query<{ id: string }>(
          `select id from public.orders where user_id = $1 and product_id = $2 and environment = $3
              and state in ('paid','partially_refunded') order by paid_at nulls last, created_at limit 1`,
          [user.id, productId, deps.environment],
        )).rows[0];
        if (!order) throw new AppError("forbidden", "no entitlement");
        markState = (await deps.db.query<{ s: string | null }>("select public.queue_photobook_mark($1) as s", [order.id])).rows[0]?.s ?? null;
        if (markState === "ready") {
          const c = await deps.db.query<{ bonus_id: string; view_key: string }>(
            "select bonus_id, view_key from public.photobook_mark_copies where order_id = $1 and bonus_id is not null", [order.id],
          );
          for (const r of c.rows) copies.set(r.bonus_id, r.view_key);
          if (walls.some((w) => !copies.has(w.id))) {
            // A wallpaper added after the purchase: make the missing copy (the others are kept).
            markState = (await deps.db.query<{ s: string | null }>("select public.queue_photobook_mark($1, true) as s", [order.id])).rows[0]?.s ?? null;
          }
        }
        if (markState === "failed") deps.log?.("bonus wallpaper copies failed", { orderId: order.id });
      }

      let expiresAt = new Date(Date.now() + BONUS_PLAY_TTL_SECONDS * 1000);
      const source = async (bonusId: string, key: string, ttlSeconds: number): Promise<PhotoSource> => {
        const t = await signMediaTicket({ sub: user.id, trk: bonusId, ast: productId, ver: 1, key, pur: "bonus" }, deps.mediaTicketSecret, { ttlSeconds });
        if (t.expiresAt < expiresAt) expiresAt = t.expiresAt;
        return { url: `${deps.mediaBaseUrl}/m/${t.ticket}`, stream: { url: `${deps.mediaBaseUrl}/m`, headers: { authorization: `Bearer ${t.ticket}` } } };
      };
      const items: BonusItem[] = [];
      for (const b of rows) {
        const available = !b.blocked;
        const ttl = b.kind === "wallpaper" ? deps.mediaTicketTtlSeconds : Math.max(deps.mediaTicketTtlSeconds, BONUS_PLAY_TTL_SECONDS);
        const mediaKey = b.kind === "wallpaper" ? (markState === "ready" ? copies.get(b.id) : undefined) : b.media_key;
        items.push({
          id: b.id,
          kind: b.kind,
          title: available ? b.title : "配信を終了した特典",
          description: available ? b.description : "",
          available,
          width: available ? b.width : null,
          height: available ? b.height : null,
          durationMs: available ? b.duration_ms : null,
          media: available && mediaKey ? await source(b.id, mediaKey, ttl) : null,
          thumb: available && b.thumb_key ? await source(b.id, b.thumb_key, deps.mediaTicketTtlSeconds) : null,
          saveable: available && b.kind === "wallpaper",
          // bigint arrives as a string; the wallpaper copy differs from media_bytes, so none is given.
          bytes: available && b.kind !== "wallpaper" ? Number(b.media_bytes) : null,
        });
      }
      const body: BonusListResponse = {
        productId,
        slug: p.slug,
        title: p.title,
        items,
        status: markState === "ready" ? "ready" : markState === "failed" ? "failed" : "preparing",
        expiresAt: expiresAt.toISOString(),
      };
      return json(body);
    }, deps.log)(req);
}

/**
 * POST /v1/products/:productId/bonuses/license — a signed license to keep the product's voice and
 * video bonuses on this device for offline play (ADR-0027). Same rules as audio downloads and
 * photobooks: 7 days, renewed online, at most 5 devices per account across all three. Not owned /
 * not found: 403; no voice or video bonus: 409 not_ready; too many devices: 409 device_limit.
 */
export function bonusLicense(deps: BonusLicenseDeps): (req: Request, productId: string) => Promise<Response> {
  return (req, productId) =>
    handle(async () => {
      if (!deps.bonusEnabled) throw new AppError("not_found", "bonuses are not enabled", undefined, "feature_disabled");
      const user = await requireUser(req, deps.verifyJwt);
      const body = await readJson(req, BonusLicenseRequest);
      await rateLimit(deps.db, "license", user.id);
      await ownedProduct(deps, user.id, productId);
      const r = await deps.db.query<{ license_id: string; expires_at: Date; issued_at: Date }>(
        "select * from public.issue_bonus_license($1,$2,$3,$4, make_interval(days => $5))",
        [user.id, productId, body.deviceId, deps.environment, deps.licenseTtlDays],
      );
      const row = r.rows[0];
      if (!row) throw new AppError("internal", "license not issued");
      const license = signBonusLicense(
        {
          v: 1, lid: row.license_id, sub: user.id, bnp: productId, dev: body.deviceId, env: deps.environment,
          iat: Math.floor(row.issued_at.getTime() / 1000), exp: Math.floor(row.expires_at.getTime() / 1000),
        },
        deps.licenseSigningKey,
      );
      return json({ license, expiresAt: row.expires_at.toISOString(), serverTime: new Date().toISOString() });
    }, deps.log)(req);
}
