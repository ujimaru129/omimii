import { z } from "zod";
import { BonusItem } from "./bonuses";

/**
 * Goods and box lotteries (ADR-0031). Behind FEATURE_SHOP_GOODS / FEATURE_SHOP_LOTTERY.
 * Prices, stock and prizes always come from the server; the client sends ids and a quantity only.
 */

export const ShopItemKind = z.enum(["goods", "lottery"]);
export type ShopItemKind = z.infer<typeof ShopItemKind>;
export const LotteryMode = z.enum(["physical", "digital"]);
export type LotteryMode = z.infer<typeof LotteryMode>;

/** How long a checkout holds its stock. The Stripe session expires earlier (30 min, Stripe's minimum). */
export const SHOP_RESERVATION_MINUTES = 45;
/** Stripe needs at least 30 minutes; one more minute absorbs clock skew. */
export const SHOP_CHECKOUT_EXPIRES_MINUTES = 31;
/** Open checkouts (held stock) per account at once. */
export const SHOP_MAX_OPEN_ORDERS = 3;

export const LotteryPrizeView = z.object({
  id: z.uuid(),
  position: z.int().positive(),
  rankLabel: z.string(),
  title: z.string(),
  description: z.string(),
  imageUrl: z.url().nullable(),
  quantityTotal: z.int().positive(),
  quantityLeft: z.int().nonnegative(),
  /** Digital prize (voice / wallpaper / video); physical prizes are shipped. */
  digital: z.boolean(),
  digitalKind: z.enum(["wallpaper", "audio", "video"]).nullable(),
  /** Last-one prize (B38): not in the box; whoever draws the box's last prize also gets it. */
  lastOne: z.boolean(),
});
export type LotteryPrizeView = z.infer<typeof LotteryPrizeView>;

export const ShopItemView = z.object({
  id: z.uuid(),
  slug: z.string(),
  kind: ShopItemKind,
  lotteryMode: LotteryMode.nullable(),
  title: z.string(),
  description: z.string(),
  notes: z.string(),
  imageUrl: z.url().nullable(),
  cast: z.object({ slug: z.string(), name: z.string() }).nullable(),
  /** Tax included, per piece / per draw. */
  priceJpy: z.int().nonnegative(),
  /** Flat per order; 0 for digital lotteries. */
  shippingJpy: z.int().nonnegative(),
  shipsNote: z.string(),
  maxPerOrder: z.int().positive(),
  /** Goods: pieces left. Lottery: draws left in the box (both exclude stock held by open checkouts). */
  stockLeft: z.int().nonnegative(),
  stockTotal: z.int().nonnegative(),
  status: z.enum(["on_sale", "upcoming", "sold_out", "ended"]),
  saleStartsAt: z.iso.datetime({ offset: true }).nullable(),
  saleEndsAt: z.iso.datetime({ offset: true }).nullable(),
  prizes: z.array(LotteryPrizeView),
  /** App: the store products for a digital lottery (one purchase = `draws` draws). */
  storeSkus: z.array(z.object({ sku: z.string(), draws: z.int().positive() })),
});
export type ShopItemView = z.infer<typeof ShopItemView>;

export const ShopListResponse = z.object({ items: z.array(ShopItemView) });
export type ShopListResponse = z.infer<typeof ShopListResponse>;

/** POST /v1/shop/checkout — Web (Stripe). Goods, physical lotteries and digital lotteries on the Web. */
export const ShopCheckoutRequest = z.object({
  itemId: z.uuid(),
  quantity: z.int().min(1).max(50),
  idempotencyKey: z.string().min(8).max(128),
}).strict(); // never a price, a prize or an address: the address is collected by Stripe Checkout

/** Cart (B41, ADR-0031 §11): goods only, one payment, one shipping fee. */
export const SHOP_CART_MAX_LINES = 10;
// Lower case, so the same item in another letter case is still "the same item" (the server checks too).
export const ShopCartLine = z.object({ itemId: z.uuid().transform((s) => s.toLowerCase()), quantity: z.int().min(1).max(50) }).strict();
export type ShopCartLine = z.infer<typeof ShopCartLine>;
export const ShopCartCheckoutRequest = z.object({
  lines: z.array(ShopCartLine).min(1).max(SHOP_CART_MAX_LINES)
    .refine((l) => new Set(l.map((x) => x.itemId)).size === l.length, { message: "each item once" }),
  idempotencyKey: z.string().min(8).max(128),
}).strict(); // item ids and quantities only: prices, shipping and stock are the server's
export type ShopCartCheckoutRequest = z.infer<typeof ShopCartCheckoutRequest>;
export const ShopCartCheckoutResponse = z.object({ url: z.url(), cartId: z.uuid(), orderIds: z.array(z.uuid()) });
export type ShopCartCheckoutResponse = z.infer<typeof ShopCartCheckoutResponse>;

/** Shipping of a cart: once, the highest fee among its items (the server computes the same). */
export function shopCartShipping(items: { shippingJpy: number }[]): number {
  return items.reduce((m, i) => Math.max(m, i.shippingJpy), 0);
}
/**
 * The cart itself lives on the device (localStorage / AsyncStorage): item ids and quantities only.
 * Anything unreadable is an empty cart.
 */
export function parseShopCart(raw: string | null): ShopCartLine[] {
  if (!raw) return [];
  try {
    const r = z.array(ShopCartLine).max(SHOP_CART_MAX_LINES).safeParse(JSON.parse(raw));
    if (!r.success) return [];
    const seen = new Set<string>();
    return r.data.filter((l) => !seen.has(l.itemId) && seen.add(l.itemId));
  } catch {
    return [];
  }
}

/** Adds (or tops up) an item; `max` is the item's limit per order. "full": the cart has no room. */
export function shopCartAdd(lines: ShopCartLine[], itemId: string, quantity: number, max: number): { lines: ShopCartLine[]; result: "added" | "capped" | "full" } {
  const cap = Math.max(1, Math.min(max, 50));
  const at = lines.findIndex((l) => l.itemId === itemId);
  if (at < 0) {
    if (lines.length >= SHOP_CART_MAX_LINES) return { lines, result: "full" };
    const q = Math.min(cap, Math.max(1, quantity));
    return { lines: [...lines, { itemId, quantity: q }], result: q < quantity ? "capped" : "added" };
  }
  const want = (lines[at]?.quantity ?? 0) + Math.max(1, quantity);
  const q = Math.min(cap, want);
  return { lines: lines.map((l, i) => (i === at ? { itemId, quantity: q } : l)), result: q < want ? "capped" : "added" };
}

/** Total of a cart as the buyer will pay it. */
export function shopCartTotal(lines: { priceJpy: number; quantity: number; shippingJpy: number }[]): number {
  return lines.reduce((t, l) => t + l.priceJpy * l.quantity, 0) + shopCartShipping(lines);
}

/** POST /v1/shop/reserve — App, before buying a digital lottery's consumable in the store. */
export const ShopReserveRequest = z.object({
  itemId: z.uuid(),
  platform: z.enum(["ios", "android"]),
  sku: z.string().min(3).max(150),
  idempotencyKey: z.string().min(8).max(128),
}).strict();
export const ShopReserveResponse = z.object({
  orderId: z.uuid(),
  sku: z.string(),
  draws: z.int().positive(),
  reservedUntil: z.iso.datetime({ offset: true }),
});
export type ShopReserveResponse = z.infer<typeof ShopReserveResponse>;

export const ShopDrawView = z.object({
  seq: z.int().positive(),
  prizeId: z.uuid(),
  rankLabel: z.string(),
  title: z.string(),
  imageUrl: z.url().nullable(),
  digital: z.boolean(),
  /** The last-one prize (B38), given on top of the order's draws. */
  lastOne: z.boolean(),
  /** Refunded / charged back: a digital prize no longer opens. */
  revoked: z.boolean(),
});
export type ShopDrawView = z.infer<typeof ShopDrawView>;

export const ShopOrderStatus = z.enum(["pending", "paid", "closed", "refunded", "needs_support"]);
export type ShopOrderStatus = z.infer<typeof ShopOrderStatus>;
export const ShopFulfilment = z.enum(["none", "to_ship", "hold", "shipped", "canceled"]);

/**
 * Carriers a shipment can be recorded with (B40). The buyer sees the carrier, the tracking number and
 * a link to the carrier's own tracking page (fixed here, never a URL typed by staff). The number is
 * not put into the link: the carriers' query parameters are not documented for linking.
 * UNVERIFIED (verification.md C44): that these pages are the current official tracking pages.
 */
export const ShopCarrier = z.enum(["yamato", "sagawa", "japanpost", "other"]);
export type ShopCarrier = z.infer<typeof ShopCarrier>;
export const SHOP_CARRIERS: Record<ShopCarrier, { label: string; trackingPage: string | null }> = {
  yamato: { label: "ヤマト運輸", trackingPage: "https://toi.kuronekoyamato.co.jp/cgi-bin/tneko" },
  sagawa: { label: "佐川急便", trackingPage: "https://k2k.sagawa-exp.co.jp/p/sagawa/web/okurijoinput.jsp" },
  japanpost: { label: "日本郵便", trackingPage: "https://trackings.post.japanpost.jp/services/srv/search/" },
  other: { label: "その他", trackingPage: null },
};
/** Digits, letters and hyphens; spaces are removed before checking. */
export const SHOP_TRACKING_NUMBER = /^[0-9A-Za-z-]{4,40}$/;
export const normalizeTrackingNumber = (s: string) => s.replace(/[\s\u3000]/g, "");
export const ShopTracking = z.object({
  carrier: ShopCarrier,
  carrierLabel: z.string(),
  number: z.string().nullable(),
  trackingPage: z.url().nullable(),
});
export type ShopTracking = z.infer<typeof ShopTracking>;
export function shopTracking(carrier: string | null, number: string | null): ShopTracking | null {
  const c = ShopCarrier.safeParse(carrier);
  if (!c.success) return null;
  const meta = SHOP_CARRIERS[c.data];
  return { carrier: c.data, carrierLabel: meta.label, number, trackingPage: meta.trackingPage };
}

export const ShopOrderView = z.object({
  orderId: z.uuid(),
  status: ShopOrderStatus,
  item: z.object({ id: z.uuid(), slug: z.string(), title: z.string(), kind: ShopItemKind, lotteryMode: LotteryMode.nullable(), imageUrl: z.url().nullable() }),
  quantity: z.int().positive(),
  amount: z.int().nonnegative(),
  shippingJpy: z.int().nonnegative(),
  provider: z.enum(["stripe", "apple", "google"]),
  fulfilment: ShopFulfilment,
  shipsNote: z.string(),
  shippedAt: z.iso.datetime({ offset: true }).nullable(),
  /** Carrier and tracking number once shipped (B40); null when none was recorded. */
  tracking: ShopTracking.nullable(),
  /** The buyer's own address as Stripe collected it (shown on their order only). */
  shipTo: z.object({ name: z.string(), postalCode: z.string(), address: z.string() }).nullable(),
  draws: z.array(ShopDrawView),
  createdAt: z.iso.datetime({ offset: true }),
  paidAt: z.iso.datetime({ offset: true }).nullable(),
  /** Bought in a cart (B41): the orders paid together, the total paid and the one shipping fee. */
  cart: z.object({
    cartId: z.uuid(),
    amount: z.int().nonnegative(),
    shippingJpy: z.int().nonnegative(),
    orders: z.array(z.object({ orderId: z.uuid(), itemId: z.uuid(), title: z.string(), quantity: z.int().positive() })),
  }).nullable(),
});
export type ShopOrderView = z.infer<typeof ShopOrderView>;
export const ShopOrderListResponse = z.object({ orders: z.array(ShopOrderView) });
export type ShopOrderListResponse = z.infer<typeof ShopOrderListResponse>;

/** GET /v1/shop/prizes — digital prizes the user won and still holds. */
export const ShopPrizeListResponse = z.object({
  prizes: z.array(z.object({
    item: z.object({ id: z.uuid(), slug: z.string(), title: z.string() }),
    rankLabel: z.string(),
    count: z.int().positive(),
    bonus: BonusItem,
  })),
  /** Wallpapers are the winner's own purchase-code copies (B39): "preparing" until they are made. */
  status: z.enum(["ready", "preparing", "failed"]),
  expiresAt: z.iso.datetime({ offset: true }),
});
export type ShopPrizeListResponse = z.infer<typeof ShopPrizeListResponse>;

/** Shipping address as stored (from the verified Stripe Checkout Session only). */
export const ShopShipping = z.object({
  name: z.string().max(200),
  postalCode: z.string().max(20),
  state: z.string().max(100),
  city: z.string().max(200),
  line1: z.string().max(300),
  line2: z.string().max(300),
  phone: z.string().max(40),
});
export type ShopShipping = z.infer<typeof ShopShipping>;

export function formatShipTo(s: ShopShipping): { name: string; postalCode: string; address: string } {
  return { name: s.name, postalCode: s.postalCode, address: [s.state, s.city, s.line1, s.line2].filter(Boolean).join(" ") };
}

/** Prizes left in the box: the last-one prize (B38) is not in the box. */
export function lotteryBoxLeft(prizes: Pick<LotteryPrizeView, "quantityLeft" | "lastOne">[]): number {
  return prizes.reduce((s, p) => s + (p.lastOne ? 0 : p.quantityLeft), 0);
}

/**
 * Odds shown on a lottery page: what is left of each prize over what is left in the box. The
 * last-one prize is never drawn from the box, so its odds are 0 (pages show it apart).
 */
export function lotteryOdds(prizes: Pick<LotteryPrizeView, "id" | "quantityLeft" | "lastOne">[]): Map<string, number> {
  const total = lotteryBoxLeft(prizes);
  return new Map(prizes.map((p) => [p.id, total === 0 || p.lastOne ? 0 : p.quantityLeft / total]));
}

/** "12.5%" style, at most one decimal; never rounds a non-zero chance to 0%. */
export function formatOdds(p: number): string {
  if (p <= 0) return "0%";
  const pct = p * 100;
  if (pct < 0.1) return "0.1%未満";
  if (p < 1 && pct > 99.9) return "99.9%超"; // never "100%" for something that is not certain (景品表示法)
  const r = Math.round(pct * 10) / 10;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)}%`;
}

// ------------------------------------------------------------------------------------- CMS
/** Paths under /shop that are pages, not items: an item with one of these slugs could not be opened. */
export const SHOP_RESERVED_SLUGS = ["cart", "orders", "prizes"] as const;
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/)
  .refine((v) => !(SHOP_RESERVED_SLUGS as readonly string[]).includes(v), { message: "this slug is a shop page" });
const when = z.iso.datetime({ offset: true }).nullable();

export const AdminShopItemSave = z.object({
  slug,
  kind: ShopItemKind,
  lotteryMode: LotteryMode.nullable(),
  title: z.string().trim().min(1).max(80),
  description: z.string().max(2000),
  notes: z.string().max(2000),
  castId: z.uuid().nullable(),
  productId: z.uuid().nullable(),
  priceJpy: z.int().min(100).max(100_000),
  shippingJpy: z.int().min(0).max(10_000),
  maxPerOrder: z.int().min(1).max(50),
  shipsNote: z.string().max(200),
  saleStartsAt: when,
  saleEndsAt: when,
}).strict()
  .refine((b) => (b.kind === "lottery") === (b.lotteryMode !== null), { message: "lotteryMode goes with lotteries only" })
  .refine((b) => b.lotteryMode !== "digital" || (b.productId !== null && b.shippingJpy === 0), { message: "a digital lottery needs a product and no shipping" });

export const AdminLotteryPrizeSave = z.object({
  position: z.int().min(1).max(30),
  rankLabel: z.string().trim().min(1).max(12),
  title: z.string().trim().min(1).max(80),
  description: z.string().max(500),
  quantity: z.int().min(1).max(100_000),
  bonusId: z.uuid().nullable(),
  /** Last-one prize (B38): exactly one, at most one per lottery. */
  lastOne: z.boolean().default(false),
}).strict().refine((b) => !b.lastOne || b.quantity === 1, { message: "the last-one prize is a single prize", path: ["quantity"] });

export const AdminShopStock = z.object({ delta: z.int().min(-100_000).max(100_000).refine((n) => n !== 0), reason: z.string().trim().min(2).max(200) }).strict();
export const AdminShopSku = z.object({
  provider: z.enum(["apple", "google"]),
  externalId: z.string().min(3).max(150),
  environment: z.enum(["any", "sandbox", "production"]),
  draws: z.int().min(1).max(10),
  active: z.boolean(),
}).strict();
const TrackingNumber = z.string().transform(normalizeTrackingNumber).pipe(z.string().regex(SHOP_TRACKING_NUMBER));
export const AdminShipment = z.object({
  note: z.string().max(200).optional(),
  carrier: ShopCarrier.optional(),
  trackingNumber: TrackingNumber.optional(),
}).strict().refine((b) => !b.trackingNumber || b.carrier, { message: "a tracking number needs its carrier", path: ["carrier"] });
export const AdminShipmentTracking = z.object({
  carrier: ShopCarrier.nullable(),
  trackingNumber: TrackingNumber.nullable(),
}).strict().refine((b) => !b.trackingNumber || b.carrier, { message: "a tracking number needs its carrier", path: ["carrier"] });
export const AdminShipmentHold = z.object({ hold: z.boolean(), note: z.string().max(200).optional() }).strict();
export const AdminBonusLotteryOnly = z.object({ lotteryOnly: z.boolean() }).strict();

// ----------------------------------------------------------------------------------- CMS output
export interface AdminLotteryPrize {
  id: string;
  position: number;
  rankLabel: string;
  title: string;
  description: string;
  quantityTotal: number;
  quantityLeft: number;
  imageUrl: string | null;
  imageApproved: boolean;
  bonusId: string | null;
  bonusTitle: string | null;
  lastOne: boolean;
}

export interface AdminShopItem {
  id: string;
  slug: string;
  kind: ShopItemKind;
  lotteryMode: LotteryMode | null;
  title: string;
  description: string;
  notes: string;
  castId: string | null;
  productId: string | null;
  priceJpy: number;
  shippingJpy: number;
  maxPerOrder: number;
  shipsNote: string;
  stockTotal: number;
  stockLeft: number;
  status: "draft" | "published" | "closed";
  saleStartsAt: string | null;
  saleEndsAt: string | null;
  imageUrl: string | null;
  imageApproved: boolean;
  publishedAt: string | null;
  prizes: AdminLotteryPrize[];
  skus: { provider: "apple" | "google"; externalId: string; environment: string; draws: number; active: boolean }[];
  /** Paid orders / pieces or draws sold / held by open checkouts. */
  paidOrders: number;
  soldUnits: number;
  heldUnits: number;
}

export interface AdminShopOrder {
  id: string;
  itemId: string;
  itemTitle: string;
  kind: ShopItemKind;
  provider: "stripe" | "apple" | "google";
  state: string;
  quantity: number;
  amount: number;
  fulfilment: "none" | "to_ship" | "hold" | "shipped" | "canceled";
  stockState: string;
  needsReview: boolean;
  reviewNote: string | null;
  /** Shipping label data (support / finance only); null once erased. */
  shipping: ShopShipping | null;
  shippingPurged: boolean;
  draws: { seq: number; rankLabel: string; title: string; lastOne: boolean; revoked: boolean }[];
  paidAt: string | null;
  shippedAt: string | null;
  trackingNote: string | null;
  carrier: ShopCarrier | null;
  trackingNumber: string | null;
  /** Purchase code marked into its wallpaper prizes (B39), shown as XXXX-XXXX; null when none. */
  purchaseCode: string | null;
  /** Bought in a cart (B41): its lines go in one parcel ("ship the cart" marks them all). */
  cart: { id: string; lines: number; shippingJpy: number } | null;
  createdAt: string;
}

/**
 * Lotteries and minors (B37). The buyer declares their birth year and month once (self-declared);
 * under 18 a monthly cap on lottery orders applies (Japan time). The caps are the server's.
 */
export const BIRTH_MONTH = /^(19|20)\d{2}-(0[1-9]|1[0-2])$/;
export const DeclareBirthMonthRequest = z.object({ birthMonth: z.string().regex(BIRTH_MONTH) }).strict();
export const ShopBuyerStatus = z.object({
  /** "YYYY-MM", or null while not declared (a lottery cannot be bought until it is). */
  birthMonth: z.string().nullable(),
  minor: z.boolean(),
  /** Monthly cap for lotteries; null when none applies. */
  monthlyLimitJpy: z.int().nonnegative().nullable(),
  spentThisMonthJpy: z.int().nonnegative(),
  remainingJpy: z.int().nonnegative().nullable(),
});
export type ShopBuyerStatus = z.infer<typeof ShopBuyerStatus>;
/** Default monthly caps (the server's table shop_minor_limits holds the same; a test keeps them equal). */
export const SHOP_MINOR_MONTHLY_LIMITS = [{ maxAge: 15, jpy: 5000 }, { maxAge: 17, jpy: 10000 }] as const;
export const shopMinorLimitNote = () =>
  `18歳未満の方は、くじに使える金額に1か月（日本時間の月初めから月末まで）の上限があります：16歳未満は${SHOP_MINOR_MONTHLY_LIMITS[0].jpy.toLocaleString("ja-JP")}円、16〜17歳は${SHOP_MINOR_MONTHLY_LIMITS[1].jpy.toLocaleString("ja-JP")}円まで。`;
export const AdminClearBirthMonth = z.object({ reason: z.string().min(4).max(200) }).strict();
/** Years and months offered by the birth-month pickers (newest first). */
export function birthYears(now = new Date()): number[] {
  const y = Number(new Intl.DateTimeFormat("en", { timeZone: "Asia/Tokyo", year: "numeric" }).format(now));
  return Array.from({ length: 100 }, (_, i) => y - i);
}
