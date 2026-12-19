import { type BonusItem, type BonusLicenseResponse, type ShopBuyerStatus, type LotteryPrizeView, lotteryBoxLeft, type ShopCartCheckoutResponse, shopCartShipping, type ShopDrawView, type ShopItemView, type ShopOrderView, type ShopPrizeListResponse, type ShopReserveResponse, SHOP_MINOR_MONTHLY_LIMITS } from "@mimii/domain";
import { Asset } from "expo-asset";
import { ApiError } from "../api-error";
import bokeh from "./art/bokeh.jpg";
import curtain from "./art/curtain.jpg";
import lamp from "./art/lamp.jpg";
import moon from "./art/moon.jpg";
import windowLight from "./art/window.jpg";
import { casts } from "./data";
import { previewState } from "./state";

/**
 * Preview-only shop (ADR-0031): synthetic goods and lotteries so the screens can be reviewed. The
 * box draw mirrors the server (weighted by what is left; a prize never comes back). Nothing here is
 * used outside preview mode.
 */
const art = (m: number) => Asset.fromModule(m).uri;
const day = 86_400_000;
const c1 = casts[0];
const c2 = casts[1];
const iso = (t: number) => new Date(t).toISOString();

type PrizeState = LotteryPrizeView & { bonus?: Omit<BonusItem, "id"> };
type ItemState = Omit<ShopItemView, "prizes"> & { prizes: PrizeState[] };

const prize = (id: string, position: number, rankLabel: string, title: string, total: number, left: number, image: number | null, bonus?: PrizeState["bonus"], lastOne = false): PrizeState => ({
  id, position, rankLabel, title, description: "", quantityTotal: total, quantityLeft: left, imageUrl: image ? art(image) : null, digital: Boolean(bonus), digitalKind: bonus?.kind ?? null, bonus, lastOne,
});

const wallpaper = (image: number): PrizeState["bonus"] => ({
  kind: "wallpaper", title: "限定壁紙", description: "夜の窓辺の壁紙（テスト用の合成画像）", available: true, width: 1290, height: 2796,
  durationMs: null, media: { stream: { url: art(image), headers: {} } }, thumb: null, saveable: true, bytes: 820_000,
} as unknown as PrizeState["bonus"]);

const items: ItemState[] = [
  {
    id: "00000000-0000-4000-8000-00000000b001", slug: "voice-kuji-preview", kind: "lottery", lotteryMode: "digital",
    title: "ボイスくじ「夜ふかしの約束」（テスト）", description: "引くたびに限定ボイス・壁紙のどれかが当たります。ハズレはありません。",
    notes: "ボックス式・ハズレなし。残っている賞の中から抽選し、引いた賞はボックスに戻りません。特定の賞をそろえると別の景品がもらえる仕組みはありません。当たった特典はライブラリで見られます（再配布禁止）。",
    imageUrl: art(moon), cast: c1 ? { slug: c1.slug, name: c1.name } : null, priceJpy: 550, shippingJpy: 0, shipsNote: "", maxPerOrder: 10,
    stockLeft: 0, stockTotal: 0, status: "on_sale", saleStartsAt: iso(Date.now() - 2 * day), saleEndsAt: iso(Date.now() + 12 * day),
    prizes: [
      prize("p-d-a", 1, "A賞", "限定ボイス「おやすみの前に」", 5, 3, null, { ...wallpaper(moon), kind: "audio", title: "限定ボイス「おやすみの前に」", description: "約3分", durationMs: 180_000, width: null, height: null, saveable: false } as PrizeState["bonus"]),
      prize("p-d-b", 2, "B賞", "限定壁紙（窓辺）", 20, 14, windowLight, wallpaper(windowLight)),
      prize("p-d-c", 3, "C賞", "限定壁紙（ランプ）", 75, 61, lamp, wallpaper(lamp)),
    ],
    storeSkus: [{ sku: "preview.shop.kuji1", draws: 1 }, { sku: "preview.shop.kuji10", draws: 10 }],
  },
  {
    id: "00000000-0000-4000-8000-00000000b002", slug: "goods-kuji-preview", kind: "lottery", lotteryMode: "physical",
    title: "オンラインくじ 第1弾（テスト）", description: "サイン入りチェキやアクリルスタンドが当たるオンラインくじです。",
    notes: "ボックス式・ハズレなし。賞品はまとめて発送します（送料は 1 回のお支払いごと）。",
    imageUrl: art(bokeh), cast: c2 ? { slug: c2.slug, name: c2.name } : null, priceJpy: 880, shippingJpy: 600, shipsNote: "販売終了後 30 日以内に発送", maxPerOrder: 10,
    stockLeft: 0, stockTotal: 0, status: "on_sale", saleStartsAt: iso(Date.now() - day), saleEndsAt: iso(Date.now() + 20 * day),
    prizes: [
      prize("p-g-a", 1, "A賞", "サイン入りチェキ", 3, 2, curtain),
      prize("p-g-b", 2, "B賞", "アクリルスタンド", 30, 22, bokeh),
      prize("p-g-c", 3, "C賞", "ステッカー", 120, 97, lamp),
      prize("p-g-z", 4, "ラストワン", "特大タペストリー", 1, 1, curtain, undefined, true),
    ],
    storeSkus: [],
  },
  {
    id: "00000000-0000-4000-8000-00000000b003", slug: "acrylic-preview", kind: "goods", lotteryMode: null,
    title: "アクリルスタンド（テスト）", description: "高さ 15cm のアクリルスタンドです。",
    notes: "画像はイメージです。", imageUrl: art(curtain), cast: c1 ? { slug: c1.slug, name: c1.name } : null,
    priceJpy: 1980, shippingJpy: 600, shipsNote: "ご注文から 14 日以内に発送", maxPerOrder: 5,
    stockLeft: 37, stockTotal: 200, status: "on_sale", saleStartsAt: null, saleEndsAt: null, prizes: [], storeSkus: [],
  },
];
for (const i of items) if (i.kind === "lottery") {
  i.stockLeft = lotteryBoxLeft(i.prizes);
  i.stockTotal = i.prizes.reduce((n, p) => n + (p.lastOne ? 0 : p.quantityTotal), 0);
}

type OrderState = { view: ShopOrderView; prizeIds: string[] };
const orders = new Map<string, OrderState>();
const reservations = new Map<string, { itemId: string; draws: number }>();

const view = (i: ItemState): ShopItemView => ({ ...i, prizes: i.prizes.map(({ bonus: _b, ...p }) => p) });
const find = (idOrSlug: string) => {
  const i = items.find((x) => x.id === idOrSlug || x.slug === idOrSlug);
  if (!i) throw new ApiError(404, "not_found", "shop item");
  return i;
};
function session() {
  if (!previewState.session) throw new ApiError(401, "unauthenticated", "missing bearer token");
  return previewState.session;
}

/**
 * Birth month per preview address (A63). The sample account has declared already; an address that
 * starts with "new" (new@example.com) has not, so the declaration screen before the first lottery can
 * be reviewed. Kept until reload.
 */
const declared = new Map<string, string>();
const birthMonthOf = (email: string): string | null => declared.get(email) ?? (/^new/i.test(email) ? null : "1995-04");
function buyerStatus(birthMonth: string | null): ShopBuyerStatus {
  if (!birthMonth) return { birthMonth: null, minor: false, monthlyLimitJpy: null, spentThisMonthJpy: 0, remainingJpy: null };
  const [y, m] = birthMonth.split("-").map(Number);
  const now = new Date();
  const age = now.getFullYear() - (y ?? 0) - (now.getMonth() + 1 < (m ?? 1) ? 1 : 0);
  const limit = SHOP_MINOR_MONTHLY_LIMITS.find((l) => age <= l.maxAge)?.jpy ?? null;
  return { birthMonth, minor: age < 18, monthlyLimitJpy: limit, spentThisMonthJpy: 0, remainingJpy: limit };
}

function draw(i: ItemState, n: number): ShopDrawView[] {
  const out: ShopDrawView[] = [];
  const box = i.prizes.filter((p) => !p.lastOne);
  const hand = (p: PrizeState) => {
    p.quantityLeft -= 1;
    out.push({ seq: out.length + 1, prizeId: p.id, rankLabel: p.rankLabel, title: p.title, imageUrl: p.imageUrl, digital: p.digital, lastOne: p.lastOne, revoked: false });
  };
  for (let k = 1; k <= n; k++) {
    const left = lotteryBoxLeft(box);
    if (left === 0) break;
    let r = Math.floor(Math.random() * left);
    const p = box.find((x) => (r -= x.quantityLeft) < 0) ?? box[0];
    if (!p) break;
    hand(p);
  }
  // Same as the server: the order that empties the box also gets the last-one prize (B38).
  const last = i.prizes.find((p) => p.lastOne && p.quantityLeft > 0);
  if (out.length && last && lotteryBoxLeft(box) === 0) hand(last);
  i.stockLeft = lotteryBoxLeft(i.prizes);
  if (i.stockLeft === 0) i.status = "sold_out";
  return out;
}

function pay(i: ItemState, quantity: number, provider: ShopOrderView["provider"], orderId = `preview-${Date.now()}`): ShopOrderView {
  const draws = i.kind === "lottery" ? draw(i, quantity) : [];
  if (i.kind === "goods") i.stockLeft = Math.max(0, i.stockLeft - quantity);
  const physical = i.kind === "goods" || i.lotteryMode === "physical";
  const v: ShopOrderView = {
    orderId, status: "paid", item: { id: i.id, slug: i.slug, title: i.title, kind: i.kind, lotteryMode: i.lotteryMode, imageUrl: i.imageUrl },
    quantity, amount: i.priceJpy * quantity + i.shippingJpy, shippingJpy: i.shippingJpy, provider, fulfilment: physical ? "to_ship" : "none",
    shipsNote: i.shipsNote, shippedAt: null, tracking: null, cart: null, shipTo: physical ? { name: "テスト 花子", postalCode: "100-0001", address: "東京都千代田区（テスト住所）" } : null,
    draws, createdAt: new Date().toISOString(), paidAt: new Date().toISOString(),
  };
  orders.set(orderId, { view: v, prizeIds: draws.map((d) => d.prizeId) });
  return v;
}

const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms));

/** Store price for the preview SKUs (1 draw = the item's price). */
export function previewShopPrice(sku: string): string | null {
  for (const i of items) {
    const s = i.storeSkus.find((x) => x.sku === sku);
    if (s) return `¥${(i.priceJpy * s.draws).toLocaleString("ja-JP")}`;
  }
  return null;
}

/** Called by the preview store purchase: the "webhook + RevenueCat check" of the real server. */
export function previewSettleReservation(orderId: string) {
  const r = reservations.get(orderId);
  if (!r) return;
  reservations.delete(orderId);
  pay(find(r.itemId), r.draws, "apple", orderId);
}

export const previewShopApi = {
  async shopItems() {
    await wait();
    return { items: items.map(view) };
  },
  async shopItem(idOrSlug: string) {
    await wait();
    return view(find(idOrSlug));
  },
  /** Preview: no browser round trip; the order is paid at once (the real app opens Stripe Checkout). */
  async shopCheckout(itemId: string, quantity: number, _key: string) {
    await wait(500);
    session();
    const i = find(itemId);
    if (i.lotteryMode === "digital") throw new ApiError(409, "conflict", "not_for_sale: use the store in the app", undefined, "not_for_sale");
    const o = pay(i, quantity, "stripe");
    return { url: "", orderId: o.orderId };
  },
  /** Preview cart (B41): every line paid at once, shipping once (the highest). */
  async shopCartCheckout(lines: { itemId: string; quantity: number }[], _key: string): Promise<ShopCartCheckoutResponse> {
    await wait(500);
    session();
    const picked = lines.map((l) => ({ l, i: find(l.itemId) }));
    for (const { l, i } of picked) {
      if (i.kind !== "goods" || i.status !== "on_sale") throw new ApiError(409, "conflict", "not_for_sale", undefined, "not_for_sale");
      if (i.stockLeft < l.quantity) throw new ApiError(409, "conflict", "sold_out", undefined, "sold_out");
    }
    const shipping = shopCartShipping(picked.map((x) => x.i));
    const carrierAt = picked.findIndex((x) => x.i.shippingJpy === shipping);
    const cartId = `preview-cart-${Date.now()}`;
    const views = picked.map(({ l, i }, n) => {
      const v = pay(i, l.quantity, "stripe", `preview-${Date.now()}-${n}`);
      v.shippingJpy = n === carrierAt ? shipping : 0;
      v.amount = i.priceJpy * l.quantity + v.shippingJpy;
      return v;
    });
    const cart = {
      cartId, amount: views.reduce((t, v) => t + v.amount, 0), shippingJpy: shipping,
      orders: views.map((v) => ({ orderId: v.orderId, itemId: v.item.id, title: v.item.title, quantity: v.quantity })),
    };
    for (const v of views) v.cart = cart;
    return { url: "", cartId, orderIds: views.map((v) => v.orderId) };
  },
  async shopReserve(itemId: string, _platform: "ios" | "android", sku: string, _key: string): Promise<ShopReserveResponse> {
    await wait(300);
    session();
    const i = find(itemId);
    const s = i.storeSkus.find((x) => x.sku === sku);
    if (!s) throw new ApiError(409, "conflict", "not_for_sale: no store product", undefined, "not_for_sale");
    if (i.stockLeft < s.draws) throw new ApiError(409, "conflict", "sold_out", undefined, "sold_out");
    const orderId = `preview-${Date.now()}`;
    reservations.set(orderId, { itemId, draws: s.draws });
    const v: ShopOrderView = {
      orderId, status: "pending", item: { id: i.id, slug: i.slug, title: i.title, kind: i.kind, lotteryMode: i.lotteryMode, imageUrl: i.imageUrl },
      quantity: s.draws, amount: i.priceJpy * s.draws, shippingJpy: 0, provider: "apple", fulfilment: "none", shipsNote: "", shippedAt: null, tracking: null, cart: null, shipTo: null,
      draws: [], createdAt: new Date().toISOString(), paidAt: null,
    };
    orders.set(orderId, { view: v, prizeIds: [] });
    return { orderId, sku, draws: s.draws, reservedUntil: new Date(Date.now() + 45 * 60_000).toISOString() };
  },
  async shopOrders() {
    await wait();
    session();
    return { orders: [...orders.values()].map((o) => o.view).filter((o) => o.status !== "pending").reverse() };
  },
  async shopOrder(orderId: string) {
    await wait();
    session();
    const o = orders.get(orderId);
    if (!o) throw new ApiError(404, "not_found", "order");
    return o.view;
  },
  async shopPrizes(): Promise<ShopPrizeListResponse> {
    await wait();
    session();
    const won = new Map<string, number>();
    for (const o of orders.values()) if (o.view.status === "paid") for (const d of o.view.draws) if (d.digital) won.set(d.prizeId, (won.get(d.prizeId) ?? 0) + 1);
    const prizes: ShopPrizeListResponse["prizes"] = [];
    for (const i of items) for (const p of i.prizes) {
      const n = won.get(p.id);
      if (n && p.bonus) prizes.push({ item: { id: i.id, slug: i.slug, title: i.title }, rankLabel: p.rankLabel, count: n, bonus: { id: p.id, ...p.bonus } as BonusItem });
    }
    return { prizes, status: "ready", expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() };
  },
  /** Preview: the sample account is an adult who has declared; sign in as new@… to see the declaration (A63). */
  async shopBuyer(): Promise<ShopBuyerStatus> {
    await wait();
    return buyerStatus(birthMonthOf(session().email));
  },
  async declareBirthMonth(birthMonth: string): Promise<ShopBuyerStatus> {
    await wait();
    const { email } = session();
    if (birthMonthOf(email)) throw new ApiError(409, "conflict", "already declared", undefined, "age_locked");
    declared.set(email, birthMonth);
    return buyerStatus(birthMonth);
  },
  /** Preview mode keeps nothing offline (the save button is not shown there). */
  async prizeLicense(_itemId: string, _deviceId: string): Promise<BonusLicenseResponse> {
    await wait();
    session();
    throw new ApiError(404, "not_found", "offline prizes are not available in preview", undefined, "feature_disabled");
  },
};
