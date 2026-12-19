import { z } from "zod";
import { base64UrlDecode, base64UrlEncode, timingSafeEqual, utf8 } from "./encoding";

/**
 * Gifts of digital products (ADR-0032, FEATURE_GIFTS). Bought on the Web only, sent as a link (LINE or
 * any app), received on the Web after signing in; the product is then in the recipient's library on
 * every device. The link carries the token after "#", so it never reaches a server log, a link preview
 * crawler or a Referer header.
 */

export const GIFT_SENDER_NAME_MAX = 20;
export const GIFT_MESSAGE_MAX = 200;
/** A gift waits this long to be received (ADR-0032 §5: within six months of payment). */
export const GIFT_EXPIRY_DAYS = 180;
/** A gift checkout left open closes after this many minutes (Stripe allows 30 or more): an abandoned one stops counting against the open-checkout limit. */
export const GIFT_CHECKOUT_EXPIRES_MINUTES = 45;

export const GiftCard = z.enum(["thanks", "birthday", "congrats", "simple"]);
export type GiftCard = z.infer<typeof GiftCard>;
export const GIFT_CARD_LABEL: Record<GiftCard, string> = {
  thanks: "ありがとう",
  birthday: "お誕生日おめでとう",
  congrats: "おめでとう",
  simple: "メッセージのみ",
};

// No control characters except line breaks in the message; none at all in the name.
// eslint-disable-next-line no-control-regex
const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
// eslint-disable-next-line no-control-regex
const NO_CONTROL_BUT_NEWLINE = /^[^\u0000-\u0009\u000b-\u001f\u007f]*$/;

export const GiftCreateRequest = z.object({
  productId: z.uuid(),
  idempotencyKey: z.string().min(8).max(128),
  senderName: z.string().trim().min(1).max(GIFT_SENDER_NAME_MAX).regex(NO_CONTROL),
  message: z.string().max(GIFT_MESSAGE_MAX * 2).transform((s) => s.replace(/\r\n?/g, "\n").trim())
    .pipe(z.string().max(GIFT_MESSAGE_MAX).regex(NO_CONTROL_BUT_NEWLINE)).optional(),
  card: GiftCard,
}).strict(); // the price is never accepted from the client
export type GiftCreateRequest = z.infer<typeof GiftCreateRequest>;

/** A gift link token, as the recipient's page sends it (POST body, never a URL). */
export const GiftTokenRequest = z.object({ token: z.string().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/) }).strict();

/**
 * The buyer's view. unpaid: checkout not finished; ready: waiting to be received; claimed: received;
 * returned: the recipient already had it and sent it back; expired: not received in time; canceling:
 * the buyer canceled, refund in progress; kept: the buyer took it themselves; refunded; closed:
 * checkout ended without payment; on_hold: a partial refund is being reviewed.
 */
export const GiftState = z.enum(["unpaid", "ready", "claimed", "returned", "expired", "canceling", "kept", "refunded", "closed", "on_hold"]);
export type GiftState = z.infer<typeof GiftState>;
export const GIFT_STATE_LABEL: Record<GiftState, string> = {
  unpaid: "お支払い待ち",
  ready: "受け取り待ち",
  claimed: "受け取られました",
  returned: "相手が持っていたため戻りました",
  expired: "受け取りの期限が過ぎました",
  canceling: "取り消し済み（返金の手続き中）",
  kept: "自分のライブラリに入れました",
  refunded: "返金済み",
  closed: "お支払いは完了していません",
  on_hold: "確認中",
};

export const GiftProduct = z.object({
  id: z.uuid(),
  slug: z.string(),
  title: z.string(),
  kind: z.string(),
  castName: z.string(),
  artworkUrl: z.string().nullable(),
});
export type GiftProduct = z.infer<typeof GiftProduct>;

export const SentGift = z.object({
  orderId: z.uuid(),
  state: GiftState,
  product: GiftProduct,
  senderName: z.string(),
  message: z.string().nullable(),
  card: GiftCard,
  amount: z.int().nonnegative().nullable(),
  createdAt: z.string(),
  paidAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  claimedAt: z.string().nullable(),
  /** The link to send: only while the gift waits to be received (state ready). */
  link: z.string().nullable(),
});
export type SentGift = z.infer<typeof SentGift>;

/**
 * What the recipient's page shows. The card and message only while the gift can be received by this
 * visitor (ready, or already received by them).
 */
export const GiftOpenState = z.enum(["ready", "claimed_by_you", "already_claimed", "not_ready", "expired", "unavailable", "link_replaced", "own_gift", "not_found"]);
export type GiftOpenState = z.infer<typeof GiftOpenState>;
export const GiftOpenResponse = z.object({
  state: GiftOpenState,
  senderName: z.string().nullable(),
  message: z.string().nullable(),
  card: GiftCard.nullable(),
  product: GiftProduct.nullable(),
  expiresAt: z.string().nullable(),
  /** Signed-in visitors only: they already have everything in it (they can send it back). */
  alreadyOwned: z.boolean().nullable(),
});
export type GiftOpenResponse = z.infer<typeof GiftOpenResponse>;

export const GiftClaimOutcome = z.enum(["claimed", "already_claimed", "already_owned", "own_gift", "not_ready", "expired", "unavailable", "link_replaced", "not_found"]);
export type GiftClaimOutcome = z.infer<typeof GiftClaimOutcome>;
export const GiftClaimResponse = z.object({ outcome: GiftClaimOutcome, product: GiftProduct.nullable() });
export type GiftClaimResponse = z.infer<typeof GiftClaimResponse>;

export const GIFT_CLAIM_TEXT: Record<Exclude<GiftClaimOutcome, "claimed">, string> = {
  already_claimed: "このプレゼントはすでに受け取られています。",
  already_owned: "この作品はすでにお持ちです。送り主に戻すことができます。",
  own_gift: "自分が贈ったプレゼントは受け取れません。送ったプレゼントの一覧から確認できます。",
  not_ready: "送り主のお支払いがまだ確認できていません。少し待ってから開き直してください。",
  // W56: not the heading again; what to do next
  expired: "期限までに受け取られなかったため、このプレゼントは受け取れません。贈ってくれた方に、もう一度贈ってもらうようお伝えください。",
  unavailable: "このプレゼントは受け取れません（贈った方が取り消した、送り主に戻した、などの理由で受け取りが終わっています）。",
  link_replaced: "このリンクは使えなくなりました。送り主が新しいリンクを作り直しています。",
  not_found: "プレゼントが見つかりません。リンクが途中で切れていないか確認してください。",
};

// ----------------------------------------------------------------------------- link token
// 16 bytes order id + 4 bytes link version + 16 bytes HMAC-SHA256 (truncated): 48 base64url characters.
const TOKEN_BYTES = 36;
const MAC_BYTES = 16;

async function giftMac(secret: Uint8Array, orderId: string, version: number): Promise<Uint8Array> {
  if (secret.length < 32) throw new Error("gift link secret must be >= 32 bytes");
  const key = await crypto.subtle.importKey("raw", secret as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, utf8.encode(`gift-link:v1:${orderId.toLowerCase()}:${version}`) as BufferSource);
  return new Uint8Array(sig).subarray(0, MAC_BYTES);
}

function uuidBytes(id: string): Uint8Array {
  const hex = id.replace(/-/g, "");
  if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new Error("invalid uuid");
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytesUuid(b: Uint8Array): string {
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export async function signGiftToken(secret: Uint8Array, orderId: string, version: number): Promise<string> {
  if (!Number.isInteger(version) || version < 1 || version > 0xffffffff) throw new Error("invalid gift link version");
  const out = new Uint8Array(TOKEN_BYTES);
  out.set(uuidBytes(orderId), 0);
  new DataView(out.buffer).setUint32(16, version);
  out.set(await giftMac(secret, orderId, version), 20);
  return base64UrlEncode(out);
}

/** The order and link version of a genuine token, or null (malformed or forged). */
export async function verifyGiftToken(secret: Uint8Array, token: string): Promise<{ orderId: string; version: number } | null> {
  let raw: Uint8Array;
  try {
    raw = base64UrlDecode(token);
  } catch {
    return null;
  }
  if (raw.length !== TOKEN_BYTES) return null;
  const orderId = bytesUuid(raw.subarray(0, 16));
  const version = new DataView(raw.buffer, raw.byteOffset).getUint32(16);
  if (version < 1) return null;
  const expected = await giftMac(secret, orderId, version);
  return timingSafeEqual(expected, raw.subarray(20)) ? { orderId, version } : null;
}

/**
 * The link to send. `openExternalBrowser=1` makes LINE open it in the phone's browser (where sign-in
 * and "open in the app" work) instead of LINE's own; other apps ignore it. The token is after "#".
 */
export function giftLinkUrl(webBaseUrl: string, token: string): string {
  return `${webBaseUrl.replace(/\/+$/, "")}/gift?openExternalBrowser=1#${token}`;
}

/** The gift token in a link's fragment ("#<token>"), or null. */
export function giftTokenFromHash(hash: string): string | null {
  const t = hash.replace(/^#/, "");
  return GiftTokenRequest.safeParse({ token: t }).success ? t : null;
}

/** The text put in LINE (or any app) with the link. Names neither the product nor the price. */
export function giftShareText(brandName: string, senderName: string, url: string): string {
  return `${senderName}さんから${brandName}のプレゼントが届いています。\n${url}`;
}

/** LINE's share screen (official URL scheme): the sender picks a friend or a group. */
export function lineShareUrl(text: string): string {
  return `https://line.me/R/share?text=${encodeURIComponent(text)}`;
}
