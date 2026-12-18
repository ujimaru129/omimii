import { createHmac } from "node:crypto";
import {
  GiftClaimOutcome,
  type GiftClaimResponse,
  GiftCreateRequest,
  type GiftOpenResponse,
  type GiftOpenState,
  type GiftProduct,
  giftLinkUrl,
  type GiftState,
  GiftTokenRequest,
  isPhotobookKind,
  type SentGift,
  signGiftToken,
  verifyGiftToken, GIFT_CHECKOUT_EXPIRES_MINUTES,
} from "@mimii/domain";
import { z } from "zod";
import type { ApiDeps } from "./api";
import { optionalUser, requireUser } from "./auth";
import { drainBillingInbox, verifyStripeSession } from "./billing/service";
import { AppError } from "./errors";
import { handle, json, readJson, type Handler } from "./http";
import { clientAddress } from "./insights";
import { rateLimit } from "./ratelimit";

/**
 * Gifts of digital products (ADR-0032). Bought on the Web (Stripe, card only), received on the Web:
 * the recipient signs in and the order becomes theirs, with every grant apply_verified_purchase made
 * for it. Nothing here pays or grants: payment goes through the usual verified Stripe path.
 */
type GiftDeps = Pick<ApiDeps, "db" | "log" | "verifyJwt" | "environment" | "stripe" | "revenueCat" | "allowedRevenueCatAppIds"
  | "webBaseUrl" | "previewBaseUrl" | "photobookEnabled" | "giftsEnabled" | "giftLinkSecret">;

const uuid = z.uuid();

function enabled(deps: GiftDeps): Uint8Array {
  if (!deps.giftsEnabled) throw new AppError("not_found", "gifts are not enabled", undefined, "feature_disabled");
  if (!deps.giftLinkSecret || deps.giftLinkSecret.length < 32) throw new AppError("unavailable", "gift links are not configured");
  return deps.giftLinkSecret;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

// The product as the card shows it: the first approved track artwork, else the first public photo sample.
export const PRODUCT_COLS = `p.id as product_id, p.slug, p.title, p.kind, c.name as cast_name,
  coalesce((select t.artwork_url from public.product_tracks pt join public.tracks t on t.id = pt.track_id
             where pt.product_id = p.id and t.artwork_approved order by pt.position limit 1),
           (select ph.sample_key from public.photos ph
             where ph.product_id = p.id and ph.sample_key is not null and ph.approved and not ph.blocked
             order by ph.position limit 1)) as artwork`;

export type ProductRow = { product_id: string; slug: string; title: string; kind: string; cast_name: string; artwork: string | null };

export function product(r: ProductRow, deps: Pick<GiftDeps, "previewBaseUrl">): GiftProduct {
  const art = r.artwork && !/^https?:\/\//.test(r.artwork) ? `${deps.previewBaseUrl}/${r.artwork}` : r.artwork;
  return { id: r.product_id, slug: r.slug, title: r.title, kind: r.kind, castName: r.cast_name, artworkUrl: art };
}

// ------------------------------------------------------------------------------------- buying
/** POST /v1/gifts — a gift checkout. The price is the product's Web price on the server. */
export function createGift(deps: ApiDeps): Handler {
  return handle(async (req) => {
    enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    const body = await readJson(req, GiftCreateRequest);
    await rateLimit(deps.db, "giftCreate", user.id);
    if (!deps.photobookEnabled) {
      const k = await deps.db.query<{ kind: string }>("select kind from public.products where id = $1", [body.productId]);
      if (isPhotobookKind(k.rows[0]?.kind ?? "")) throw new AppError("conflict", "not_for_sale: photobooks are not enabled", undefined, "not_for_sale");
    }
    const r = await deps.db.query<{ order_id: string; reused: boolean; sku_external_id: string; amount_minor: string }>(
      "select * from public.create_gift_order($1,$2,$3,$4,$5,$6,$7)",
      [user.id, body.productId, body.idempotencyKey, deps.environment, body.senderName, body.message ?? null, body.card],
    );
    const o = r.rows[0];
    if (!o) throw new AppError("internal", "gift order not created");
    const slug = (await deps.db.query<{ slug: string }>("select slug from public.products where id = $1", [body.productId])).rows[0]?.slug ?? "";
    const session = await deps.stripe.createCheckoutSession({
      orderId: o.order_id,
      userId: user.id,
      priceId: o.sku_external_id,
      successUrl: `${deps.webBaseUrl}/gifts/${o.order_id}`,
      cancelUrl: `${deps.webBaseUrl}/gift/new/${slug}`,
      idempotencyKey: body.idempotencyKey,
      cardOnly: true,
      expiresAt: new Date(Date.now() + GIFT_CHECKOUT_EXPIRES_MINUTES * 60_000),
    });
    await deps.db.query(
      "update public.orders set provider_session_id = coalesce(provider_session_id, $2), state = case when state = 'created' then 'pending' else state end, updated_at = now() where id = $1",
      [o.order_id, session.id],
    );
    return json({ url: session.url, orderId: o.order_id });
  }, deps.log);
}

type SentRow = ProductRow & {
  order_id: string; state: GiftState; sender_name: string; message: string | null; card: SentGift["card"]; amount_minor: string | null;
  created_at: Date; paid_at: Date | null; expires_at: Date | null; claimed_at: Date | null; link_version: number;
  order_state: string; provider_session_id: string | null;
};
const SENT_SQL = `select g.order_id, public.gift_state(g.order_id) as state, g.sender_name, g.message, g.card, o.amount_minor,
       g.created_at, o.paid_at, g.expires_at, g.claimed_at, g.link_version, o.state as order_state, o.provider_session_id, ${PRODUCT_COLS}
  from public.gifts g join public.orders o on o.id = g.order_id
  join public.products p on p.id = o.product_id join public.casts c on c.id = p.cast_id
 where g.buyer_id = $1 and o.environment = $2`;

async function sent(r: SentRow, deps: GiftDeps, secret: Uint8Array, withLink: boolean): Promise<SentGift> {
  return {
    orderId: r.order_id,
    state: r.state,
    product: product(r, deps),
    senderName: r.sender_name,
    message: r.message,
    card: r.card,
    amount: r.amount_minor == null ? null : Number(r.amount_minor),
    createdAt: r.created_at.toISOString(),
    paidAt: iso(r.paid_at),
    expiresAt: iso(r.expires_at),
    claimedAt: iso(r.claimed_at),
    link: withLink && r.state === "ready" ? giftLinkUrl(deps.webBaseUrl, await signGiftToken(secret, r.order_id, r.link_version)) : null,
  };
}

/** GET /v1/gifts/sent — the buyer's gifts, newest first (no links: open one to get it). */
export function listSentGifts(deps: GiftDeps): Handler {
  return handle(async (req) => {
    const secret = enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    await rateLimit(deps.db, "giftManage", user.id);
    const r = await deps.db.query<SentRow>(`${SENT_SQL} and o.state <> 'created' order by g.created_at desc limit 100`, [user.id, deps.environment]);
    return json({ items: await Promise.all(r.rows.map((x) => sent(x, deps, secret, false))) });
  }, deps.log);
}

/**
 * GET /v1/gifts/sent/:id — one gift with its link. The page after Stripe polls this: while unpaid it
 * processes webhooks that arrived and asks Stripe directly (the same verified path as GET /v1/orders/:id).
 */
export function getSentGift(deps: GiftDeps): (req: Request, orderId: string) => Promise<Response> {
  return (req, orderId) =>
    handle(async () => {
      const secret = enabled(deps);
      const user = await requireUser(req, deps.verifyJwt);
      if (!uuid.safeParse(orderId).success) throw new AppError("not_found", "gift not found");
      await rateLimit(deps.db, "orderPoll", user.id);
      const read = async () => (await deps.db.query<SentRow>(`${SENT_SQL} and g.order_id = $3`, [user.id, deps.environment, orderId])).rows[0];
      let g = await read();
      if (!g) throw new AppError("not_found", "gift not found");
      if (g.state === "unpaid" && g.provider_session_id) {
        await drainBillingInbox(deps, 10);
        g = (await read()) ?? g;
        if (g.state === "unpaid" && g.provider_session_id) {
          try {
            await verifyStripeSession(deps, deps.environment, g.provider_session_id);
            g = (await read()) ?? g;
          } catch (e) {
            deps.log?.("gift poll: stripe verification failed", { orderId, error: (e as Error).message });
          }
        }
      }
      return json(await sent(g, deps, secret, true));
    }, deps.log)(req);
}

const ACTION_SQL = {
  reissue: "select public.reissue_gift_link($1,$2,$3)::text as r",
  cancel: "select public.cancel_gift($1,$2,$3) as r",
  keep: "select public.keep_gift($1,$2,$3) as r",
} as const;

/** POST /v1/gifts/sent/:id/{reissue|cancel|keep} — the buyer's actions; answers the updated gift. */
export function giftAction(deps: GiftDeps, action: keyof typeof ACTION_SQL): (req: Request, orderId: string) => Promise<Response> {
  return (req, orderId) =>
    handle(async () => {
      const secret = enabled(deps);
      const user = await requireUser(req, deps.verifyJwt);
      if (!uuid.safeParse(orderId).success) throw new AppError("not_found", "gift not found");
      await rateLimit(deps.db, "giftManage", user.id);
      await deps.db.query(ACTION_SQL[action], [orderId, user.id, deps.environment]);
      const g = (await deps.db.query<SentRow>(`${SENT_SQL} and g.order_id = $3`, [user.id, deps.environment, orderId])).rows[0];
      if (!g) throw new AppError("not_found", "gift not found");
      return json(await sent(g, deps, secret, true));
    }, deps.log)(req);
}

// ------------------------------------------------------------------------------------- receiving
async function readToken(deps: GiftDeps, secret: Uint8Array, req: Request): Promise<{ orderId: string; version: number } | null> {
  const body = await readJson(req, GiftTokenRequest);
  return verifyGiftToken(secret, body.token);
}

type OpenRow = ProductRow & { state: GiftState; sender_name: string; message: string | null; card: SentGift["card"]; expires_at: Date | null;
  link_version: number; buyer_id: string | null; recipient_id: string | null; environment: string };

const EMPTY: Omit<GiftOpenResponse, "state"> = { senderName: null, message: null, card: null, product: null, expiresAt: null, alreadyOwned: null };

/**
 * POST /v1/gifts/open {token} — the recipient's card. No sign-in needed (the link is the invitation);
 * the token is in the body, never in a URL. Name, message and product only while the gift can still be
 * received by this visitor.
 */
export function openGift(deps: GiftDeps): Handler {
  return handle(async (req) => {
    const secret = enabled(deps);
    const subject = createHmac("sha256", secret).update(`giftopen:${clientAddress(req)}`).digest("base64url").slice(0, 22);
    await rateLimit(deps.db, "giftOpen", subject);
    const user = await optionalUser(req, deps.verifyJwt);
    const t = await readToken(deps, secret, req);
    const answer = (state: GiftOpenState, extra: Partial<GiftOpenResponse> = {}) => json({ ...EMPTY, state, ...extra } satisfies GiftOpenResponse);
    if (!t) return answer("not_found");
    const g = (await deps.db.query<OpenRow>(
      `select public.gift_state(g.order_id) as state, g.sender_name, g.message, g.card, g.expires_at, g.link_version, g.buyer_id,
              g.recipient_id, o.environment, ${PRODUCT_COLS}
         from public.gifts g join public.orders o on o.id = g.order_id
         join public.products p on p.id = o.product_id join public.casts c on c.id = p.cast_id
        where g.order_id = $1`,
      [t.orderId],
    )).rows[0];
    if (!g || g.environment !== deps.environment) return answer("not_found");
    if (g.link_version !== t.version) return answer("link_replaced");
    const card = { senderName: g.sender_name || null, message: g.message, card: g.card, product: product(g, deps), expiresAt: iso(g.expires_at) };
    if (g.state === "claimed") return user && g.recipient_id === user.id ? answer("claimed_by_you", card) : answer("already_claimed");
    if (g.state === "unpaid") return answer("not_ready");
    if (g.state === "expired") return answer("expired");
    if (g.state !== "ready") return answer("unavailable");
    if (user && g.buyer_id === user.id) return answer("own_gift", card);
    const owned = user
      ? (await deps.db.query<{ o: boolean }>("select public.gift_already_owned($1,$2,$3) as o", [user.id, t.orderId, deps.environment])).rows[0]?.o === true
      : null;
    return answer("ready", { ...card, alreadyOwned: owned });
  }, deps.log);
}

/** POST /v1/gifts/claim {token} — receive it: the product is in the signed-in user's library. */
export function claimGift(deps: GiftDeps): Handler {
  return handle(async (req) => {
    const secret = enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    await rateLimit(deps.db, "giftClaim", user.id);
    const t = await readToken(deps, secret, req);
    if (!t) return json({ outcome: "not_found", product: null } satisfies GiftClaimResponse);
    const r = await deps.db.query<{ outcome: string }>("select public.claim_gift($1,$2,$3,$4) as outcome", [t.orderId, t.version, user.id, deps.environment]);
    const outcome = GiftClaimOutcome.parse(r.rows[0]?.outcome);
    let p: GiftProduct | null = null;
    if (outcome === "claimed") {
      const row = (await deps.db.query<ProductRow>(
        `select ${PRODUCT_COLS} from public.orders o join public.products p on p.id = o.product_id join public.casts c on c.id = p.cast_id where o.id = $1`,
        [t.orderId],
      )).rows[0];
      p = row ? product(row, deps) : null;
    }
    return json({ outcome, product: p } satisfies GiftClaimResponse);
  }, deps.log);
}

/** POST /v1/gifts/return {token} — the recipient already has it: it goes back to the buyer. */
export function returnGift(deps: GiftDeps): Handler {
  return handle(async (req) => {
    const secret = enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    await rateLimit(deps.db, "giftClaim", user.id);
    const t = await readToken(deps, secret, req);
    if (!t) return json({ outcome: "not_found" });
    const r = await deps.db.query<{ outcome: string }>("select public.return_gift($1,$2,$3,$4) as outcome", [t.orderId, t.version, user.id, deps.environment]);
    return json({ outcome: r.rows[0]?.outcome ?? "not_found" });
  }, deps.log);
}
