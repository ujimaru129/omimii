import type { OrderProvider, OrderState } from "./orders";

/**
 * Refund policy (ADR-0024), modelled on Kindle and DLsite and decided by the operator 2026-12-28:
 * - In principle no refunds after purchase (digital content; DLsite).
 * - Exception 1: a defect in the work that support cannot fix → refund, whenever it is found.
 * - Exception 2: an accidental purchase, asked within 7 days counting the purchase day (JST), when no
 *   file of the order was saved and less than 10% of its audio was played (Kindle).
 * - App Store / Google Play purchases: the store decides refunds; the operator cannot grant or refuse them.
 * - A refunded work cannot be played any more; saved files must be deleted (terms).
 *
 * `refundGuide` only gathers what the CMS shows support staff. Staff decide, and refund in the payment
 * provider's dashboard; the refund notification then closes access as before (ADR-0012).
 */

export const REFUND_WINDOW_DAYS = 7;
export const REFUND_MAX_PLAYED_RATIO = 0.1;

/** For the checkout's final confirmation (特定商取引法 12条の6), the file page and legal pages. */
export const REFUND_POLICY_SUMMARY =
  "デジタルコンテンツのため、購入後の返品・キャンセルは原則できません。作品の不具合でサポートでも解決できない場合と、購入日を含めて 7 日以内の誤購入（ファイルを保存しておらず、再生が 10% 未満のもの）は返金します。";
export const REFUND_FILE_NOTE = "ファイルを保存した作品は、誤って購入した場合の返金の対象外になります。";

const JST_OFFSET_MS = 9 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const jstDay = (d: Date) => Math.floor((d.getTime() + JST_OFFSET_MS) / DAY_MS);

/** 1 on the purchase day (JST), 2 the next day, … */
export function purchaseDayNumber(paidAt: Date, now: Date): number {
  return jstDay(now) - jstDay(paidAt) + 1;
}

/** The last moment of day 7 (23:59:59.999 JST) as an instant. */
export function refundDeadline(paidAt: Date): Date {
  return new Date((jstDay(paidAt) + REFUND_WINDOW_DAYS) * DAY_MS - JST_OFFSET_MS - 1);
}

export interface RefundFacts {
  provider: OrderProvider;
  state: OrderState;
  paidAt: string | null;
  /** file_downloads rows for this order (ADR-0023). */
  filesSaved: number;
  /** Sum over the order's tracks of the buyer's furthest saved position (capped at the length). */
  playedMs: number;
  /** Sum of the order's track lengths; 0 for a photobook-only order. */
  audioMs: number;
  hasPhotobook: boolean;
  /** A gift that its recipient has received (ADR-0032): no refund on request after that. */
  giftReceived?: boolean;
  /** A gift its buyer canceled before it was received (ADR-0032): refunded in full, whatever the window. */
  giftCanceled?: boolean;
  /** The buyer's other refunded / revoked orders (Kindle refuses frequent returns). */
  pastRefunds: number;
}

export type RefundReason = "not_paid" | "store" | "past_window" | "files_saved" | "played" | "gift_received";
export const REFUND_REASON_LABEL: Record<RefundReason, string> = {
  not_paid: "支払い済みの注文ではない",
  store: "ストア（App Store / Google Play）の購入は、ストアが返金を判断する",
  past_window: "購入日を含めて 7 日を過ぎている",
  files_saved: "ファイルを保存している",
  played: "再生が 10% 以上",
  gift_received: "プレゼントで、すでに相手が受け取っている（受け取り後は返金しない。ADR-0032）",
};

export interface RefundGuide {
  handledBy: "store" | "operator";
  /** 1 = purchase day (JST); null before payment. */
  day: number | null;
  deadline: string | null;
  filesSaved: number;
  /** null when the order has no audio. A guide only: the last saved position, not listening time. */
  playedRatio: number | null;
  /** Photobook viewing is not recorded; staff judge it from the buyer's request. */
  photobookViewingUnknown: boolean;
  pastRefunds: number;
  /** The accidental-purchase exception. Defects are refunded whatever this says. */
  accidental: "eligible" | "not_eligible";
  reasons: RefundReason[];
  /** A canceled gift still paid: refund it in full in Stripe; the review flag stays until the refund arrives. */
  giftRefundDue: boolean;
}

export function refundGuide(f: RefundFacts, now: Date): RefundGuide {
  const paid = f.state === "paid" && f.paidAt !== null;
  const paidAt = f.paidAt ? new Date(f.paidAt) : null;
  const day = paidAt ? purchaseDayNumber(paidAt, now) : null;
  const playedRatio = f.audioMs > 0 ? Math.min(1, f.playedMs / f.audioMs) : null;
  const reasons: RefundReason[] = [];
  if (!paid) reasons.push("not_paid");
  if (f.provider !== "stripe") reasons.push("store");
  if (day !== null && day > REFUND_WINDOW_DAYS) reasons.push("past_window");
  if (f.filesSaved > 0) reasons.push("files_saved");
  if (playedRatio !== null && playedRatio >= REFUND_MAX_PLAYED_RATIO) reasons.push("played");
  if (f.giftReceived) reasons.push("gift_received");
  return {
    handledBy: f.provider === "stripe" ? "operator" : "store",
    day,
    deadline: paidAt ? refundDeadline(paidAt).toISOString() : null,
    filesSaved: f.filesSaved,
    playedRatio,
    photobookViewingUnknown: f.hasPhotobook,
    pastRefunds: f.pastRefunds,
    accidental: reasons.length === 0 ? "eligible" : "not_eligible",
    reasons,
    giftRefundDue: f.provider === "stripe" && f.giftCanceled === true && (f.state === "paid" || f.state === "partially_refunded"),
  };
}
