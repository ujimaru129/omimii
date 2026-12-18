import { z } from "zod";

/**
 * Order e-mails (ADR-0033, FEATURE_EMAIL_NOTICES, default off).
 *
 * Service messages about the user's own orders only: a gift they sent was received or sent back
 * (ADR-0032) and goods they bought have shipped (ADR-0031 §7). Never advertising. Push goes first: an
 * e-mail goes only when there was no push for the same event or it failed. On unless the user turns
 * it off (Web: アカウント). Real delivery through a sending service is unverified (verification C57).
 */
export const EMAIL_NOTICE_KINDS = ["gift_claimed", "gift_returned", "shop_shipped"] as const;
export type EmailNoticeKind = (typeof EMAIL_NOTICE_KINDS)[number];
/** An e-mail that could not go out within this many hours of the event is dropped (old news). */
export const EMAIL_NOTICE_WINDOW_HOURS = 72;
export const EMAIL_NOTICE_MAX_ATTEMPTS = 3;
/** Users served per run (one e-mail each); the rest wait for the next run. */
export const EMAIL_NOTICE_BATCH = 50;

export const EmailSettings = z.object({
  /** Order e-mails on (the default) or off. */
  updates: z.boolean(),
  /** The account has an address to send to. */
  hasAddress: z.boolean(),
  /**
   * Some order e-mail can reach this user: the shop is on, or gifts are on and they have sent one. The app
   * shows its switch only then (it never mentions gifts, which are bought on the Web). Absent from older servers.
   */
  applies: z.boolean().default(false),
});
export type EmailSettings = z.infer<typeof EmailSettings>;

export const EmailSettingsUpdate = z.object({ updates: z.boolean() }).strict();
export type EmailSettingsUpdate = z.infer<typeof EmailSettingsUpdate>;

export interface EmailNoticeItem {
  kind: EmailNoticeKind;
  /** orders.id (gifts) or shop_orders.id (goods). */
  refId: string;
  /** Product or item title; may be empty. */
  title: string;
}

export interface EmailContent {
  subject: string;
  text: string;
}

export interface EmailContentOptions {
  brandName: string;
  /** Origin of the Web storefront, e.g. https://example.com (no trailing slash needed). */
  webBaseUrl: string;
}

/** Titles come from the catalogue: one line, no control characters, bounded. */
function cleanTitle(title: string): string {
  // eslint-disable-next-line no-control-regex
  const t = title.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim();
  return t.length > 80 ? `${t.slice(0, 79)}…` : t;
}

function line(item: EmailNoticeItem, base: string): string {
  const title = cleanTitle(item.title);
  const name = title ? `「${title}」` : "";
  switch (item.kind) {
    case "gift_claimed":
      return `・贈ったプレゼント${name}が受け取られました\n  ${base}/gifts/${item.refId}`;
    case "gift_returned":
      return `・贈ったプレゼント${name}が戻ってきました（相手がすでに持っていました）。ご自分のライブラリに入れるか、取り消すかを選べます\n  ${base}/gifts/${item.refId}`;
    case "shop_shipped":
      return `・ご注文の商品${name}を発送しました\n  ${base}/shop/orders/${item.refId}`;
  }
}

function subjectFor(items: EmailNoticeItem[]): string {
  const kinds = new Set(items.map((i) => i.kind));
  if (kinds.size === 1) {
    const [k] = kinds;
    if (k === "shop_shipped") return "ご注文の商品を発送しました";
    if (k === "gift_claimed") return "プレゼントが受け取られました";
    return "プレゼントが戻ってきました";
  }
  if (!kinds.has("shop_shipped")) return "プレゼントのお知らせ";
  return "ご注文のお知らせ";
}

/**
 * One e-mail per user per run. Plain text only: no tracking, no images, nothing but the user's own
 * orders. The recipient's address and name are never part of the content.
 */
export function emailNoticeContent(items: EmailNoticeItem[], opts: EmailContentOptions): EmailContent {
  if (items.length === 0) throw new Error("no items");
  const base = opts.webBaseUrl.replace(/\/+$/, "");
  const brand = cleanTitle(opts.brandName);
  const text = [
    `${brand} をご利用いただきありがとうございます。`,
    "",
    ...items.map((i) => line(i, base)),
    "",
    "――",
    "このメールは送信専用です。返信には対応していません。",
    `お問い合わせ：${base}/legal/contact`,
    `ご注文のお知らせメールは止められます：${base}/account`,
    "",
    brand,
    "",
  ].join("\n");
  return { subject: `【${brand}】${subjectFor(items)}`, text };
}
