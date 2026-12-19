import { Platform } from "react-native";
import Purchases, { PRODUCT_CATEGORY, PURCHASES_ERROR_CODE, type PurchasesError, type PurchasesStoreProduct } from "react-native-purchases";
import { api } from "./api";
import { onSignOut } from "./auth";
import { config } from "./config";
import { grantProduct } from "./preview/api";
import { products as previewProducts, skuFor, storePrice } from "./preview/data";
import { previewMode } from "./preview/mode";
import { previewSettleReservation, previewShopPrice } from "./preview/shop";

/**
 * Store billing for B01/B02 (PAYMENT.md):
 *  - RevenueCat appUserID = Supabase user id, set (awaited) before any purchase.
 *  - The store's success is provisional; ownership is shown only after the server confirms it
 *    (POST /v1/billing/sync, server-verified grants). The app never grants anything itself.
 *  - Prices are displayed exactly as the store returns them.
 * UNVERIFIED with real store sandboxes (Phase0 D-billing items).
 */
export type PurchaseOutcome = "purchased" | "pending" | "cancelled" | "failed";
export type ConfirmOutcome = "verified" | "pending";

/** Preview mode: lets the reviewer choose what the "store" returns, to see every B01/B02 state. */
export const previewPurchase = { outcome: "purchased" as PurchaseOutcome | "slow" };

let configuredFor: string | null = null;
const storeProducts = new Map<string, PurchasesStoreProduct>();

async function ensureStore(userId: string) {
  if (!config.revenueCatKey) throw new Error("ストア決済が設定されていません。");
  if (configuredFor === userId) return;
  if (configuredFor === null) Purchases.configure({ apiKey: config.revenueCatKey, appUserID: userId });
  else await Purchases.logIn(userId);
  configuredFor = userId;
}

/**
 * Sign-out: detach the store's purchase history from this account, so a purchase made after another
 * person signs in on the same device is never attributed to the previous user (PAYMENT.md). The next
 * ensureStore() logs the new user in. logOut fails when the SDK is already anonymous: harmless.
 */
onSignOut(async () => {
  if (previewMode || !configuredFor) return;
  try {
    await Purchases.logOut();
  } catch {
    // already anonymous
  }
  configuredFor = "";
  storeProducts.clear();
});

export const storeAvailable = previewMode || (Platform.OS !== "web" && Boolean(config.revenueCatKey));

/** This platform's store product only: an Apple id never goes to Google Play (and the other way round). */
export function storeSkuFor(ids: { apple: string | null; google: string | null }): string | null {
  if (Platform.OS === "ios") return ids.apple;
  if (Platform.OS === "android") return ids.google;
  return ids.apple ?? ids.google; // browser preview (no store)
}

/** Store-formatted price for a SKU, or null when the store does not offer it. */
export async function storePriceFor(userId: string | null, sku: string | null): Promise<string | null> {
  if (!sku) return null;
  if (previewMode) {
    const p = previewProducts.find((x) => skuFor(x) === sku);
    return p ? storePrice(p) : previewShopPrice(sku);
  }
  if (!storeAvailable) return null;
  if (userId) await ensureStore(userId);
  else if (configuredFor === null) {
    Purchases.configure({ apiKey: config.revenueCatKey });
    configuredFor = "";
  }
  if (!storeProducts.has(sku)) {
    const list = await Purchases.getProducts([sku], PRODUCT_CATEGORY.NON_SUBSCRIPTION);
    for (const p of list) storeProducts.set(p.identifier, p);
  }
  return storeProducts.get(sku)?.priceString ?? null;
}

export async function purchase(userId: string, sku: string, productId: string): Promise<{ outcome: PurchaseOutcome; message?: string }> {
  if (previewMode) {
    await new Promise((r) => setTimeout(r, 900));
    const o = previewPurchase.outcome;
    if (o === "purchased") grantProduct(productId);
    return o === "slow" ? { outcome: "purchased" } : o === "failed" ? { outcome: "failed", message: "（プレビュー）ストアでエラーが発生しました。" } : { outcome: o };
  }
  await ensureStore(userId);
  const product = storeProducts.get(sku) ?? (await Purchases.getProducts([sku], PRODUCT_CATEGORY.NON_SUBSCRIPTION))[0];
  if (!product) return { outcome: "failed", message: "ストアで商品が見つかりませんでした。" };
  try {
    await Purchases.purchaseStoreProduct(product);
    return { outcome: "purchased" };
  } catch (e) {
    const err = e as PurchasesError;
    if (err.code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR) return { outcome: "cancelled" };
    if (err.code === PURCHASES_ERROR_CODE.PAYMENT_PENDING_ERROR) return { outcome: "pending" };
    return { outcome: "failed", message: err.message };
  }
}

/**
 * Consumable store purchase for a digital-prize lottery (ADR-0031). The draws were reserved on the
 * server first; the server pays the order only after RevenueCat confirms the transaction.
 */
export async function purchaseConsumable(userId: string, sku: string, orderId: string): Promise<{ outcome: PurchaseOutcome; message?: string }> {
  if (previewMode) {
    await new Promise((r) => setTimeout(r, 900));
    const o = previewPurchase.outcome;
    if (o === "purchased") previewSettleReservation(orderId);
    return o === "slow" ? { outcome: "purchased" } : o === "failed" ? { outcome: "failed", message: "（プレビュー）ストアでエラーが発生しました。" } : { outcome: o };
  }
  await ensureStore(userId);
  const product = storeProducts.get(sku) ?? (await Purchases.getProducts([sku], PRODUCT_CATEGORY.NON_SUBSCRIPTION))[0];
  if (!product) return { outcome: "failed", message: "ストアで商品が見つかりませんでした。" };
  try {
    await Purchases.purchaseStoreProduct(product);
    return { outcome: "purchased" };
  } catch (e) {
    const err = e as PurchasesError;
    if (err.code === PURCHASES_ERROR_CODE.PURCHASE_CANCELLED_ERROR) return { outcome: "cancelled" };
    if (err.code === PURCHASES_ERROR_CODE.PAYMENT_PENDING_ERROR) return { outcome: "pending" };
    return { outcome: "failed", message: err.message };
  }
}

/** B02: poll the server; webhooks can lag. Never asks the user to pay again. */
/**
 * `expectTrackIds`: the tracks this purchase must unlock. "verified" only once the server lists all of
 * them as granted (a sync can come back "verified" before the store has reported this purchase).
 */
export async function confirmWithServer(onAttempt?: (n: number) => void, expectTrackIds?: readonly string[]): Promise<ConfirmOutcome> {
  if (previewMode && previewPurchase.outcome === "slow") {
    for (let i = 1; i <= 3; i++) {
      onAttempt?.(i);
      await new Promise((r) => setTimeout(r, 700));
    }
    return "pending";
  }
  for (let i = 1; i <= 6; i++) {
    onAttempt?.(i);
    try {
      const r = await api.billingSync("revenuecat");
      if (r.status === "verified" && (!expectTrackIds?.length || expectTrackIds.every((t) => r.grantedTrackIds.includes(t)))) return "verified";
    } catch {
      // network blips: keep trying within the window
    }
    await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** (i - 1), 5000)));
  }
  return "pending";
}

/** M01 購入の復元: re-reads store receipts, then lets the server verify and grant. */
export async function restorePurchases(userId: string): Promise<ConfirmOutcome> {
  if (!previewMode) {
    await ensureStore(userId);
    await Purchases.restorePurchases();
  }
  return confirmWithServer();
}

/** Short reference the user can quote to support (no personal data). */
export function supportId(userId: string | null): string {
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
  return `${(userId ?? "guest").slice(0, 8)}-${stamp}`;
}
