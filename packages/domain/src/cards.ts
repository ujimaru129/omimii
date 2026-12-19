import { z } from "zod";
import { GiftProduct } from "./gifts";
import { utf8 } from "./encoding";

/**
 * Download cards (ADR-0040). A card carries a 16-character code (Crockford base32, 80 bits), derived from
 * CARD_CODE_SECRET, the batch and the serial; the database keeps only its SHA-256. Redeemed on the Web only:
 * the app never asks for a code (App Store 3.1.1).
 */
export const CARD_CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CARD_CODE_LENGTH = 16;
export const CARD_BATCH_MAX = 5000;
export const CARD_DEFAULT_EXPIRY_DAYS = 180;

/** Upper case, no spaces or hyphens; the letters people mistake for digits read as those digits. Null when malformed. */
export function normalizeCardCode(input: string): string | null {
  const s = input
    .normalize("NFKC")
    .toUpperCase()
    .replace(/[\s\-‐‑‒–—―ー_]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (s.length !== CARD_CODE_LENGTH) return null;
  for (const ch of s) if (!CARD_CODE_ALPHABET.includes(ch)) return null;
  return s;
}

/** XXXX-XXXX-XXXX-XXXX, as printed. */
export function formatCardCode(code: string): string {
  return code.match(/.{1,4}/g)?.join("-") ?? code;
}

/** The printed card number (not secret): batch reference and serial, e.g. K7Q2M9-0042. */
export function cardNumber(batchRef: string, serial: number): string {
  return `${batchRef}-${String(serial).padStart(4, "0")}`;
}

/** Parses a card number typed by support ("k7q2m9 42", "K7Q2M9-0042"). */
export function parseCardNumber(input: string): { ref: string; serial: number } | null {
  const s = input.normalize("NFKC").toUpperCase().trim();
  const m = /^([0-9A-Z]{6})[\s-]*0*(\d{1,4})$/.exec(s);
  if (!m) return null;
  const [, rawRef = "", rawSerial = ""] = m;
  const ref = rawRef.replace(/O/g, "0").replace(/[IL]/g, "1");
  const serial = Number(rawSerial);
  if (serial < 1 || [...ref].some((c) => !CARD_CODE_ALPHABET.includes(c))) return null;
  return { ref, serial };
}

function base32(bytes: Uint8Array, chars: number): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < chars) {
      out += CARD_CODE_ALPHABET[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  return out;
}

/** The code of card `serial` in batch `batchId`. Server only (the secret never leaves it). */
export async function deriveCardCode(secret: Uint8Array, batchId: string, serial: number): Promise<string> {
  if (secret.length < 32) throw new Error("card code secret must be >= 32 bytes");
  if (!Number.isInteger(serial) || serial < 1) throw new Error("invalid card serial");
  const key = await crypto.subtle.importKey("raw", secret as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8.encode(`card-code:v1:${batchId.toLowerCase()}:${serial}`) as BufferSource));
  return base32(sig.subarray(0, 10), CARD_CODE_LENGTH);
}

/** What the database stores and looks up: SHA-256 (hex) of the normalized code. */
export async function cardCodeHash(code: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", utf8.encode(code) as BufferSource));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** The QR link: the code rides in the fragment, so it never reaches a server log or a Referer. */
export function cardRedeemUrl(webBaseUrl: string, code: string): string {
  return `${cardRedeemPageUrl(webBaseUrl)}#${formatCardCode(code)}`;
}

/** The redeem page itself: the same on every card, printed as text and as the shared QR code. */
export function cardRedeemPageUrl(webBaseUrl: string): string {
  return `${webBaseUrl.replace(/\/+$/, "")}/redeem`;
}

// ----------------------------------------------------------------------------- public API
export const CardCodeRequest = z.object({ code: z.string().min(1).max(64) }).strict();

export const CardState = z.enum(["ready", "already_owned", "redeemed_by_you", "used", "void", "expired", "not_available", "not_found"]);
export type CardState = z.infer<typeof CardState>;

export const CardCheckResponse = z.object({
  state: CardState,
  product: GiftProduct.nullable(),
  expiresAt: z.string().nullable(),
});
export type CardCheckResponse = z.infer<typeof CardCheckResponse>;

export const CardRedeemOutcome = z.enum(["redeemed", "redeemed_by_you", "already_owned", "used", "void", "expired", "not_available", "not_found"]);
export type CardRedeemOutcome = z.infer<typeof CardRedeemOutcome>;
export const CardRedeemResponse = z.object({ outcome: CardRedeemOutcome, product: GiftProduct.nullable() });
export type CardRedeemResponse = z.infer<typeof CardRedeemResponse>;

export const CARD_STATE_TEXT: Record<CardState, string> = {
  ready: "このカードで受け取れます。",
  already_owned: "この作品はもうお持ちです。カードは使われていないので、ほかの方に譲れます。",
  redeemed_by_you: "このカードはあなたが受け取り済みです。ライブラリでご覧いただけます。",
  used: "ほかのアカウントで受け取り済みのカードです。お心当たりがない場合はお問い合わせください。",
  void: "このカードは使えなくなっています。お心当たりがない場合はお問い合わせください。",
  expired: "期限を過ぎたため、このカードでは受け取れません。",
  not_available: "この作品はまだ受け取れません。公開をお待ちください。",
  not_found: "シリアルコードに間違いがないか確かめてください。英字の O と数字の 0、I と 1 は、どちらで入れても大丈夫です。",
};

// ----------------------------------------------------------------------------- admin
const reason = z.string().trim().min(5).max(300);
export const AdminCardBatchCreate = z.object({
  productId: z.uuid(),
  label: z.string().trim().min(1).max(60),
  quantity: z.int().min(1).max(CARD_BATCH_MAX),
  unitPriceJpy: z.int().min(0).max(1_000_000),
  expiresAt: z.iso.datetime({ offset: true }).nullable(),
}).strict();
export const AdminCardReason = z.object({ reason }).strict();

export type AdminCardStateName = "active" | "redeemed" | "voided" | "revoked";

export interface AdminCardBatch {
  id: string;
  ref: string;
  label: string;
  productId: string;
  productTitle: string;
  productKind: string;
  quantity: number;
  unitPriceJpy: number;
  expiresAt: string | null;
  createdAt: string;
  createdByEmail: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  redeemed: number;
  voided: number;
  revoked: number;
  /** Cards sold (sales minus returns) and the yen received for them, tax included. */
  sold: number;
  soldAmount: number;
  /**
   * Cards a sale can be recorded against (admin_record_card_sale): issued minus the cards voided one by one before
   * any void of the whole batch. Cards left to sell = sellable − sold; none once the batch is voided or expired.
   */
  sellable: number;
}


// ------------------------------------------------------------------------- card sales (ADR-0040 §15)
export const CardSaleKind = z.enum(["sale", "return"]);
export type CardSaleKind = z.infer<typeof CardSaleKind>;
export const CardSaleChannel = z.enum(["direct", "shop"]);
export type CardSaleChannel = z.infer<typeof CardSaleChannel>;
export const CARD_SALE_KIND_LABEL: Record<CardSaleKind, string> = { sale: "販売", return: "返品" };
export const CARD_SALE_CHANNEL_LABEL: Record<CardSaleChannel, string> = { direct: "手売り・自社通販", shop: "お店（卸・委託）" };

const plain = (max: number) => z.string().trim().max(max).regex(/^[^\p{Cc}]*$/u, "control characters are not allowed");
export const AdminCardSaleCreate = z.object({
  kind: CardSaleKind,
  channel: CardSaleChannel,
  /** The day the cards actually sold (or came back), in Japan: kept for the record. */
  soldOn: z.iso.date(),
  /**
   * The day the record counts (計上日): royalties, the sales screen and the shop summary use its month. A shop's
   * statement may come late, so this is the day it is recorded and the statement issued. Absent = today in Japan.
   */
  bookedOn: z.iso.date().nullable().optional(),
  quantity: z.int().min(1).max(CARD_BATCH_MAX),
  /** Yen the operator receives per card, tax included (the shop's price minus its share, for a shop). */
  unitAmountJpy: z.int().min(0).max(1_000_000),
  counterparty: plain(80).nullable().optional(),
  note: plain(200).nullable().optional(),
  /** Royalty rate for this record only (a shop on another wholesale price); null = the talent's card rate. */
  royaltyBps: z.int().min(0).max(10000).nullable().optional(),
}).strict();
export type AdminCardSaleCreate = z.infer<typeof AdminCardSaleCreate>;

export interface AdminCardSale {
  id: string;
  batchId: string;
  kind: CardSaleKind;
  channel: CardSaleChannel;
  soldOn: string;
  /** The day it counts (計上日). */
  bookedOn: string;
  quantity: number;
  unitAmountJpy: number;
  /** quantity × unitAmountJpy, negative for a return. */
  amount: number;
  counterparty: string | null;
  note: string | null;
  /** The rate set on this record; null = the talent's card rate. */
  royaltyBps: number | null;
  createdAt: string;
  createdByEmail: string | null;
  /** In a closed royalty month: cannot be deleted (record a return instead). */
  locked: boolean;
}

/** A talent's rates for download cards (the royalty screen). Card royalties are on the list price (ADR-0040 §15). */
export interface CardRoyaltyRate {
  castId: string;
  name: string;
  agencyName: string | null;
  contractId: string;
  /** The contract's rate (apps and the Web). */
  royaltyBps: number | null;
  /** The rate for cards; null = royaltyBps. */
  cardRoyaltyBps: number | null;
}
export const CardRoyaltyRateUpdate = z.object({
  castId: z.uuid(),
  cardRoyaltyBps: z.int().min(0).max(10000).nullable(),
}).strict();

/** Card sales of a month (or of all time), per channel, shop or event, and batch: what to settle with each shop. */
export interface AdminCardSalesSummaryRow {
  channel: CardSaleChannel;
  /** The shop or event name as recorded (trimmed, NFKC), or null when none was given. */
  counterparty: string | null;
  batchId: string;
  batchRef: string;
  batchLabel: string;
  productTitle: string;
  sold: number;
  returned: number;
  /** sold − returned. */
  net: number;
  /** Yen received, tax included: sales minus returns. */
  amount: number;
}

export interface AdminCardSalesSummary {
  /** YYYY-MM, or "all". */
  month: string;
  /** Months that have records, newest first. */
  months: string[];
  rows: AdminCardSalesSummaryRow[];
  total: { sold: number; returned: number; net: number; amount: number };
}

export interface AdminCard {
  id: string;
  number: string;
  batchId: string;
  batchLabel: string;
  /** The lot number printed on the cards and used in the lot list (e.g. CX843F). */
  batchRef: string;
  productTitle: string;
  state: AdminCardStateName;
  /** Batch voided or expired while the card itself is still unused. */
  usable: boolean;
  /** The lot's expiry (null: no expiry) and whether it has passed; when the whole lot was voided. */
  expiresAt: string | null;
  expired: boolean;
  batchVoidedAt: string | null;
  redeemedAt: string | null;
  redeemedByEmail: string | null;
  orderId: string | null;
  voidedAt: string | null;
  voidReason: string | null;
}
