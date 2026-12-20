import {
  fetchWithTimeout,
  NETWORK_ERROR_TEXT,
  RequestTimeoutError,
  TIMEOUT_ERROR_TEXT,
  CastDetail,
  CastListResponse,
  CatalogResponse,
  type CatalogQuery,
  FollowListResponse,
  LibraryResponse,
  MediaLicenseResponse,
  EmailSettings,
  NotificationSettings,
  type NotificationSettingsUpdate,
  PhotobookDetail,
  SceneBookResponse,
  PhotobookLicenseResponse,
  BonusLicenseResponse,
  BonusListResponse,
  PhotobookListResponse,
  type MediaPurpose,
  type MediaTicketResponse,
  PlaylistDetail,
  PlaylistListResponse,
  ProductDetail,
  ShopItemView,
  ShopListResponse,
  ShopOrderListResponse,
  ShopOrderView,
  ShopBuyerStatus,
  ShopPrizeListResponse,
  ShopCartCheckoutResponse,
  ShopReserveResponse,
} from "@mimii/domain";
import { Platform } from "react-native";
import type { z } from "zod";
import { ApiError } from "./api-error";
import { accessToken } from "./auth";
import { config } from "./config";
import { previewApi } from "./preview/api";
import { previewMode } from "./preview/mode";

/**
 * API client. The access token is the Supabase session JWT; the server derives the user from it,
 * never from request bodies. Responses of product APIs are validated against the shared contract.
 */
let devToken: string | null = null;
/** PoC screen only: use a pasted development token instead of the signed-in session. */
export function setAccessToken(token: string | null) {
  devToken = token;
}

export { ApiError };

async function call<T>(method: string, path: string, body?: unknown, schema?: z.ZodType<T>): Promise<T> {
  const token = devToken ?? (await accessToken());
  let res: Response;
  try {
    res = await fetchWithTimeout(fetch, `${config.apiBaseUrl}${path}`, {
      method,
      headers: {
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (e) {
    if (e instanceof RequestTimeoutError) throw new ApiError(0, "timeout", TIMEOUT_ERROR_TEXT);
    throw new ApiError(0, "network", NETWORK_ERROR_TEXT);
  }
  if (res.status === 204) return undefined as T;
  const json = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string; requestId: string; reason?: string } };
  if (!res.ok) throw new ApiError(res.status, json.error?.code ?? "unknown", json.error?.message ?? res.statusText, json.error?.requestId, json.error?.reason);
  return schema ? schema.parse(json) : (json as T);
}

function qs(params: Record<string, string | number | undefined | null>): string {
  const entries = Object.entries(params).filter((e): e is [string, string | number] => e[1] !== undefined && e[1] !== null && e[1] !== "");
  return entries.length ? `?${new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString()}` : "";
}

/** Shop requests say they come from the app (display rules only; the server decides what is sold). */
const shopClient = () => qs({ client: "app", platform: Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : null });

export type CatalogParams = Partial<Omit<CatalogQuery, "limit">> & { limit?: number };

const realApi = {
  catalog: (p: CatalogParams = {}) => call("GET", `/v1/catalog${qs(p)}`, undefined, CatalogResponse),
  casts: () => call("GET", "/v1/casts", undefined, CastListResponse),
  cast: (slug: string) => call("GET", `/v1/casts/${encodeURIComponent(slug)}`, undefined, CastDetail),
  product: (idOrSlug: string) => call("GET", `/v1/products/${encodeURIComponent(idOrSlug)}`, undefined, ProductDetail),
  library: (p: { cursor?: string | null; sort?: "purchased" | "played"; limit?: number } = {}) => call("GET", `/v1/library${qs(p)}`, undefined, LibraryResponse),
  follows: () => call("GET", "/v1/follows", undefined, FollowListResponse),
  follow: (castId: string, notify: boolean) => call<{ castId: string; notify: boolean }>("PUT", `/v1/follows/${castId}`, { notify }),
  unfollow: (castId: string) => call<undefined>("DELETE", `/v1/follows/${castId}`),
  mediaTicket: (trackId: string, purpose: MediaPurpose = "stream") => call<MediaTicketResponse>("POST", "/v1/media/ticket", { trackId, purpose }),
  saveProgress: (trackId: string, positionMs: number) => call("PUT", `/v1/progress/${trackId}`, { positionMs }),
  mediaLicense: (trackId: string, deviceId: string, assetVersion: number) =>
    call("POST", "/v1/media/license", { trackId, deviceId, assetVersion }, MediaLicenseResponse),
  billingSync: (provider: "revenuecat" | "stripe") =>
    call<{ status: "verified" | "pending"; grantedTrackIds: string[] }>("POST", "/v1/billing/sync", { provider }),
  /** Phase2 playlists (ADR-0016). 404 + reason feature_disabled while the server flag is off. */
  playlists: () => call("GET", "/v1/playlists", undefined, PlaylistListResponse),
  playlist: (id: string) => call("GET", `/v1/playlists/${encodeURIComponent(id)}`, undefined, PlaylistDetail),
  createPlaylist: (name: string, trackIds: string[] = []) => call("POST", "/v1/playlists", { name, trackIds }, PlaylistDetail),
  updatePlaylist: (id: string, body: { name: string; trackIds: string[]; expectedVersion: number }) =>
    call("PUT", `/v1/playlists/${encodeURIComponent(id)}`, body, PlaylistDetail),
  addToPlaylist: (id: string, trackId: string) => call("POST", `/v1/playlists/${encodeURIComponent(id)}/items`, { trackId }, PlaylistDetail),
  deletePlaylist: (id: string) => call<undefined>("DELETE", `/v1/playlists/${encodeURIComponent(id)}`),
  /** Requires a sign-in within the last 5 minutes (server-enforced, T26). */
  /** Phase2 PREMIUM photobooks (ADR-0018). 404 + reason feature_disabled while the server flag is off. */
  photobooks: () => call("GET", "/v1/photobooks", undefined, PhotobookListResponse),
  photobook: (productId: string) => call("GET", `/v1/photobooks/${encodeURIComponent(productId)}`, undefined, PhotobookDetail),
  /** Scene photos (ADR-0045): the owned 写真集＋ボイス work whose scenes cover this track, or null. */
  sceneBook: (trackId: string) => call("GET", `/v1/photobooks/scene-book?trackId=${encodeURIComponent(trackId)}`, undefined, SceneBookResponse),
  /** Offline viewing on this device (ADR-0026): 7 days, renewed online; 409 not_ready / device_limit, 403 when not owned. */
  photobookLicense: (productId: string, deviceId: string) =>
    call("POST", `/v1/photobooks/${encodeURIComponent(productId)}/license`, { deviceId }, PhotobookLicenseResponse),
  /** Phase2 purchase bonuses (ADR-0022). 404 + reason feature_disabled while the server flag is off; 403 when not bought. */
  bonuses: (productId: string) => call("GET", `/v1/products/${encodeURIComponent(productId)}/bonuses`, undefined, BonusListResponse),
  /** Offline play of the product's voice / video bonuses on this device (ADR-0027): 7 days, renewed online; 409 not_ready / device_limit, 403 when not owned. */
  bonusLicense: (productId: string, deviceId: string) =>
    call("POST", `/v1/products/${encodeURIComponent(productId)}/bonuses/license`, { deviceId }, BonusLicenseResponse),
  /** Goods and lotteries (ADR-0031). 404 + reason feature_disabled while the server flags are off. */
  shopItems: () => call("GET", `/v1/shop/items${shopClient()}`, undefined, ShopListResponse),
  shopItem: (idOrSlug: string) => call("GET", `/v1/shop/items/${encodeURIComponent(idOrSlug)}${shopClient()}`, undefined, ShopItemView),
  /** Goods / physical lotteries: Stripe Checkout opened in the browser (physical goods are not sold through the stores). */
  shopCheckout: (itemId: string, quantity: number, idempotencyKey: string) =>
    call<{ url: string; orderId: string }>("POST", `/v1/shop/checkout${shopClient()}`, { itemId, quantity, idempotencyKey }),
  /** Digital-prize lotteries: hold draws before the store purchase (consumable). The store purchase alone is never trusted. */
  shopReserve: (itemId: string, platform: "ios" | "android", sku: string, idempotencyKey: string) =>
    call("POST", `/v1/shop/reserve${shopClient()}`, { itemId, platform, sku, idempotencyKey }, ShopReserveResponse),
  /** A cart of goods (B41): one Stripe Checkout in the browser, one shipping fee. Ids and quantities only. */
  shopCartCheckout: (lines: { itemId: string; quantity: number }[], idempotencyKey: string) =>
    call("POST", `/v1/shop/cart/checkout${shopClient()}`, { lines, idempotencyKey }, ShopCartCheckoutResponse),
  shopOrders: () => call("GET", "/v1/shop/orders", undefined, ShopOrderListResponse),
  shopOrder: (orderId: string) => call("GET", `/v1/shop/orders/${encodeURIComponent(orderId)}`, undefined, ShopOrderView),
  shopPrizes: () => call("GET", "/v1/shop/prizes", undefined, ShopPrizeListResponse),
  /** Lotteries and minors (B37): the declared birth month and this month's cap. */
  shopBuyer: () => call("GET", "/v1/shop/buyer", undefined, ShopBuyerStatus),
  declareBirthMonth: (birthMonth: string) => call("PUT", "/v1/shop/buyer", { birthMonth }, ShopBuyerStatus),
  /** Offline play of the voice / video prizes won in this lottery on this device (ADR-0031 §6): same rules as bonusLicense. */
  prizeLicense: (itemId: string, deviceId: string) =>
    call("POST", `/v1/shop/items/${encodeURIComponent(itemId)}/prizes/license`, { deviceId }, BonusLicenseResponse),
  deleteAccount: () => call<{ deletionId: string }>("DELETE", "/v1/account"),
  /** Phase2 new-release notifications (ADR-0019). 404 + reason feature_disabled while the server flag is off. */
  notificationSettings: () => call("GET", "/v1/notifications/settings", undefined, NotificationSettings),
  saveNotificationSettings: (body: NotificationSettingsUpdate) => call("PUT", "/v1/notifications/settings", body, NotificationSettings),
  registerPushDevice: (token: string, platform: "ios" | "android") => call<{ registered: true }>("PUT", "/v1/push/devices", { token, platform }),
  unregisterPushDevice: (token: string) => call<undefined>("DELETE", "/v1/push/devices", { token }),
  /** Order e-mails (ADR-0033). 404 + reason feature_disabled while the server flag is off. */
  emailSettings: () => call("GET", "/v1/account/email-settings", undefined, EmailSettings),
  saveEmailSettings: (updates: boolean) => call("PUT", "/v1/account/email-settings", { updates }, EmailSettings),
};

/** Preview mode swaps in sample data (dev builds only, see preview/mode.ts). */
export const api: typeof realApi = previewMode ? previewApi : realApi;
