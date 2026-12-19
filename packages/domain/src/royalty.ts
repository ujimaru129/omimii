import { type Cell, csvText } from "./csv";
import { z } from "zod";
import type { BillingEnvironment } from "./config";
import type { PayoutMonthCoverage } from "./payouts";

/**
 * Monthly royalty statements (operator back office). Amounts are integers in yen except royalty,
 * which is exact in 1/10000 yen (`…E4` = base × rate_bps) until the per-talent monthly total is
 * rounded down once. All formulas shown in the CMS and written to CSV come from this file so the
 * screen, the export and the tests agree.
 */

export const RoyaltyBase = z.enum(["net", "gross"]);
export type RoyaltyBase = z.infer<typeof RoyaltyBase>;
export const ROYALTY_BASE_LABEL: Record<RoyaltyBase, string> = { net: "純売上（税抜・手数料控除後）", gross: "税抜売上（手数料控除前）" };

export type RoyaltyReview = "currency" | "no_amount" | "no_contract" | "no_rate" | "partial_refund" | "negative";
export const ROYALTY_REVIEW_LABEL: Record<RoyaltyReview, string> = {
  currency: "円以外の通貨（集計対象外）",
  no_amount: "金額が未確定（ストアの購入通知が未着。0 円で計算）",
  no_contract: "販売時点の契約がない",
  no_rate: "契約に料率がない",
  partial_refund: "一部返金（自動控除なし・要確認）",
  negative: "返金が売上を上回る（翌月に繰越）",
};

export type Provider = "apple" | "google" | "stripe" | "card";

/** Fee from the provider's payout report (actual) or from the estimate rate in the settings. */
export type FeeSource = "actual" | "estimate";
export const FEE_SOURCE_LABEL: Record<FeeSource, string> = { actual: "実額", estimate: "概算" };

/** Manual correction, or the negative balance of a closed month carried into the next (ADR-0017). */
export interface RoyaltyAdjustment {
  id: string;
  month: string;
  castId: string;
  agencyId: string | null;
  /** Yen, signed; added to the talent's royalty before rounding and withholding. */
  amount: number;
  kind: "manual" | "carry";
  reason: string;
  sourceMonth: string | null;
  createdAt: string;
  createdByEmail: string | null;
}
export const PROVIDER_LABEL: Record<Provider, string> = { apple: "App Store", google: "Google Play", stripe: "Web（Stripe）", card: "ダウンロードカード" };

export interface SettlementSettings {
  taxRateBps: number;
  feeBps: Record<Provider, number>;
  withholdingBps: number;
  withholdingHighBps: number;
  withholdingThreshold: number;
}

const bps = z.int().min(0).max(10000);
export const AdminSettlementSettings = z.object({
  taxRateBps: z.int().min(0).max(5000),
  feeBps: z.object({ apple: bps, google: bps, stripe: bps, card: bps }).strict(),
  withholdingBps: bps,
  withholdingHighBps: bps,
  withholdingThreshold: z.int().min(0).max(100_000_000),
}).strict();

const contactName = z.string().trim().min(1).max(100).nullable();
const contactEmail = z.email().max(254).nullable();
export const AdminContact = z.object({ contactName, contactEmail }).strict();
export const AdminAgencyCreate = z.object({ name: z.string().trim().min(1).max(120), contactName: contactName.optional(), contactEmail: contactEmail.optional() }).strict();
export const AdminAgencyUpdate = z.object({ name: z.string().trim().min(1).max(120).optional(), contactName: contactName.optional(), contactEmail: contactEmail.optional() }).strict();

export const MonthParam = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const AdminRoyaltyClose = z.object({ month: MonthParam }).strict();

/** One sale (+) or refund (−) as computed by royalty_events() in SQL. */
export interface RoyaltyEvent {
  orderId: string;
  kind: "sale" | "refund";
  naturalMonth: string; // YYYY-MM
  castId: string;
  productId: string;
  provider: Provider;
  contractId: string | null;
  agencyId: string | null;
  gross: number;
  tax: number;
  fee: number;
  feeSource: FeeSource;
  net: number;
  base: number;
  rateBps: number;
  royaltyBase: RoyaltyBase;
  royaltyMonths: number | null;
  periodStart: string | null;
  periodEnd: string | null;
  inPeriod: boolean;
  royaltyE4: number;
  withholding: boolean;
  review: RoyaltyReview | null;
}

export interface RoyaltyLine {
  key: string;
  /** Sales and refunds are separate lines so a refund reads as a deduction, not as a smaller sale. */
  kind: "sale" | "refund";
  productId: string;
  productTitle: string;
  provider: Provider;
  feeSource: FeeSource;
  contractId: string | null;
  rateBps: number;
  royaltyBase: RoyaltyBase;
  royaltyMonths: number | null;
  periodStart: string | null;
  periodEnd: string | null;
  inPeriod: boolean;
  sales: number;
  refunds: number;
  /** Events counted here although they belong to an earlier (closed) month. */
  carried: number;
  gross: number;
  tax: number;
  fee: number;
  net: number;
  base: number;
  royaltyE4: number;
  review: RoyaltyReview[];
}

export interface RoyaltyPayee {
  kind: "agency" | "cast";
  id: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
}

export interface RoyaltyCastRow {
  key: string;
  castId: string;
  castName: string;
  castSlug: string;
  agencyId: string | null;
  agencyName: string | null;
  payee: RoyaltyPayee;
  lines: RoyaltyLine[];
  adjustments: RoyaltyAdjustment[];
  sales: number;
  refunds: number;
  gross: number;
  tax: number;
  fee: number;
  net: number;
  base: number;
  royaltyE4: number;
  /** Sum of adjustments in yen. */
  adjustment: number;
  /** royaltyE4 + adjustments rounded once (down; toward zero when negative). */
  royalty: number;
  withholding: boolean;
  withholdingAmount: number;
  /** Never negative: a negative royalty is not paid but carried into the next month. */
  payment: number;
  /** Negative royalty carried into the next month (0 or less). */
  carryOut: number;
  review: RoyaltyReview[];
}

export interface RoyaltyTotals {
  sales: number;
  refunds: number;
  gross: number;
  tax: number;
  fee: number;
  net: number;
  adjustment: number;
  royalty: number;
  withholdingAmount: number;
  payment: number;
  carryOut: number;
}

export interface RoyaltyStatement {
  month: string;
  environment: BillingEnvironment;
  state: "open" | "closed";
  closedAt: string | null;
  closedByEmail: string | null;
  firstOpenMonth: string;
  /** Why this month cannot be closed now (null = can close). */
  closeBlocked: "closed" | "not_next" | "not_ended" | null;
  settings: SettlementSettings;
  casts: RoyaltyCastRow[];
  totals: RoyaltyTotals;
  /** Adjustments can be added or removed (open month at or after the first open month). */
  canAdjust: boolean;
  /** How many sales of this statement use the actual fee from a payout report. */
  coverage: PayoutMonthCoverage[];
  /** Unresolved payout report issues in this environment (all months). */
  payoutIssues: number;
}

export interface RoyaltyMonthSummary {
  month: string;
  state: "open" | "closed";
  closedAt: string | null;
}

export interface AdminPayee {
  kind: "agency" | "cast";
  id: string;
  name: string;
  /** Cast slug, or null for agencies. */
  slug: string | null;
  contactName: string | null;
  contactEmail: string | null;
  /** Talents whose current contract names this agency (agencies only), or the agency of a cast. */
  casts: { id: string; name: string }[];
  /** Agency of the cast's current contract (casts only). */
  agencyId: string | null;
  agencyName: string | null;
  contract: { rateBps: number | null; royaltyMonths: number | null; royaltyBase: RoyaltyBase; withholding: boolean; active: boolean } | null;
}

export interface AdminAgency {
  id: string;
  name: string;
  contactName: string | null;
  contactEmail: string | null;
}

// --------------------------------------------------------------------------------- arithmetic
/** Rounds 1/10000-yen amounts to yen once: down for payments, toward zero for net deductions. */
export const roundRoyalty = (e4: number) => (e4 >= 0 ? Math.floor(e4 / 10000) : -Math.floor(-e4 / 10000));

/** Withholding for individuals: rate up to the threshold per payment, high rate above it, yen floor each. */
export function withholdingTax(amount: number, s: Pick<SettlementSettings, "withholdingBps" | "withholdingHighBps" | "withholdingThreshold">): number {
  if (amount <= 0) return 0;
  const low = Math.min(amount, s.withholdingThreshold);
  const high = Math.max(amount - s.withholdingThreshold, 0);
  return Math.floor((low * s.withholdingBps) / 10000) + Math.floor((high * s.withholdingHighBps) / 10000);
}

export const emptyTotals = (): RoyaltyTotals => ({ sales: 0, refunds: 0, gross: 0, tax: 0, fee: 0, net: 0, adjustment: 0, royalty: 0, withholdingAmount: 0, payment: 0, carryOut: 0 });

export function sumTotals(rows: RoyaltyCastRow[]): RoyaltyTotals {
  const t = emptyTotals();
  for (const r of rows) {
    t.sales += r.sales;
    t.refunds += r.refunds;
    t.gross += r.gross;
    t.tax += r.tax;
    t.fee += r.fee;
    t.net += r.net;
    t.adjustment += r.adjustment;
    t.royalty += r.royalty;
    t.withholdingAmount += r.withholdingAmount;
    t.payment += r.payment;
    t.carryOut += r.carryOut;
  }
  return t;
}

export interface StatementNames {
  casts: Map<string, { name: string; slug: string; contactName: string | null; contactEmail: string | null }>;
  agencies: Map<string, { name: string; contactName: string | null; contactEmail: string | null }>;
  products: Map<string, string>;
}

/** Groups events into talent rows and product lines, then rounds and withholds per talent. */
export function buildRoyaltyRows(
  month: string, events: RoyaltyEvent[], names: StatementNames, settings: SettlementSettings, adjustments: RoyaltyAdjustment[] = [],
): RoyaltyCastRow[] {
  const rows = new Map<string, RoyaltyCastRow>();
  const rowFor = (castId: string, agencyId: string | null): RoyaltyCastRow => {
    const rowKey = `${castId}:${agencyId ?? "-"}`;
    let row = rows.get(rowKey);
    if (!row) {
      const c = names.casts.get(castId) ?? { name: "(不明)", slug: "", contactName: null, contactEmail: null };
      const a = agencyId ? names.agencies.get(agencyId) ?? null : null;
      row = {
        key: rowKey, castId, castName: c.name, castSlug: c.slug, agencyId, agencyName: a?.name ?? null,
        payee: agencyId && a
          ? { kind: "agency", id: agencyId, name: a.name, contactName: a.contactName, contactEmail: a.contactEmail }
          : { kind: "cast", id: castId, name: c.name, contactName: c.contactName, contactEmail: c.contactEmail },
        lines: [], adjustments: [], sales: 0, refunds: 0, gross: 0, tax: 0, fee: 0, net: 0, base: 0, royaltyE4: 0, adjustment: 0, royalty: 0,
        withholding: false, withholdingAmount: 0, payment: 0, carryOut: 0, review: [],
      };
      rows.set(rowKey, row);
    }
    return row;
  };
  for (const e of events) {
    const row = rowFor(e.castId, e.agencyId);
    const lineKey = [e.productId, e.provider, e.kind, e.feeSource, e.contractId ?? "-", e.rateBps, e.royaltyBase, e.inPeriod ? 1 : 0].join(":");
    let line = row.lines.find((l) => l.key === lineKey);
    if (!line) {
      line = {
        key: lineKey, kind: e.kind, productId: e.productId, productTitle: names.products.get(e.productId) ?? "(不明)", provider: e.provider,
        feeSource: e.feeSource, contractId: e.contractId, rateBps: e.rateBps, royaltyBase: e.royaltyBase, royaltyMonths: e.royaltyMonths,
        periodStart: e.periodStart, periodEnd: e.periodEnd, inPeriod: e.inPeriod,
        sales: 0, refunds: 0, carried: 0, gross: 0, tax: 0, fee: 0, net: 0, base: 0, royaltyE4: 0, review: [],
      };
      row.lines.push(line);
    }
    if (e.kind === "sale") line.sales++;
    else line.refunds++;
    if (e.naturalMonth < month) line.carried++;
    line.gross += e.gross;
    line.tax += e.tax;
    line.fee += e.fee;
    line.net += e.net;
    line.base += e.base;
    line.royaltyE4 += e.royaltyE4;
    if (e.review && !line.review.includes(e.review)) line.review.push(e.review);
    if (e.withholding) row.withholding = true;
  }
  for (const a of adjustments) rowFor(a.castId, a.agencyId).adjustments.push(a);
  for (const row of rows.values()) {
    row.lines.sort((a, b) => a.productTitle.localeCompare(b.productTitle, "ja") || a.provider.localeCompare(b.provider) || a.kind.localeCompare(b.kind) * -1);
    for (const l of row.lines) {
      row.sales += l.sales;
      row.refunds += l.refunds;
      row.gross += l.gross;
      row.tax += l.tax;
      row.fee += l.fee;
      row.net += l.net;
      row.base += l.base;
      row.royaltyE4 += l.royaltyE4;
      for (const r of l.review) if (!row.review.includes(r)) row.review.push(r);
    }
    row.adjustment = row.adjustments.reduce((n, a) => n + a.amount, 0);
    row.royalty = roundRoyalty(row.royaltyE4 + row.adjustment * 10000);
    row.withholdingAmount = row.withholding ? withholdingTax(row.royalty, settings) : 0;
    row.payment = Math.max(0, row.royalty - row.withholdingAmount);
    row.carryOut = Math.min(0, row.royalty);
    if (row.royalty < 0) row.review.push("negative");
  }
  return [...rows.values()].sort(
    (a, b) => (a.agencyName ?? "￿").localeCompare(b.agencyName ?? "￿", "ja") || a.castName.localeCompare(b.castName, "ja"),
  );
}

// ------------------------------------------------------------------------------ search / group
/** NFKC, lower case, hiragana → katakana: 「おみ」 finds 「オミ」, full-width finds half-width. */
export function normalizeSearch(s: string): string {
  return s.normalize("NFKC").toLowerCase().replace(/[ぁ-ゖ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) + 0x60)).trim();
}

/** Talent rows matching every word of the query (talent, agency, contact, e-mail or product). */
export function filterRoyaltyRows(rows: RoyaltyCastRow[], query: string): RoyaltyCastRow[] {
  const words = normalizeSearch(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return rows;
  return rows.filter((r) => {
    const hay = normalizeSearch(
      [r.castName, r.castSlug, r.agencyName ?? "", r.payee.name, r.payee.contactName ?? "", r.payee.contactEmail ?? "", ...r.lines.map((l) => l.productTitle)].join(" "),
    );
    return words.every((w) => hay.includes(w));
  });
}

export interface PayeeGroup {
  payee: RoyaltyPayee;
  rows: RoyaltyCastRow[];
  totals: RoyaltyTotals;
}

/** Payees (agency, or the talent when paid directly) with their talents as the breakdown. */
export function groupByPayee(rows: RoyaltyCastRow[]): PayeeGroup[] {
  const groups = new Map<string, PayeeGroup>();
  for (const r of rows) {
    const k = `${r.payee.kind}:${r.payee.id}`;
    const g = groups.get(k) ?? { payee: r.payee, rows: [], totals: emptyTotals() };
    g.rows.push(r);
    groups.set(k, g);
  }
  for (const g of groups.values()) g.totals = sumTotals(g.rows);
  return [...groups.values()];
}

// ----------------------------------------------------------------------------------- formulas
const yenFmt = (n: number) => `${n < 0 ? "−" : ""}¥${Math.abs(n).toLocaleString("ja-JP")}`;
/** 1/10000 yen as a yen string with up to 4 decimals (¥250.5). */
export function yenE4(e4: number): string {
  const neg = e4 < 0;
  const abs = Math.abs(e4);
  const whole = Math.floor(abs / 10000);
  const frac = String(abs % 10000).padStart(4, "0").replace(/0+$/, "");
  return `${neg ? "−" : ""}¥${whole.toLocaleString("ja-JP")}${frac ? `.${frac}` : ""}`;
}
export const pct = (bps: number) => `${(bps / 100).toLocaleString("ja-JP", { maximumFractionDigits: 2 })}%`;

/**
 * 「税込 − 消費税 − 手数料 = 純売上 × 料率 = 分配額」 for one product line. Refund lines show the
 * refunded sale's numbers and end in a deduction.
 */
export function lineFormula(
  l: Pick<RoyaltyLine, "gross" | "tax" | "fee" | "net" | "base" | "rateBps" | "royaltyBase" | "inPeriod" | "periodEnd" | "royaltyE4"> & { kind?: RoyaltyLine["kind"]; feeSource?: FeeSource },
  /** wholeYen: the screen shows each line without the part under ¥1 (UI review M72); the CSV keeps it exact. */
  opts: { wholeYen?: boolean } = {},
): string {
  const amount = (e4: number) => (opts.wholeYen ? yenFmt(Math.trunc(e4 / 10000)) : yenE4(e4));
  const refund = l.kind === "refund";
  const v = (n: number) => yenFmt(refund ? -n : n);
  const head = l.royaltyBase === "gross"
    ? `税込${v(l.gross)} − 消費税${v(l.tax)} = 税抜${v(l.base)}`
    : `税込${v(l.gross)} − 消費税${v(l.tax)} − 手数料${l.feeSource ? `（${FEE_SOURCE_LABEL[l.feeSource]}）` : ""}${v(l.fee)} = 純売上${v(l.net)}`;
  const prefix = refund ? "返金：" : "";
  if (!l.inPeriod) return `${prefix}${head}（ロイヤリティ期間外${l.periodEnd ? `：${l.periodEnd.slice(0, 10)} 終了` : ""}）→ 分配額 ¥0`;
  return refund
    ? `${prefix}${head} × ${pct(l.rateBps)} = ${amount(-l.royaltyE4)} を差し引き`
    : `${head} × ${pct(l.rateBps)} = 分配額 ${amount(l.royaltyE4)}`;
}

/** 「分配額計 ＋ 調整 → 1円未満切捨て − 源泉 = 支払額」 for one talent; a negative total is carried, not paid. */
export function castFormula(
  r: Pick<RoyaltyCastRow, "royaltyE4" | "royalty" | "withholding" | "withholdingAmount" | "payment"> & Partial<Pick<RoyaltyCastRow, "adjustment" | "carryOut">>,
  s: SettlementSettings,
): string {
  const adj = r.adjustment ? ` ${r.adjustment < 0 ? "−" : "＋"} 調整 ${yenFmt(Math.abs(r.adjustment))}` : "";
  const rounded = `分配額計 ${yenE4(r.royaltyE4)}${adj} → 1円未満切捨て ${yenFmt(r.royalty)}`;
  if (r.royalty < 0) return `${rounded} → 支払なし（${yenFmt(r.carryOut ?? r.royalty)} を翌月に繰越）`;
  if (!r.withholding) return `${rounded}（源泉なし）= 支払額 ${yenFmt(r.payment)}`;
  const rate = r.royalty > s.withholdingThreshold
    ? `${yenFmt(s.withholdingThreshold)}×${pct(s.withholdingBps)}＋超過分×${pct(s.withholdingHighBps)}`
    : pct(s.withholdingBps);
  return `${rounded} − 源泉 ${yenFmt(r.withholdingAmount)}（${rate}）= 支払額 ${yenFmt(r.payment)}`;
}

export function royaltyPeriodText(l: Pick<RoyaltyLine, "royaltyMonths" | "periodStart" | "periodEnd">): string {
  if (l.royaltyMonths == null) return "期間の定めなし";
  const end = l.periodEnd ? new Date(new Date(l.periodEnd).getTime() - 1) : null;
  const d = (s: Date | null) => (s ? s.toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" }) : "—");
  return `${d(l.periodStart ? new Date(l.periodStart) : null)}〜${d(end)}（${l.royaltyMonths}ヶ月）`;
}

// ----------------------------------------------------------------------------------------- CSV

export const ROYALTY_CSV_HEADER = [
  "対象月", "状態", "行種別", "支払先区分", "支払先", "担当者名", "担当者メール", "事務所", "タレント", "作品", "決済",
  "販売数", "返金数", "前月以前分", "売上(税込)", "消費税", "手数料", "手数料の根拠", "純売上", "分配対象額", "料率(%)", "分配基準",
  "ロイヤリティ期間", "期間内", "分配額(小数)", "調整額", "分配額(切捨)", "源泉徴収", "支払額", "翌月へ繰越", "要確認", "計算式",
] as const;

/** UTF-8 with BOM and CRLF so Excel opens it as Japanese text; one line per product, one total per talent. */
export function royaltyCsv(s: Pick<RoyaltyStatement, "month" | "state" | "settings">, rows: RoyaltyCastRow[]): string {
  const state = s.state === "closed" ? "確定" : "見込み";
  const out: Cell[][] = [[...ROYALTY_CSV_HEADER]];
  for (const r of rows) {
    const who: Cell[] = [s.month, state];
    const payee: Cell[] = [r.payee.kind === "agency" ? "事務所" : "個人", r.payee.name, r.payee.contactName, r.payee.contactEmail, r.agencyName, r.castName];
    for (const l of r.lines) {
      out.push([
        ...who, l.kind === "refund" ? "返金" : "明細", ...payee, l.productTitle, PROVIDER_LABEL[l.provider], l.sales, l.refunds, l.carried, l.gross, l.tax, l.fee,
        FEE_SOURCE_LABEL[l.feeSource], l.net, l.base, l.rateBps / 100, ROYALTY_BASE_LABEL[l.royaltyBase], royaltyPeriodText(l), l.inPeriod ? "○" : "×", l.royaltyE4 / 10000,
        null, null, null, null, null, l.review.map((x) => ROYALTY_REVIEW_LABEL[x]).join(" / "), lineFormula(l),
      ]);
    }
    for (const a of r.adjustments) {
      out.push([
        ...who, a.kind === "carry" ? "前月からの繰越" : "調整", ...payee, a.reason, null, null, null, null, null, null, null, null, null, null,
        null, null, null, null, null, a.amount, null, null, null, null, null, `${a.kind === "carry" ? "繰越" : "調整"}：${a.reason}`,
      ]);
    }
    out.push([
      ...who, "タレント計", ...payee, null, null, r.sales, r.refunds, r.lines.reduce((n, l) => n + l.carried, 0), r.gross, r.tax, r.fee, null, r.net, r.base,
      null, null, null, null, r.royaltyE4 / 10000, r.adjustment, r.royalty, r.withholdingAmount, r.payment, r.carryOut,
      r.review.map((x) => ROYALTY_REVIEW_LABEL[x]).join(" / "), castFormula(r, s.settings),
    ]);
  }
  return csvText(out);
}
