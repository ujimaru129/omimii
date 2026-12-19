import { z } from "zod";
import { type Cell, csvText } from "./csv";

/**
 * Sales dashboard (SPEC 管理画面「ダッシュボード」: 日次売上・件数・試聴→購入率・返金・処理失敗・
 * 作品別／キャスト別) and the anonymous product-interaction counts behind the funnel.
 * Sales, refunds and follows come from server-confirmed records only; clients send nothing but
 * the interaction events below, which are stored as daily totals without any identifier.
 */
export const AnalyticsEventName = z.enum(["view_product", "preview_start", "preview_complete", "checkout_start", "play_start", "play_complete"]);
export type AnalyticsEventName = z.infer<typeof AnalyticsEventName>;
export const AnalyticsPlatform = z.enum(["ios", "android", "web"]);
export type AnalyticsPlatform = z.infer<typeof AnalyticsPlatform>;

export const AnalyticsEvent = z.union([
  z.object({ name: z.enum(["view_product", "preview_start", "preview_complete", "checkout_start"]), productId: z.uuid() }).strict(),
  z.object({ name: z.enum(["play_start", "play_complete"]), trackId: z.uuid() }).strict(),
]);
export type AnalyticsEvent = z.infer<typeof AnalyticsEvent>;
export const AnalyticsBatch = z.object({ platform: AnalyticsPlatform, events: z.array(AnalyticsEvent).min(1).max(20) }).strict();
export type AnalyticsBatch = z.infer<typeof AnalyticsBatch>;

const DAY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
export const SALES_MAX_DAYS = 366;
export const SalesQuery = z
  .object({ from: z.string().regex(DAY), to: z.string().regex(DAY), castId: z.uuid().optional() })
  .refine((q) => q.from <= q.to, { message: "from must not be after to" })
  .refine((q) => daysBetween(q.from, q.to) < SALES_MAX_DAYS, { message: "range too long" });
export type SalesQuery = z.infer<typeof SalesQuery>;

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
/** Today in Japan (the business day), as YYYY-MM-DD. */
export function jstToday(now = new Date()): string {
  return new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);
}

export type SalesPreset = "7d" | "30d" | "90d" | "thisMonth" | "lastMonth";
export const SALES_PRESET_LABEL: Record<SalesPreset, string> = { "7d": "直近7日", "30d": "直近30日", "90d": "直近90日", thisMonth: "今月", lastMonth: "先月" };
export function presetRange(p: SalesPreset, today: string): { from: string; to: string } {
  const month = today.slice(0, 7);
  switch (p) {
    case "7d": return { from: addDays(today, -6), to: today };
    case "30d": return { from: addDays(today, -29), to: today };
    case "90d": return { from: addDays(today, -89), to: today };
    case "thisMonth": return { from: `${month}-01`, to: today };
    case "lastMonth": {
      const first = new Date(Date.parse(`${month}-01T00:00:00Z`) - 86_400_000).toISOString().slice(0, 7);
      return { from: `${first}-01`, to: addDays(`${month}-01`, -1) };
    }
  }
}

export interface SalesFunnel {
  views: number;
  previewStarts: number;
  previewCompletes: number;
  checkoutStarts: number;
  /**
   * Server-confirmed purchases (paid in the period, refunded later or not), yen orders only. Download cards are
   * left out of the funnel (bought at a shop or event, not after viewing / previewing); they stay in the totals.
   */
  purchases: number;
}

/** First day (JST, YYYY-MM-DD) each funnel step was ever recorded in the environment; null = never recorded. */
export type SalesFunnelSince = Record<"views" | "previewStarts" | "previewCompletes" | "checkoutStarts", string | null>;

export interface SalesTotals {
  /** Sales (税込, JPY) of orders paid in the period. */
  gross: number;
  orders: number;
  /** Refunds and revocations made in the period (amount of the refunded orders). */
  refunds: number;
  refundAmount: number;
  /** gross − refundAmount. Not accounting revenue: store fees and tax are not deducted here. */
  netOfRefunds: number;
  buyers: number;
  /** Orders paid in another currency (not in the yen totals; listed for review). */
  otherCurrencyOrders: number;
  /** Store orders whose price has not arrived yet (counted as orders, 0 yen until the webhook). */
  unknownAmountOrders: number;
}

export interface SalesDay {
  day: string;
  gross: number;
  orders: number;
  refundAmount: number;
  previewStarts: number;
}

export interface SalesProductRow {
  productId: string;
  title: string;
  castName: string;
  kind: string;
  gross: number;
  orders: number;
  refundAmount: number;
  refunds: number;
  funnel: SalesFunnel;
}

export interface SalesCastRow {
  castId: string;
  name: string;
  gross: number;
  orders: number;
  refundAmount: number;
  refunds: number;
  newFollows: number;
  previewStarts: number;
}

export interface SalesReport {
  environment: "sandbox" | "production";
  from: string;
  to: string;
  castId: string | null;
  totals: SalesTotals;
  funnel: SalesFunnel;
  funnelSince: SalesFunnelSince;
  daily: SalesDay[];
  byProvider: { provider: "apple" | "google" | "stripe" | "card"; gross: number; orders: number }[];
  byProduct: SalesProductRow[];
  byCast: SalesCastRow[];
  /** Things that block or delay money: same counts as the orders console. */
  ops: { needsReview: number; deadEvents: number; failedJobs: number; plays: number };
}

/** "12.3%" or "—" when there is nothing to divide by. */
export function rateText(n: number, d: number): string {
  if (!d) return "—";
  return `${(Math.round((n / d) * 1000) / 10).toFixed(1)}%`;
}

export interface SalesCsvRow {
  day: string;
  kind: "sale" | "refund";
  orderId: string;
  productTitle: string;
  castName: string;
  provider: string;
  amount: number | null;
  currency: string;
  state: string;
  /** 1 for an order; the cards of a download card sale record. */
  quantity?: number;
}
export const SALES_CSV_HEADER = ["日付(日本時間)", "種別", "注文ID", "作品", "キャスト", "決済", "金額", "通貨", "現在の状態", "数量"] as const;
const PROVIDER_NAME: Record<string, string> = { apple: "App Store", google: "Google Play", stripe: "Web（Stripe）", card: "ダウンロードカード" };
const STATE_NAME: Record<string, string> = { card_sale: "カードの販売（記録）", card_return: "カードの返品（記録）" };

/** Order-level sales and refunds for a period. No buyer data (e-mail, user id) on purpose. */
export function salesCsv(rows: SalesCsvRow[]): string {
  const out: Cell[][] = [[...SALES_CSV_HEADER]];
  for (const r of rows) {
    out.push([r.day, r.kind === "sale" ? "売上" : "返金", r.orderId, r.productTitle, r.castName, PROVIDER_NAME[r.provider] ?? r.provider,
      r.amount == null ? null : r.kind === "refund" ? -r.amount : r.amount, r.currency, STATE_NAME[r.state] ?? r.state, r.quantity ?? 1]);
  }
  return csvText(out);
}
