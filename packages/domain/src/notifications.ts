import { z } from "zod";

/**
 * New-release notifications (Phase2 P2-3, ADR-0019).
 *
 * Opt-in twice: the account-wide switch (`enabled`, off by default) AND the per-cast Like switch
 * (`follows.notify`, off by default). Quiet hours always exist (SPEC「就寝時間の強制通知なし」): a
 * notification due inside them waits until they end. A burst of releases is grouped into one push
 * per user, and a user gets at most one push per `NOTIFY_MIN_INTERVAL_MINUTES`.
 * Push goes through Expo's push service to APNs / FCM; real delivery is unverified (verification C29).
 */
export const PUSH_DEVICES_MAX = 10;
/** A release older than this when it could first be sent is not "new" any more: never sent. */
export const NOTIFY_WINDOW_HOURS = 48;
export const NOTIFY_MIN_INTERVAL_MINUTES = 60;
export const NOTIFY_MAX_ATTEMPTS = 3;
export const NOTIFY_DEFAULT_QUIET = { start: "22:00", end: "08:00" } as const;
export const NOTIFY_DEFAULT_TIME_ZONE = "Asia/Tokyo";
/** Android notification channel the app creates; the server sets it on every message. */
export const NOTIFY_ANDROID_CHANNEL = "new-releases";
/** Android channel for shop order updates (shipped), so users can mute it separately in the OS. */
export const NOTIFY_SHOP_ANDROID_CHANNEL = "shop-updates";
/** A shipped notice that could not go out within this many hours is dropped (it is old news). */
export const SHOP_NOTICE_WINDOW_HOURS = 72;
/** Android channel for gift updates (received / sent back, ADR-0032 §8). */
export const NOTIFY_GIFT_ANDROID_CHANNEL = "gift-updates";
/** A gift notice that could not go out within this many hours is dropped. */
export const GIFT_NOTICE_WINDOW_HOURS = 72;

/** Expo push token as returned by `getExpoPushTokenAsync` (the DB has the same check). */
export const PUSH_TOKEN_PATTERN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$/;
export const PushToken = z.string().regex(PUSH_TOKEN_PATTERN, "not an Expo push token");

export const PushDeviceRegister = z.object({ token: PushToken, platform: z.enum(["ios", "android"]) }).strict();
export type PushDeviceRegister = z.infer<typeof PushDeviceRegister>;
export const PushDeviceRemove = z.object({ token: PushToken }).strict();
export type PushDeviceRemove = z.infer<typeof PushDeviceRemove>;

/** "HH:MM" on a 15-minute grid: the settings screen offers whole quarters only. */
export const QuietTime = z.string().regex(/^([01]\d|2[0-3]):(00|15|30|45)$/, "HH:MM in 15-minute steps");
/** IANA zone name; the server also checks it against the database's zone list. */
export const TimeZoneName = z.string().min(1).max(64).regex(/^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/);

export const NotificationSettingsUpdate = z
  .object({
    enabled: z.boolean(),
    quietStart: QuietTime,
    quietEnd: QuietTime,
    timeZone: TimeZoneName,
    /** Off: the lock screen says only that a followed cast released something (no cast name, no title). */
    showDetails: z.boolean(),
    /** Shop: "your order has shipped" (ADR-0031 §7). Omitted by older apps: the saved value is kept. */
    shopUpdates: z.boolean().optional(),
    /** Gifts: "your gift was received / sent back" (ADR-0032 §8). Omitted by older apps: the saved value is kept. */
    giftUpdates: z.boolean().optional(),
  })
  .strict()
  .refine((s) => s.quietStart !== s.quietEnd, { message: "quiet hours cannot be empty", path: ["quietEnd"] });
export type NotificationSettingsUpdate = z.infer<typeof NotificationSettingsUpdate>;

export const NotificationSettings = z.object({
  enabled: z.boolean(),
  quietStart: QuietTime,
  quietEnd: QuietTime,
  timeZone: z.string(),
  showDetails: z.boolean(),
  /** Shop shipped notices (on by default; they also need `enabled`). */
  shopUpdates: z.boolean(),
  /** Gift notices (on by default; they also need `enabled`). */
  giftUpdates: z.boolean(),
  /**
   * Whether the gift switch applies to this user: gifts are on (FEATURE_GIFTS) and they have sent one. The app
   * shows the switch only then (gifts are bought on the Web; the app never advertises them). Absent from older servers.
   */
  gifts: z.boolean().default(false),
  /** Active push devices of this account. 0 while enabled means nothing can be delivered. */
  devices: z.int().nonnegative(),
  /** Casts followed with notify on. */
  notifyingCasts: z.int().nonnegative(),
});
export type NotificationSettings = z.infer<typeof NotificationSettings>;

export interface NewReleaseItem {
  productId: string;
  title: string;
  castName: string;
}

export interface NotificationContent {
  title: string;
  body: string;
  /** In-app route the notification opens (checked against `isNotificationRoute`); null opens the app as it is. */
  url: string | null;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * One push for everything due for a user. Without `showDetails` nothing on the lock screen (or in
 * the payload that passes Expo / APNs / FCM) names the cast or the work.
 */
export function newReleaseContent(items: NewReleaseItem[], showDetails: boolean): NotificationContent {
  const first = items[0];
  if (!first) throw new Error("no items");
  const one = items.length === 1;
  const url = one ? `/product/${first.productId}` : "/follows";
  if (!showDetails) {
    return { title: "新作のお知らせ", body: one ? "Like したキャストの新作が出ました" : `Like したキャストの新作が${items.length}件出ました`, url };
  }
  if (one) return { title: clip(`${first.castName}の新作`, 60), body: clip(first.title, 120), url };
  return { title: "新作のお知らせ", body: clip(`${first.castName}「${first.title}」ほか${items.length - 1}件`, 120), url };
}

export interface ShopShippedItem {
  orderId: string;
  title: string;
}

/**
 * "Shipped" push for a user's orders shipped in one run. Without `showDetails` the item is not named
 * (lock screen and payload). Never contains the address, the carrier or the tracking number.
 */
export function shopShippedContent(items: ShopShippedItem[], showDetails: boolean): NotificationContent {
  const first = items[0];
  if (!first) throw new Error("no items");
  const one = items.length === 1;
  const url = one ? `/shop/order/${first.orderId}` : "/shop/orders";
  const title = "発送のお知らせ";
  if (!showDetails) return { title, body: one ? "ご注文の商品を発送しました" : `ご注文の商品を${items.length}件発送しました`, url };
  if (one) return { title, body: clip(`「${first.title}」を発送しました`, 120), url };
  return { title, body: clip(`「${first.title}」ほか${items.length - 1}件を発送しました`, 120), url };
}

export interface GiftNoticeItem {
  orderId: string;
  kind: "claimed" | "returned";
  title: string;
}

/**
 * Push for the buyer's gifts that were received or sent back in one run. Without `showDetails` the work is
 * not named. Never names the recipient. No link: the app has no gift screen (gifts live on the Web, ADR-0032 §1).
 */
export function giftNoticeContent(items: GiftNoticeItem[], showDetails: boolean): NotificationContent {
  const first = items[0];
  if (!first) throw new Error("no items");
  const title = "プレゼントのお知らせ";
  const back = "（相手がすでに持っていました）";
  if (items.length === 1) {
    const what = showDetails ? `「${first.title}」のプレゼント` : "贈ったプレゼント";
    return { title, body: clip(first.kind === "claimed" ? `${what}が受け取られました` : `${what}が戻ってきました${back}`, 120), url: null };
  }
  const claimed = items.filter((i) => i.kind === "claimed").length;
  const returned = items.length - claimed;
  const parts = [claimed > 0 ? `${claimed}件受け取られ` : null, returned > 0 ? `${returned}件戻ってきました` : null].filter(Boolean);
  const body = returned === 0 ? `贈ったプレゼントが${claimed}件受け取られました` : `贈ったプレゼントが${parts.join("、")}`;
  return { title, body, url: null };
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ROUTE = new RegExp(`^(/product/${UUID}|/follows|/shop/order/${UUID}|/shop/orders)$`);
/** Only routes the server produces; anything else in a notification payload is ignored. */
export function isNotificationRoute(url: unknown): url is string {
  return typeof url === "string" && ROUTE.test(url);
}
