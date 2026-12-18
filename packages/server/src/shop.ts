import {
  BonusLicenseRequest, type BonusLicenseResponse, type BonusItem, DeclareBirthMonthRequest, formatShipTo, type ShopBuyerStatus, type LotteryPrizeView, SHOP_CHECKOUT_EXPIRES_MINUTES, SHOP_RESERVATION_MINUTES,
  ShopCartCheckoutRequest, type ShopCartCheckoutResponse, ShopCheckoutRequest, type ShopItemView, type ShopOrderStatus, type ShopOrderView, type ShopPrizeListResponse,
  ShopReserveRequest, type ShopReserveResponse, ShopShipping, shopReturnSummary, shopTracking, signMediaTicket, signPrizeLicense,
} from "@mimii/domain";
import { z } from "zod";
import type { ApiDeps } from "./api";
import { requireUser } from "./auth";
import { drainBillingInbox, syncRevenueCat, verifyStripeSession } from "./billing/service";
import { AppError } from "./errors";
import { handle, json, readJson, type Handler } from "./http";
import { rateLimit } from "./ratelimit";

/**
 * Goods and box lotteries (ADR-0031). Prices, stock, prizes and addresses never come from the
 * client: the client sends an item id and a quantity, Stripe Checkout collects the address, and an
 * order is paid only by apply_verified_shop_payment() after the provider confirmed the payment.
 *
 *  - Web: goods, physical lotteries and digital lotteries with Stripe Checkout.
 *  - App: goods and physical lotteries also with Stripe Checkout (physical goods may not use in-app
 *    purchase, App Review 3.1.3(e)); digital lotteries only with the store (consumable, 3.1.1).
 *    Lotteries show in the app only with FEATURE_SHOP_LOTTERY_IN_APP (store review, UNVERIFIED).
 */
export type ShopReadDeps = Pick<ApiDeps, "db" | "environment" | "shopGoodsEnabled" | "shopLotteryEnabled" | "shopLotteryInAppEnabled" | "bonusEnabled">;

export interface ShopClient {
  app: boolean;
  /** Store of the app (for the digital lottery consumables); null on the Web. */
  store: "apple" | "google" | null;
}
export const WEB_CLIENT: ShopClient = { app: false, store: null };

const uuid = z.uuid();
const SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;

export function shopEnabled(deps: Pick<ApiDeps, "shopGoodsEnabled" | "shopLotteryEnabled">): boolean {
  return deps.shopGoodsEnabled === true || deps.shopLotteryEnabled === true;
}

/** Whether this kind of item is shown and sold to this client under the current flags. */
export function shopSellable(deps: ShopReadDeps, kind: string, mode: string | null, client: ShopClient): boolean {
  if (kind === "goods") return deps.shopGoodsEnabled === true;
  if (kind !== "lottery" || deps.shopLotteryEnabled !== true) return false;
  if (mode === "digital" && deps.bonusEnabled !== true) return false;
  if (client.app && deps.shopLotteryInAppEnabled !== true) return false;
  return true;
}

function featureOff(): AppError {
  return new AppError("not_found", "the shop is not enabled", undefined, "feature_disabled");
}

/** `?client=app&platform=ios|android` from the app; anything else is the Web. Display only, not a permission. */
export function shopClientFrom(req: Request): ShopClient {
  const q = new URL(req.url).searchParams;
  if (q.get("client") !== "app") return WEB_CLIENT;
  const p = q.get("platform");
  return { app: true, store: p === "ios" ? "apple" : p === "android" ? "google" : null };
}

const iso = (d: Date | string | null): string | null => (d == null ? null : new Date(d).toISOString());

type ItemRow = {
  id: string; slug: string; kind: "goods" | "lottery"; lottery_mode: "physical" | "digital" | null; title: string; description: string;
  notes: string; image_url: string | null; cast_slug: string | null; cast_name: string | null; price_jpy: number; shipping_jpy: number;
  ships_note: string; max_per_order: number; stock_left: number; stock_total: number; status: string; sale_starts_at: Date | null;
  sale_ends_at: Date | null; on_sale: boolean; prizes: LotteryPrizeView[]; skus: { sku: string; draws: number }[];
};

/** Published items (and those that ended in the last 30 days), filtered by the flags and the client. */
export async function loadShopItems(deps: ShopReadDeps, client: ShopClient, idOrSlug?: string): Promise<ShopItemView[]> {
  if (idOrSlug !== undefined && !uuid.safeParse(idOrSlug).success && !SLUG.test(idOrSlug)) return [];
  const r = await deps.db.query<ItemRow>(
    `select i.id, i.slug, i.kind, i.lottery_mode, i.title, i.description, i.notes,
            case when i.image_approved then i.image_url end as image_url,
            c.slug as cast_slug, c.name as cast_name, i.price_jpy, i.shipping_jpy, i.ships_note, i.max_per_order,
            i.stock_left, i.stock_total, i.status, i.sale_starts_at, i.sale_ends_at, public.shop_item_on_sale(i.id) as on_sale,
            coalesce((select json_agg(json_build_object(
                'id', lp.id, 'position', lp.position, 'rankLabel', lp.rank_label, 'title', lp.title, 'description', lp.description,
                'imageUrl', case when lp.image_approved then lp.image_url end, 'quantityTotal', lp.quantity_total,
                'quantityLeft', lp.quantity_left, 'digital', lp.bonus_id is not null, 'digitalKind', b.kind, 'lastOne', lp.last_one) order by lp.position)
               from public.lottery_prizes lp left join public.bonus_items b on b.id = lp.bonus_id where lp.item_id = i.id), '[]') as prizes,
            coalesce((select json_agg(json_build_object('sku', s.external_id, 'draws', s.draws) order by s.draws)
               from public.shop_skus s where s.item_id = i.id and s.active and s.provider = $2 and s.environment in ('any', $1)), '[]') as skus
       from public.shop_items i left join public.casts c on c.id = i.cast_id and c.published
      where (i.status = 'published' or (i.status = 'closed' and i.updated_at > now() - interval '30 days'))
        and ($3::text is null or i.id::text = $3 or i.slug = $3)
      order by i.published_at desc
      limit 100`,
    [deps.environment, client.store ?? "", idOrSlug ?? null],
  );
  const now = Date.now();
  return r.rows
    .filter((x) => shopSellable(deps, x.kind, x.lottery_mode, client))
    .map((x) => {
      const ended = x.status === "closed" || (x.sale_ends_at !== null && new Date(x.sale_ends_at).getTime() <= now);
      const upcoming = !ended && x.sale_starts_at !== null && new Date(x.sale_starts_at).getTime() > now;
      return {
        id: x.id,
        slug: x.slug,
        kind: x.kind,
        lotteryMode: x.lottery_mode,
        title: x.title,
        description: x.description,
        notes: x.notes,
        imageUrl: x.image_url,
        cast: x.cast_slug && x.cast_name ? { slug: x.cast_slug, name: x.cast_name } : null,
        priceJpy: x.price_jpy,
        shippingJpy: x.shipping_jpy,
        shipsNote: x.ships_note,
        maxPerOrder: x.max_per_order,
        stockLeft: x.stock_left,
        stockTotal: x.stock_total,
        status: ended ? "ended" : upcoming ? "upcoming" : x.stock_left <= 0 ? "sold_out" : x.on_sale ? "on_sale" : "ended",
        saleStartsAt: iso(x.sale_starts_at),
        saleEndsAt: iso(x.sale_ends_at),
        prizes: x.prizes,
        // Store products only for the app's digital lotteries; the Web never sees them.
        storeSkus: client.app && x.lottery_mode === "digital" ? x.skus : [],
      } satisfies ShopItemView;
    });
}

/** GET /v1/shop/items */
export function listShopItems(deps: ShopReadDeps & Pick<ApiDeps, "log">): Handler {
  return handle(async (req) => {
    if (!shopEnabled(deps)) throw featureOff();
    return json({ items: await loadShopItems(deps, shopClientFrom(req)) });
  }, deps.log);
}

/** GET /v1/shop/items/:idOrSlug */
export function getShopItem(deps: ShopReadDeps & Pick<ApiDeps, "log">): (req: Request, idOrSlug: string) => Promise<Response> {
  return (req, idOrSlug) =>
    handle(async () => {
      if (!shopEnabled(deps)) throw featureOff();
      const item = (await loadShopItems(deps, shopClientFrom(req), idOrSlug))[0];
      if (!item) throw new AppError("not_found", "item not found");
      return json(item);
    }, deps.log)(req);
}

async function itemForSale(deps: ApiDeps, itemId: string, client: ShopClient) {
  const it = (await deps.db.query<{ kind: string; lottery_mode: string | null; slug: string }>(
    "select kind, lottery_mode, slug from public.shop_items where id = $1", [itemId],
  )).rows[0];
  if (!it || !shopSellable(deps, it.kind, it.lottery_mode, client)) {
    throw new AppError("conflict", "not_for_sale: item", undefined, "not_for_sale");
  }
  return it;
}

type CreatedOrder = {
  order_id: string; reused: boolean; amount_minor: string; unit_price_jpy: number; shipping_jpy: number; quantity: number;
  title: string; kind: string; lottery_mode: string | null; reserved_until: Date | null; state: string;
};

/** POST /v1/shop/checkout — Stripe Checkout for an item (Web; physical items also from the app). */
export function shopCheckout(deps: ApiDeps): Handler {
  return handle(async (req) => {
    if (!shopEnabled(deps)) throw featureOff();
    const user = await requireUser(req, deps.verifyJwt);
    const body = await readJson(req, ShopCheckoutRequest);
    await rateLimit(deps.db, "checkout", user.id);
    const client = shopClientFrom(req);
    const it = await itemForSale(deps, body.itemId, client);
    // In the app, digital prizes are sold only through the store (App Review 3.1.1).
    if (client.app && it.lottery_mode === "digital") throw new AppError("conflict", "not_for_sale: use the store in the app", undefined, "not_for_sale");
    const o = (await deps.db.query<CreatedOrder>(
      "select * from public.create_shop_order($1,$2,$3,$4,$5,'stripe', make_interval(mins => $6))",
      [user.id, body.itemId, body.quantity, body.idempotencyKey, deps.environment, SHOP_RESERVATION_MINUTES],
    )).rows[0];
    if (!o) throw new AppError("internal", "order not created");
    if (o.reused && (!["created", "pending"].includes(o.state) || !o.reserved_until)) {
      throw new AppError("conflict", "checkout_closed: start a new checkout", undefined, "checkout_closed");
    }
    const reservedUntil = new Date(o.reserved_until ?? Date.now());
    let session: { id: string; url: string };
    try {
      session = await deps.stripe.createShopCheckoutSession({
        shopOrderId: o.order_id,
        userId: user.id,
        title: o.title,
        unitAmountJpy: o.unit_price_jpy,
        quantity: o.quantity,
        shippingJpy: o.shipping_jpy,
        collectShipping: o.kind === "goods" || o.lottery_mode === "physical",
        submitNote: shopReturnSummary(o.kind === "lottery" ? "lottery" : "goods", o.kind === "goods" || o.lottery_mode === "physical"),
        cardOnly: o.kind === "lottery",
        successUrl: `${deps.webBaseUrl}/shop/orders/${o.order_id}`,
        cancelUrl: `${deps.webBaseUrl}/shop/${it.slug}`,
        idempotencyKey: body.idempotencyKey,
        // Derived from the order, so a retry sends Stripe the same parameters.
        expiresAt: new Date(reservedUntil.getTime() - (SHOP_RESERVATION_MINUTES - SHOP_CHECKOUT_EXPIRES_MINUTES) * 60_000),
      });
    } catch (e) {
      // Nothing to pay: give the stock back at once. Not on a retry: the session made the first time
      // may still be open and paid (the reservation then lapses on its own).
      if (!o.reused) await deps.db.query("select public.close_unpaid_shop_order($1, 'failed')", [o.order_id]);
      deps.log?.("shop checkout: stripe session failed", { shopOrderId: o.order_id, error: (e as Error).message });
      throw new AppError("unavailable", "checkout is not available right now");
    }
    await deps.db.query(
      `update public.shop_orders set provider_session_id = coalesce(provider_session_id, $2),
              state = case when state = 'created' then 'pending' else state end, updated_at = now() where id = $1`,
      [o.order_id, session.id],
    );
    return json({ url: session.url, orderId: o.order_id });
  }, deps.log);
}

type CreatedCart = {
  cart_id: string; reused: boolean; cart_amount_minor: string; cart_shipping_jpy: number; reserved_until: Date | null;
  order_id: string; item_id: string; title: string; unit_price_jpy: number; quantity: number; shipping_jpy: number; state: string;
};

/**
 * POST /v1/shop/cart/checkout — several goods in one Stripe Checkout with one shipping fee (B41).
 * Goods only (lotteries are bought one at a time). The client sends item ids and quantities; the
 * prices, the shipping fee (the highest among the items) and the stock are the database's.
 */
export function shopCartCheckout(deps: ApiDeps): Handler {
  return handle(async (req) => {
    if (deps.shopGoodsEnabled !== true) throw featureOff();
    const user = await requireUser(req, deps.verifyJwt);
    const body = await readJson(req, ShopCartCheckoutRequest);
    await rateLimit(deps.db, "checkout", user.id);
    const rows = (await deps.db.query<CreatedCart>(
      "select * from public.create_shop_cart($1, $2::jsonb, $3, $4, make_interval(mins => $5))",
      [user.id, JSON.stringify(body.lines), body.idempotencyKey, deps.environment, SHOP_RESERVATION_MINUTES],
    )).rows;
    const first = rows[0];
    if (!first) throw new AppError("internal", "cart not created");
    if (first.reused && (rows.some((r) => !["created", "pending"].includes(r.state)) || !first.reserved_until)) {
      throw new AppError("conflict", "checkout_closed: start a new checkout", undefined, "checkout_closed");
    }
    const reservedUntil = new Date(first.reserved_until ?? Date.now());
    let session: { id: string; url: string };
    try {
      session = await deps.stripe.createShopCartCheckoutSession({
        shopCartId: first.cart_id,
        userId: user.id,
        lines: rows.map((r) => ({ title: r.title, unitAmountJpy: r.unit_price_jpy, quantity: r.quantity })),
        shippingJpy: first.cart_shipping_jpy,
        submitNote: shopReturnSummary("goods", true),
        successUrl: `${deps.webBaseUrl}/shop/orders/${first.order_id}`,
        cancelUrl: `${deps.webBaseUrl}/shop/cart`,
        idempotencyKey: body.idempotencyKey,
        expiresAt: new Date(reservedUntil.getTime() - (SHOP_RESERVATION_MINUTES - SHOP_CHECKOUT_EXPIRES_MINUTES) * 60_000),
      });
    } catch (e) {
      if (!first.reused) await deps.db.query("select public.close_unpaid_shop_cart($1, 'failed')", [first.cart_id]);
      deps.log?.("shop cart checkout: stripe session failed", { shopCartId: first.cart_id, error: (e as Error).message });
      throw new AppError("unavailable", "checkout is not available right now");
    }
    // One statement: the cart has its session before its lines leave 'created' (housekeeping relies on it).
    await deps.db.query(
      `with c as (update public.shop_carts set provider_session_id = coalesce(provider_session_id, $2), updated_at = now() where id = $1 returning id)
       update public.shop_orders set state = case when state = 'created' then 'pending' else state end, updated_at = now()
        where cart_id = (select id from c)`,
      [first.cart_id, session.id],
    );
    return json({ url: session.url, cartId: first.cart_id, orderIds: rows.map((r) => r.order_id) } satisfies ShopCartCheckoutResponse);
  }, deps.log);
}

/**
 * POST /v1/shop/reserve — the app holds draws of a digital lottery before buying its consumable.
 * The verified store purchase (webhook or billing sync) pays the oldest open reservation.
 */
export function shopReserve(deps: ApiDeps): Handler {
  return handle(async (req) => {
    if (!shopEnabled(deps)) throw featureOff();
    const user = await requireUser(req, deps.verifyJwt);
    const body = await readJson(req, ShopReserveRequest);
    await rateLimit(deps.db, "checkout", user.id);
    const client: ShopClient = { app: true, store: body.platform === "ios" ? "apple" : "google" };
    const it = await itemForSale(deps, body.itemId, client);
    if (it.lottery_mode !== "digital") throw new AppError("conflict", "not_for_sale: store purchases are for digital lotteries", undefined, "not_for_sale");
    const o = (await deps.db.query<CreatedOrder>(
      "select * from public.create_shop_order($1,$2,null,$3,$4,$5, make_interval(mins => $6), $7)",
      [user.id, body.itemId, body.idempotencyKey, deps.environment, client.store, SHOP_RESERVATION_MINUTES, body.sku],
    )).rows[0];
    if (!o) throw new AppError("internal", "order not created");
    if (o.reused && (o.state !== "pending" || !o.reserved_until)) {
      throw new AppError("conflict", "checkout_closed: start a new purchase", undefined, "checkout_closed");
    }
    return json({
      orderId: o.order_id, sku: body.sku, draws: o.quantity, reservedUntil: new Date(o.reserved_until ?? Date.now()).toISOString(),
    } satisfies ShopReserveResponse, 201);
  }, deps.log);
}

// ------------------------------------------------------------------------------------- orders
type OrderRow = {
  id: string; state: string; quantity: number; amount_minor: string; shipping_jpy: number; provider: "stripe" | "apple" | "google";
  fulfilment: ShopOrderView["fulfilment"]; shipped_at: Date | null; carrier: string | null; tracking_number: string | null; shipping: unknown; created_at: Date; paid_at: Date | null;
  needs_review: boolean; stock_state: string; provider_session_id: string | null; item_id: string; slug: string; title: string;
  kind: "goods" | "lottery"; lottery_mode: "physical" | "digital" | null; image_url: string | null; ships_note: string;
  draws: ShopOrderView["draws"]; cart: ShopOrderView["cart"];
};
const ORDER_SELECT = `select o.id, o.state, o.quantity, o.amount_minor, o.shipping_jpy, o.provider, o.fulfilment, o.shipped_at, o.carrier, o.tracking_number, o.shipping,
       o.created_at, o.paid_at, o.needs_review, o.stock_state, coalesce(o.provider_session_id, sc.provider_session_id) as provider_session_id,
       i.id as item_id, i.slug, i.title, i.kind, i.lottery_mode, case when i.image_approved then i.image_url end as image_url, i.ships_note,
       coalesce((select json_agg(json_build_object('seq', d.seq, 'prizeId', lp.id, 'rankLabel', lp.rank_label, 'title', lp.title,
                   'imageUrl', case when lp.image_approved then lp.image_url end, 'digital', lp.bonus_id is not null,
                   'lastOne', lp.last_one, 'revoked', d.revoked_at is not null) order by d.seq)
                  from public.lottery_draws d join public.lottery_prizes lp on lp.id = d.prize_id where d.order_id = o.id), '[]') as draws,
       case when sc.id is null then null else json_build_object('cartId', sc.id, 'amount', sc.amount_minor, 'shippingJpy', sc.shipping_jpy,
         'orders', (select json_agg(json_build_object('orderId', co.id, 'itemId', co.item_id, 'title', ci.title, 'quantity', co.quantity) order by co.created_at, co.id)
                      from public.shop_orders co join public.shop_items ci on ci.id = co.item_id where co.cart_id = sc.id)) end as cart
  from public.shop_orders o join public.shop_items i on i.id = o.item_id
  left join public.shop_carts sc on sc.id = o.cart_id
 where o.user_id = $1 and o.environment = $2`;

function orderStatus(o: Pick<OrderRow, "state" | "needs_review" | "stock_state">): ShopOrderStatus {
  if (o.state === "refunded" || o.state === "revoked") return "refunded";
  if (o.state === "failed" || o.state === "canceled") return "closed";
  if (o.stock_state === "oversold" || (o.needs_review && (o.state === "created" || o.state === "pending"))) return "needs_support";
  return o.state === "paid" || o.state === "partially_refunded" ? "paid" : "pending";
}

function orderView(o: OrderRow): ShopOrderView {
  const ship = ShopShipping.safeParse(o.shipping);
  return {
    orderId: o.id,
    status: orderStatus(o),
    item: { id: o.item_id, slug: o.slug, title: o.title, kind: o.kind, lotteryMode: o.lottery_mode, imageUrl: o.image_url },
    quantity: o.quantity,
    amount: Number(o.amount_minor),
    shippingJpy: o.shipping_jpy,
    provider: o.provider,
    fulfilment: o.fulfilment,
    shipsNote: o.ships_note,
    shippedAt: iso(o.shipped_at),
    tracking: o.fulfilment === "shipped" ? shopTracking(o.carrier, o.tracking_number) : null,
    shipTo: ship.success ? formatShipTo(ship.data) : null,
    draws: o.draws,
    cart: o.cart ? { ...o.cart, amount: Number(o.cart.amount) } : null,
    createdAt: new Date(o.created_at).toISOString(),
    paidAt: iso(o.paid_at),
  };
}

/** GET /v1/shop/orders — the user's shop orders (unpaid checkouts older than a day are left out). */
export function listShopOrders(deps: ApiDeps): Handler {
  return handle(async (req) => {
    if (!shopEnabled(deps)) throw featureOff();
    const user = await requireUser(req, deps.verifyJwt);
    const r = await deps.db.query<OrderRow>(
      `${ORDER_SELECT} and (o.state not in ('created','failed','canceled') or o.created_at > now() - interval '1 day')
       order by o.created_at desc limit 100`,
      [user.id, deps.environment],
    );
    return json({ orders: r.rows.map(orderView) });
  }, deps.log);
}

/**
 * GET /v1/shop/orders/:id — the confirmation page / screen polls this. While the order is open it
 * processes webhooks that already arrived, then asks the provider (Stripe session re-read, or the
 * RevenueCat REST API for store purchases). Nothing here trusts the redirect or the app.
 */
export function getShopOrder(deps: ApiDeps): (req: Request, orderId: string) => Promise<Response> {
  return (req, orderId) =>
    handle(async () => {
      if (!shopEnabled(deps)) throw featureOff();
      const user = await requireUser(req, deps.verifyJwt);
      if (!uuid.safeParse(orderId).success) throw new AppError("not_found", "order not found");
      await rateLimit(deps.db, "orderPoll", user.id);
      const read = async () => (await deps.db.query<OrderRow>(`${ORDER_SELECT} and o.id = $3`, [user.id, deps.environment, orderId])).rows[0];
      let o = await read();
      if (!o) throw new AppError("not_found", "order not found");
      if (orderStatus(o) === "pending") {
        try {
          await drainBillingInbox(deps, 10);
          o = (await read()) ?? o;
          if (orderStatus(o) === "pending" && o.provider === "stripe" && o.provider_session_id) {
            await verifyStripeSession(deps, deps.environment, o.provider_session_id);
          } else if (orderStatus(o) === "pending" && o.provider !== "stripe") {
            await rateLimit(deps.db, "billingSync", user.id);
            await syncRevenueCat(deps, user.id, deps.environment);
          }
          o = (await read()) ?? o;
        } catch (e) {
          if (e instanceof AppError && e.code === "rate_limited") throw e;
          deps.log?.("shop order poll: verification failed", { shopOrderId: orderId, error: (e as Error).message });
        }
      }
      return json(orderView(o));
    }, deps.log)(req);
}

// ------------------------------------------------------------------------------------- digital prizes
/** Voice / video tickets last long enough to play through; the list is fetched again when one expires. */
const PRIZE_PLAY_TTL_SECONDS = 900;

/**
 * GET /v1/shop/prizes — digital prizes the user won and still holds (refunds close them). Files stay
 * private; tickets only. Wallpapers are the winner's own copy with the order's purchase code (B39);
 * until it is made the wallpaper has no media and the list says "preparing".
 */
export function listShopPrizes(deps: ApiDeps): Handler {
  return handle(async (req) => {
    if (!deps.shopLotteryEnabled || !deps.bonusEnabled) throw featureOff();
    const user = await requireUser(req, deps.verifyJwt);
    await rateLimit(deps.db, "bonusOpen", user.id);
    const rows = (await deps.db.query<{
      id: string; kind: BonusItem["kind"]; title: string; description: string; blocked: boolean; width: number | null; height: number | null;
      duration_ms: number | null; media_key: string; thumb_key: string | null; media_bytes: string; rank_label: string;
      item_id: string; slug: string; item_title: string; n: number;
    }>(
      `select b.id, b.kind, b.title, b.description, b.blocked, b.width, b.height, b.duration_ms, b.media_key, b.thumb_key, b.media_bytes,
              lp.rank_label, i.id as item_id, i.slug, i.title as item_title, count(*)::int as n
         from public.lottery_draws d
         join public.lottery_prizes lp on lp.id = d.prize_id
         join public.bonus_items b on b.id = lp.bonus_id
         join public.shop_orders o on o.id = d.order_id
         join public.shop_items i on i.id = lp.item_id
        where d.user_id = $1 and d.revoked_at is null and o.environment = $2 and o.state in ('paid','partially_refunded')
          and b.state = 'ready' and b.approved
        group by b.id, lp.rank_label, lp.position, i.id
        order by i.published_at desc, lp.position`,
      [user.id, deps.environment],
    )).rows;
    // Wallpapers: the copy of an order that won it (any of them), made by the media worker.
    const copies = new Map<string, string>();
    let status: ShopPrizeListResponse["status"] = "ready";
    const walls = rows.filter((b) => b.kind === "wallpaper" && !b.blocked);
    if (walls.length > 0) {
      const orders = (await deps.db.query<{ id: string }>(
        `select distinct o.id, o.paid_at from public.shop_orders o join public.lottery_draws d on d.order_id = o.id
           join public.lottery_prizes lp on lp.id = d.prize_id join public.bonus_items b on b.id = lp.bonus_id
          where d.user_id = $1 and d.revoked_at is null and o.environment = $2 and o.state in ('paid','partially_refunded')
            and b.kind = 'wallpaper'
          order by o.paid_at`,
        [user.id, deps.environment],
      )).rows;
      const states: (string | null)[] = [];
      for (const o of orders) states.push((await deps.db.query<{ s: string | null }>("select public.queue_shop_mark($1) as s", [o.id])).rows[0]?.s ?? null);
      const c = await deps.db.query<{ order_id: string; bonus_id: string; view_key: string }>(
        `select c.order_id, c.bonus_id, c.view_key from public.shop_mark_copies c join public.shop_marks m on m.order_id = c.order_id
          where c.order_id = any($1::uuid[]) and m.state = 'ready'`,
        [orders.map((o) => o.id)],
      );
      for (const r of c.rows) if (!copies.has(r.bonus_id)) copies.set(r.bonus_id, r.view_key);
      if (walls.some((w) => !copies.has(w.id))) {
        // A copy is missing from a ready order (e.g. the wallpaper was unblocked): make it again.
        for (const [i, o] of orders.entries()) {
          if (states[i] === "ready") states[i] = (await deps.db.query<{ s: string | null }>("select public.queue_shop_mark($1, true) as s", [o.id])).rows[0]?.s ?? null;
        }
        status = states.includes("failed") && !states.some((s) => s === "queued") ? "failed" : "preparing";
        if (status === "failed") deps.log?.("prize wallpaper copies failed", { userId: user.id });
      }
    }
    let expiresAt = new Date(Date.now() + PRIZE_PLAY_TTL_SECONDS * 1000);
    const source = async (bonusId: string, itemId: string, key: string, ttlSeconds: number) => {
      const t = await signMediaTicket({ sub: user.id, trk: bonusId, ast: itemId, ver: 1, key, pur: "bonus" }, deps.mediaTicketSecret, { ttlSeconds });
      if (t.expiresAt < expiresAt) expiresAt = t.expiresAt;
      return { url: `${deps.mediaBaseUrl}/m/${t.ticket}`, stream: { url: `${deps.mediaBaseUrl}/m`, headers: { authorization: `Bearer ${t.ticket}` } } };
    };
    const prizes: ShopPrizeListResponse["prizes"] = [];
    for (const b of rows) {
      const available = !b.blocked;
      const ttl = b.kind === "wallpaper" ? deps.mediaTicketTtlSeconds : Math.max(deps.mediaTicketTtlSeconds, PRIZE_PLAY_TTL_SECONDS);
      const mediaKey = b.kind === "wallpaper" ? copies.get(b.id) : b.media_key;
      prizes.push({
        item: { id: b.item_id, slug: b.slug, title: b.item_title },
        rankLabel: b.rank_label,
        count: b.n,
        bonus: {
          id: b.id,
          kind: b.kind,
          title: available ? b.title : "配信を終了した景品",
          description: available ? b.description : "",
          available,
          width: available ? b.width : null,
          height: available ? b.height : null,
          durationMs: available ? b.duration_ms : null,
          media: available && mediaKey ? await source(b.id, b.item_id, mediaKey, ttl) : null,
          thumb: available && b.thumb_key ? await source(b.id, b.item_id, b.thumb_key, deps.mediaTicketTtlSeconds) : null,
          saveable: available && b.kind === "wallpaper",
          // The wallpaper copy differs from media_bytes, so none is given.
          bytes: available && b.kind !== "wallpaper" ? Number(b.media_bytes) : null,
        },
      });
    }
    return json({ prizes, status, expiresAt: expiresAt.toISOString() } satisfies ShopPrizeListResponse);
  }, deps.log);
}

/**
 * POST /v1/shop/items/:id/prizes/license — offline voice / video prizes in the app (ADR-0031 §6, B43).
 * Same rules as offline purchase bonuses (ADR-0027): a signed 7-day license for this device, for the
 * prizes of this lottery the user won and still holds; 5 devices per account across all licenses.
 * 403 when the user holds no prize of the lottery (never won, refunded); 409 not_ready when none of
 * them is voice / video; the app then deletes the files it kept.
 */
export function shopPrizeLicense(deps: ApiDeps): (req: Request, itemId: string) => Promise<Response> {
  return (req, itemId) =>
    handle(async () => {
      if (!deps.shopLotteryEnabled || !deps.bonusEnabled) throw featureOff();
      const user = await requireUser(req, deps.verifyJwt);
      if (!uuid.safeParse(itemId).success) throw new AppError("not_found", "no such lottery");
      const body = await readJson(req, BonusLicenseRequest);
      await rateLimit(deps.db, "bonusOpen", user.id);
      const r = await deps.db.query<{ license_id: string; expires_at: Date; issued_at: Date }>(
        "select * from public.issue_prize_license($1,$2,$3,$4, make_interval(days => $5))",
        [user.id, itemId, body.deviceId, deps.environment, deps.licenseTtlDays],
      );
      const row = r.rows[0];
      if (!row) throw new AppError("internal", "license not issued");
      const license = signPrizeLicense(
        {
          v: 1, lid: row.license_id, sub: user.id, lot: itemId, dev: body.deviceId, env: deps.environment,
          iat: Math.floor(row.issued_at.getTime() / 1000), exp: Math.floor(row.expires_at.getTime() / 1000),
        },
        deps.licenseSigningKey,
      );
      return json({ license, expiresAt: row.expires_at.toISOString(), serverTime: new Date().toISOString() } satisfies BonusLicenseResponse);
    }, deps.log)(req);
}

/**
 * GET /v1/shop/buyer — the buyer's birth month and this month's lottery cap (B37).
 * PUT /v1/shop/buyer — declares the birth month once (`{birthMonth: "YYYY-MM"}`); a different month
 * later is 409 age_locked (support can clear it). Self-declared: it is not verified.
 */
export function shopBuyer(deps: ApiDeps): Handler {
  return handle(async (req) => {
    if (!deps.shopLotteryEnabled) throw featureOff();
    const user = await requireUser(req, deps.verifyJwt);
    if (req.method === "PUT") {
      const body = await readJson(req, DeclareBirthMonthRequest);
      await rateLimit(deps.db, "checkout", user.id);
      await deps.db.query("select public.declare_birth_month($1, $2::date)", [user.id, `${body.birthMonth}-01`]);
    }
    const r = (await deps.db.query<{ birth_month: string | null; age: number | null; limit_jpy: number | null; spent_jpy: string }>(
      "select to_char(birth_month, 'YYYY-MM') as birth_month, age, limit_jpy, spent_jpy from public.shop_minor_status($1,$2)",
      [user.id, deps.environment],
    )).rows[0];
    const spent = Number(r?.spent_jpy ?? 0);
    const limit = r?.limit_jpy ?? null;
    return json({
      birthMonth: r?.birth_month ?? null,
      minor: limit !== null,
      monthlyLimitJpy: limit,
      spentThisMonthJpy: spent,
      remainingJpy: limit === null ? null : Math.max(0, limit - spent),
    } satisfies ShopBuyerStatus);
  }, deps.log);
}
