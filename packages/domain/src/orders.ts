import { z } from "zod";
import type { RefundGuide } from "./refund";

/**
 * Support / finance tools for orders, refunds and the webhook inbox (Phase1 sprint 4).
 * Refunds are issued in App Store Connect / Google Play / the Stripe dashboard; their webhooks
 * revoke access. These tools look things up, resolve flagged orders and retry stuck events.
 */
export const OrderState = z.enum(["created", "pending", "paid", "failed", "canceled", "refunded", "partially_refunded", "revoked"]);
export type OrderState = z.infer<typeof OrderState>;
export const OrderProvider = z.enum(["apple", "google", "stripe", "card"]);
export type OrderProvider = z.infer<typeof OrderProvider>;

export const AdminOrderQuery = z.object({
  /** Order id, user id, app support ID, e-mail (prefix), store transaction id, payment intent or checkout session id. */
  q: z.string().trim().max(200).optional(),
  state: OrderState.optional(),
  provider: OrderProvider.optional(),
  /** "1": only orders flagged for review. */
  review: z.enum(["1"]).optional(),
  cursor: z.string().max(200).optional(),
});

export const AdminOrderReview = z.object({
  decision: z.enum(["keep", "revoke"]),
  note: z.string().trim().min(5).max(1000),
}).strict();
export type AdminOrderReview = z.infer<typeof AdminOrderReview>;

export const BillingEventProvider = z.enum(["revenuecat", "stripe"]);
export const AdminEventRequeue = z.object({ provider: BillingEventProvider, eventId: z.string().min(1).max(200) }).strict();
export const AdminEventQuery = z.object({ status: z.enum(["attention", "dead", "retry", "support"]).default("attention") });

export interface AdminOrderSummary {
  id: string;
  state: OrderState;
  provider: OrderProvider;
  productId: string;
  productTitle: string;
  castName: string;
  amount: number | null;
  currency: string;
  userId: string | null;
  /** null once the account was deleted (order kept de-identified). */
  userEmail: string | null;
  needsReview: boolean;
  reviewNote: string | null;
  recheckPending: boolean;
  createdAt: string;
  paidAt: string | null;
  refundedAt: string | null;
}

export interface AdminBillingEvent {
  provider: "revenuecat" | "stripe";
  environment: "sandbox" | "production";
  eventId: string;
  eventType: string;
  eventAt: string | null;
  status: "received" | "processing" | "done" | "retry" | "dead";
  attempts: number;
  nextAttemptAt: string;
  /** Error for retry/dead; processing note for done (e.g. "granted", "rejected: unknown_sku"). */
  note: string | null;
  orderId: string | null;
  receivedAt: string;
  processedAt: string | null;
}

export interface AdminOrderDetail extends AdminOrderSummary {
  environment: "sandbox" | "production";
  externalTxId: string | null;
  providerSessionId: string | null;
  updatedAt: string;
  reviewedAt: string | null;
  reviewedByEmail: string | null;
  recheckRequestedAt: string | null;
  recheckedAt: string | null;
  recheckNote: string | null;
  /** Tracks this order granted (composition snapshot) and whether access from THIS order is active. */
  items: { trackId: string; title: string; grantedAt: string | null; revokedAt: string | null; revokedReason: string | null; alsoOwnedElsewhere: boolean }[];
  activeLicenses: number;
  /** Photobook orders: the purchase code marked into the buyer's copies (ADR-0021). */
  photobookMark: { code: string; state: "queued" | "ready" | "failed" | "purged"; copies: number } | null;
  /**
   * Gifts (ADR-0032): the payer is the buyer; the order's user is whoever received it (null until then).
   * A refund goes to the buyer's card. The state is GiftState (gifts.ts).
   */
  gift: { buyerEmail: string | null; state: string; claimedAt: string | null; canceledAt: string | null; expiresAt: string | null } | null;
  /** What support staff need for the refund policy (ADR-0024). Staff decide; the refund is made at the provider. */
  refundGuide: RefundGuide;
  events: AdminBillingEvent[];
}

export interface AdminOrderPage {
  items: AdminOrderSummary[];
  nextCursor: string | null;
}

export interface AdminBillingAttention {
  deadEvents: number;
  retryEvents: number;
  supportEvents: number;
  needsReview: number;
  staleCheckouts: number;
}

export const ORDER_STATE_LABEL: Record<OrderState, string> = {
  created: "作成",
  pending: "支払い待ち",
  paid: "支払い済み",
  failed: "失敗",
  canceled: "キャンセル",
  refunded: "返金済み",
  partially_refunded: "一部返金",
  revoked: "取消（権利停止）",
};
export const ORDER_PROVIDER_LABEL: Record<OrderProvider | "revenuecat", string> = { apple: "App Store", google: "Google Play", stripe: "Web（Stripe）", card: "ダウンロードカード", revenuecat: "RevenueCat" };
export const EVENT_STATUS_LABEL: Record<AdminBillingEvent["status"], string> = {
  received: "受信",
  processing: "処理中",
  done: "処理済み",
  retry: "再試行待ち",
  dead: "停止（要対応）",
};

/** Plain-Japanese explanation of an inbox note for support staff. */
export function billingNoteText(note: string | null): string {
  if (!note) return "";
  const n = note.trim();
  const fixed: Record<string, string> = {
    granted: "購入を確認して権利を付与",
    already_paid: "付与済み（重複通知）",
    ignored_terminal: "返金・取消済みの注文のため無視（復活させない）",
    ownership_conflict: "別アカウントで購入済みの取引。要確認",
    amount_mismatch: "金額が一致しない。要確認",
    refunded: "全額返金。権利を停止",
    revoked: "取消。権利を停止",
    partial_flagged: "一部返金。権利は残したまま要確認",
    already_terminal: "返金・取消済み（重複通知）",
    pending: "支払い待ち（コンビニ等）",
    canceled: "決済画面が期限切れ。キャンセル",
    failed: "決済失敗",
    transfer_needs_support: "ストア購入の別アカウントへの移行。自動では移さない（サポート対応）",
    "transaction not confirmed by provider": "RevenueCat でまだ取引を確認できない（自動で再試行）",
    "refund before purchase recorded": "購入より先に返金通知が届いた（自動で再試行）",
    "dispute before purchase recorded": "購入より先にチャージバック通知が届いた（自動で再試行）",
    "session not paid yet": "Stripe 側で未入金（自動で再試行）",
    "environment mismatch; ignored": "サンドボックス／本番の取り違え。無視",
  };
  if (fixed[n]) return fixed[n];
  if (n.startsWith("rejected:")) {
    const why = n.slice(9).trim();
    const map: Record<string, string> = {
      unknown_sku: "登録されていない商品 ID",
      unknown_user: "存在しないユーザー",
      environment_mismatch: "環境の不一致",
      "session without our metadata": "当サービスが作っていない決済",
      currency: "円以外の通貨",
      "unknown order": "注文が見つからない",
      "user mismatch": "購入者が一致しない",
    };
    return `受け付けず：${map[why] ?? why}（要確認）`;
  }
  if (n.startsWith("ignored_")) return `対象外の状態のため無視（${n.slice(8)}）`;
  return n;
}

const CURSOR = /^(\d{4}-\d\d-\d\dT[\d:.]+Z)_([0-9a-f-]{36})$/;
export const orderCursor = (createdAt: string, id: string) => `${createdAt}_${id}`;
export function parseOrderCursor(c: string | undefined): { createdAt: string; id: string } | null {
  const m = c ? CURSOR.exec(c) : null;
  return m?.[1] && m[2] ? { createdAt: m[1], id: m[2] } : null;
}
