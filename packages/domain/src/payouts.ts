import { z } from "zod";

/**
 * Store / payment payout reports (Phase2 P2-4, ADR-0017). Finance uploads the report files the
 * providers publish; we keep only the columns needed to reconcile (no buyer e-mail, postal code
 * or names), match them to our orders, and use the actual fees in the royalty statement.
 *
 * Column names follow the providers' documentation at the time of writing. They are checked by
 * header name, never by position: a file whose headers differ is rejected with the missing column
 * names instead of being read wrongly. Real files have not been tried yet (verification.md C26).
 */

export const PAYOUT_FILE_MAX_CHARS = 10_000_000;
export const PAYOUT_LINES_MAX = 100_000;

export const PayoutProvider = z.enum(["apple", "google", "stripe"]);
/** Payout reports exist for the store and Stripe only (download cards have none). */
export type PayoutProviderName = z.infer<typeof PayoutProvider>;
type Provider = PayoutProviderName;

export const AdminPayoutImport = z.object({
  provider: PayoutProvider,
  filename: z.string().trim().min(1).max(200).regex(/^[^\p{Cc}]+$/u),
  content: z.string().min(1).max(PAYOUT_FILE_MAX_CHARS),
}).strict();

export const AdminPayoutAck = z.object({ note: z.string().trim().min(5).max(200).regex(/^[^\p{Cc}]+$/u) }).strict();

export const AdminRoyaltyAdjustment = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  castId: z.uuid(),
  agencyId: z.uuid().nullable(),
  amount: z.int().min(-10_000_000).max(10_000_000).refine((n) => n !== 0, "amount must not be 0"),
  reason: z.string().trim().min(5).max(200).regex(/^[^\p{Cc}]+$/u),
}).strict();

export const PAYOUT_PROVIDER_REPORT: Record<Provider, string> = {
  apple: "App Store Connect の財務レポート（Financial Report、タブ区切り）",
  google: "Google Play Console の収益レポート（Earnings report、CSV）",
  stripe: "Stripe の入金の照合レポート（項目別、payment_intent_id 列を含む CSV）",
};

/** One sale or refund as the provider reported it, in yen. Signs: refunds are negative. */
export interface PayoutLine {
  /**
   * Identity of the line across files, so overlapping downloads are not counted twice: Stripe's
   * balance transaction id, or order id + kind + day for Google. Null for App Store (whole files
   * are checked for overlapping periods instead).
   */
  key: string | null;
  kind: "sale" | "refund";
  /** Stripe payment intent or Google order id; null for App Store (reported per product, not per purchase). */
  ref: string | null;
  /** App Store vendor identifier (our SKU) or Google product id. */
  sku: string | null;
  quantity: number;
  /** What the customer paid (tax included). */
  gross: number;
  /** Store / payment fee. */
  fee: number;
  /** Tax the store withheld and paid itself (Google "Tax" rows). */
  tax: number;
  /** Credited to us: gross − fee − tax. */
  payout: number;
  /** App Store: customer price and partner share per unit. */
  unitPrice: number | null;
  unitPayout: number | null;
  occurredAt: string | null;
}

export type PayoutSkip = "other_currency" | "other_type" | "no_ref";
export const PAYOUT_SKIP_LABEL: Record<PayoutSkip, string> = {
  other_currency: "円以外の通貨（照合の対象外）",
  other_type: "売上・返金以外の行（入金・調整・チャージバックなど）",
  no_ref: "注文 ID のない行",
};

export interface ParsedPayoutReport {
  provider: Provider;
  periodStart: string; // YYYY-MM-DD
  periodEnd: string;
  lines: PayoutLine[];
  skipped: Partial<Record<PayoutSkip, number>>;
}

export type PayoutParseProblem = "empty" | "missing_columns" | "bad_amount" | "bad_date" | "too_many_lines" | "no_rows" | "mixed_period";
export const PAYOUT_PARSE_LABEL: Record<PayoutParseProblem, string> = {
  empty: "ファイルが空です",
  missing_columns: "必要な列がありません",
  bad_amount: "金額を読めない行があります",
  bad_date: "日付を読めない行があります",
  too_many_lines: `行数が多すぎます（${PAYOUT_LINES_MAX.toLocaleString("ja-JP")} 行まで）`,
  no_rows: "円の売上・返金の行がありません",
  mixed_period: "期間の違う行が混ざっています（1 か月分ずつ取り込んでください）",
};

export class PayoutParseError extends Error {
  constructor(readonly problem: PayoutParseProblem, readonly detail: string) {
    super(`${problem}: ${detail}`);
  }
}

// ------------------------------------------------------------------------------------ tables
/** RFC 4180 rows (quotes, doubled quotes, CR/LF inside quotes). Delimiter: tab when the header has one. */
export function parseDelimited(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const delim = firstLine.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i] as string;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
      if (rows.length > PAYOUT_LINES_MAX + 1) throw new PayoutParseError("too_many_lines", String(rows.length));
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  if (rows.length > PAYOUT_LINES_MAX + 1) throw new PayoutParseError("too_many_lines", String(rows.length));
  return rows;
}

const norm = (h: string) => h.trim().toLowerCase().replace(/\s+/g, " ");

function columns(header: string[], need: string[], optional: string[] = []): Record<string, number> {
  const idx = new Map(header.map((h, i) => [norm(h), i] as const));
  const missing = need.filter((n) => !idx.has(norm(n)));
  if (missing.length) throw new PayoutParseError("missing_columns", missing.join(", "));
  const out: Record<string, number> = {};
  for (const n of [...need, ...optional]) {
    const i = idx.get(norm(n));
    if (i !== undefined) out[n] = i;
  }
  return out;
}

/** "1,650", "-247.50", "1650" → hundredths of a yen (integers, no float drift). */
export function parseAmount100(raw: string, line: number): number {
  const s = raw.trim().replace(/,/g, "").replace(/^\((.*)\)$/, "-$1");
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) throw new PayoutParseError("bad_amount", `${line} 行目「${raw}」`);
  const frac = (m[3] ?? "").padEnd(2, "0");
  if (frac.length > 2 && /[1-9]/.test(frac.slice(2))) throw new PayoutParseError("bad_amount", `${line} 行目「${raw}」`);
  const v = Number(m[2]) * 100 + Number(frac.slice(0, 2));
  return m[1] === "-" ? -v : v;
}
/** Hundredths → yen, half away from zero. */
const yen = (v100: number) => (v100 < 0 ? -Math.round(-v100 / 100) : Math.round(v100 / 100));

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-11-05[ 03:12:45]", "11/05/2026" (App Store) or "Nov 5, 2026" (Google) → YYYY-MM-DD. */
export function parseReportDate(raw: string, line: number): string {
  const s = raw.trim();
  let y: number, mo: number, d: number;
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T].*)?$/.exec(s);
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) [y, mo, d] = [Number(m[3]), Number(m[1]), Number(m[2])];
  else if ((m = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})$/.exec(s)) && MONTHS[(m[1] as string).toLowerCase()]) {
    [y, mo, d] = [Number(m[3]), MONTHS[(m[1] as string).toLowerCase()] as number, Number(m[2])];
  } else throw new PayoutParseError("bad_date", `${line} 行目「${raw}」`);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) throw new PayoutParseError("bad_date", `${line} 行目「${raw}」`);
  return `${y}-${pad(mo)}-${pad(d)}`;
}

function finish(provider: Provider, lines: PayoutLine[], dates: string[], skipped: ParsedPayoutReport["skipped"], period?: [string, string]): ParsedPayoutReport {
  if (lines.length === 0) throw new PayoutParseError("no_rows", Object.entries(skipped).map(([k, v]) => `${PAYOUT_SKIP_LABEL[k as PayoutSkip]} ${v} 行`).join("、") || "データ行なし");
  const sorted = [...dates].sort();
  return { provider, periodStart: period?.[0] ?? (sorted[0] as string), periodEnd: period?.[1] ?? (sorted[sorted.length - 1] as string), lines, skipped };
}

const bump = (s: ParsedPayoutReport["skipped"], k: PayoutSkip) => { s[k] = (s[k] ?? 0) + 1; };

// ------------------------------------------------------------------------------------ Stripe
/**
 * Itemized balance / payout reconciliation report. One row per balance transaction; charges are
 * sales, refunds are refunds, everything else (payouts, Stripe fees billed separately, disputes)
 * is skipped and counted. fee is taken as gross − net so either sign convention reads the same.
 */
export function parseStripeReport(text: string): ParsedPayoutReport {
  const rows = parseDelimited(text);
  const header = rows.shift();
  if (!header) throw new PayoutParseError("empty", "");
  const c = columns(header, ["balance_transaction_id", "currency", "gross", "fee", "net", "reporting_category", "payment_intent_id"], ["created_utc", "created"]);
  const created = c.created_utc ?? c.created;
  if (created === undefined) throw new PayoutParseError("missing_columns", "created_utc");
  const lines: PayoutLine[] = [];
  const dates: string[] = [];
  const skipped: ParsedPayoutReport["skipped"] = {};
  rows.forEach((r, i) => {
    const at = i + 2;
    const cell = (k: string) => (r[c[k] as number] ?? "").trim();
    const cat = cell("reporting_category").toLowerCase();
    if (cat !== "charge" && cat !== "refund") return bump(skipped, "other_type");
    if (cell("currency").toLowerCase() !== "jpy") return bump(skipped, "other_currency");
    const ref = cell("payment_intent_id");
    if (!ref || !cell("balance_transaction_id")) return bump(skipped, "no_ref");
    const gross = yen(parseAmount100(cell("gross"), at));
    const net = yen(parseAmount100(cell("net"), at));
    parseAmount100(cell("fee"), at);
    const day = parseReportDate(r[created] ?? "", at);
    dates.push(day);
    lines.push({
      key: cell("balance_transaction_id") || null, kind: cat === "charge" ? "sale" : "refund", ref, sku: null, quantity: 1,
      gross, fee: gross - net, tax: 0, payout: net, unitPrice: null, unitPayout: null,
      occurredAt: /\d{2}:\d{2}/.test(r[created] ?? "") ? new Date(`${(r[created] ?? "").trim().replace(" ", "T")}Z`).toISOString() : null,
    });
  });
  return finish("stripe", lines, dates, skipped);
}

// ------------------------------------------------------------------------------- Google Play
const GOOGLE_TYPES: Record<string, { kind: "sale" | "refund"; part: "gross" | "fee" | "tax" }> = {
  "charge": { kind: "sale", part: "gross" },
  "google fee": { kind: "sale", part: "fee" },
  "tax": { kind: "sale", part: "tax" },
  "charge refund": { kind: "refund", part: "gross" },
  "google fee refund": { kind: "refund", part: "fee" },
  "tax refund": { kind: "refund", part: "tax" },
};

/**
 * Earnings report: several rows per order (Charge, Google fee, Tax and their refunds), keyed by
 * the order id in "Description". Rows are summed per order and kind in hundredths of a yen and
 * rounded once. Fees and taxes are negative in the file (money taken from us).
 */
export function parseGooglePlayEarnings(text: string): ParsedPayoutReport {
  const rows = parseDelimited(text);
  const header = rows.shift();
  if (!header) throw new PayoutParseError("empty", "");
  const c = columns(header, ["Description", "Transaction Date", "Transaction Type", "Merchant Currency", "Amount (Merchant Currency)"], ["Product id", "Sku Id"]);
  const groups = new Map<string, { kind: "sale" | "refund"; ref: string; sku: string | null; gross: number; fee: number; tax: number; day: string }>();
  const dates: string[] = [];
  const skipped: ParsedPayoutReport["skipped"] = {};
  rows.forEach((r, i) => {
    const at = i + 2;
    const cell = (k: string) => (c[k] === undefined ? "" : (r[c[k] as number] ?? "").trim());
    const t = GOOGLE_TYPES[cell("Transaction Type").toLowerCase()];
    if (!t) return bump(skipped, "other_type");
    if (cell("Merchant Currency").toUpperCase() !== "JPY") return bump(skipped, "other_currency");
    const ref = cell("Description");
    if (!ref) return bump(skipped, "no_ref");
    const amount = parseAmount100(cell("Amount (Merchant Currency)"), at);
    const day = parseReportDate(cell("Transaction Date"), at);
    dates.push(day);
    // One line per order, kind and day (ADR-0017 §4): a later refund of the same order in an
    // overlapping file must not be folded into an earlier line that was already imported.
    const key = `${t.kind}:${ref}:${day}`;
    const g = groups.get(key) ?? { kind: t.kind, ref, sku: cell("Product id") || cell("Sku Id") || null, gross: 0, fee: 0, tax: 0, day };
    if (t.part === "gross") g.gross += amount;
    else if (t.part === "fee") g.fee -= amount;
    else g.tax -= amount;
    if (day < g.day) g.day = day;
    groups.set(key, g);
  });
  const lines: PayoutLine[] = [...groups.values()].map((g) => {
    const gross = yen(g.gross);
    const fee = yen(g.fee);
    const tax = yen(g.tax);
    return {
      key: `${g.ref}|${g.kind}|${g.day}`, kind: g.kind, ref: g.ref, sku: g.sku, quantity: 1, gross, fee, tax, payout: gross - fee - tax,
      unitPrice: null, unitPayout: null, occurredAt: null,
    };
  });
  return finish("google", lines, dates, skipped);
}

// ----------------------------------------------------------------------------------- App Store
/**
 * Financial report (one per region, tab separated). No per-purchase ids: rows are per product,
 * price and country with a quantity, so lines stay aggregated by product, kind, price and partner
 * share; reconciliation compares unit counts and uses price − partner share as the actual fee.
 * Trailing summary rows (Total_Rows, Total_Amount, …) are ignored.
 */
export function parseAppleFinancialReport(text: string): ParsedPayoutReport {
  const rows = parseDelimited(text);
  const header = rows.shift();
  if (!header) throw new PayoutParseError("empty", "");
  const c = columns(header, [
    "Start Date", "End Date", "Vendor Identifier", "Quantity", "Partner Share", "Extended Partner Share",
    "Partner Share Currency", "Sales or Return", "Customer Price", "Customer Currency",
  ]);
  const groups = new Map<string, PayoutLine>();
  const skipped: ParsedPayoutReport["skipped"] = {};
  let period: [string, string] | null = null;
  rows.forEach((r, i) => {
    const at = i + 2;
    const first = (r[0] ?? "").trim();
    if (/^total_/i.test(first) || /^country of sale$/i.test(first) || r.length < header.length - 2) return;
    const cell = (k: string) => (r[c[k] as number] ?? "").trim();
    if (cell("Partner Share Currency").toUpperCase() !== "JPY" || cell("Customer Currency").toUpperCase() !== "JPY") return bump(skipped, "other_currency");
    const p: [string, string] = [parseReportDate(cell("Start Date"), at), parseReportDate(cell("End Date"), at)];
    if (period && (period[0] !== p[0] || period[1] !== p[1])) throw new PayoutParseError("mixed_period", `${at} 行目 ${p[0]}〜${p[1]}`);
    period = p;
    const qty100 = parseAmount100(cell("Quantity"), at);
    if (qty100 % 100 !== 0) throw new PayoutParseError("bad_amount", `${at} 行目「${cell("Quantity")}」`);
    const qty = Math.abs(qty100 / 100);
    const refund = cell("Sales or Return").toUpperCase() === "R" || qty100 < 0;
    const unitPrice = Math.abs(yen(parseAmount100(cell("Customer Price"), at)));
    const unitPayout = Math.abs(yen(parseAmount100(cell("Partner Share"), at)));
    const extended = Math.abs(yen(parseAmount100(cell("Extended Partner Share"), at)));
    const sku = cell("Vendor Identifier");
    const kind = refund ? "refund" : "sale";
    const sign = refund ? -1 : 1;
    const key = [kind, sku, unitPrice, unitPayout].join("\u0000");
    const g = groups.get(key) ?? { key: null, kind, ref: null, sku, quantity: 0, gross: 0, fee: 0, tax: 0, payout: 0, unitPrice, unitPayout, occurredAt: null };
    g.quantity += qty;
    g.gross += sign * unitPrice * qty;
    g.payout += sign * extended;
    g.fee = g.gross - g.payout;
    groups.set(key, g);
  });
  const per = period as [string, string] | null;
  return finish("apple", [...groups.values()], per ? [per[0], per[1]] : [], skipped, per ?? undefined);
}

export function parsePayoutReport(provider: Provider, text: string): ParsedPayoutReport {
  if (!text.trim()) throw new PayoutParseError("empty", "");
  if (provider === "stripe") return parseStripeReport(text);
  if (provider === "google") return parseGooglePlayEarnings(text);
  return parseAppleFinancialReport(text);
}

// ------------------------------------------------------------------------------ reconciliation
export type PayoutIssueKind = "not_found" | "amount_mismatch" | "refund_missing" | "partial_refund_missing" | "count_mismatch" | "price_mismatch" | "not_in_report";
export const PAYOUT_ISSUE_LABEL: Record<PayoutIssueKind, string> = {
  not_found: "レポートにあるが、注文が見つからない",
  amount_mismatch: "金額が注文と違う",
  refund_missing: "返金が反映されていない（権利が残っている）",
  partial_refund_missing: "一部返金が反映されていない",
  count_mismatch: "件数が注文と違う",
  price_mismatch: "価格が注文と違う",
  not_in_report: "注文がレポートにない",
};
export const PAYOUT_ISSUE_HINT: Record<PayoutIssueKind, string> = {
  not_found: "購入が記録されていない可能性があります。注文検索で取引 ID を調べ、見つからなければ決済通知の履歴を確認してください。",
  amount_mismatch: "価格変更・クーポン・税の扱いの違いが考えられます。精算は概算の手数料のままです。",
  refund_missing: "返金の通知が届いていない可能性があります。注文を要確認にし、決済会社の管理画面で返金を確かめてから、注文画面で権利を止めてください。レポートだけで自動的に権利は止めません。",
  partial_refund_missing: "注文を要確認にし、決済会社の管理画面で返金額を確かめてから、注文画面で権利を残すか止めるか判断してください。",
  count_mismatch: "App Store の会計月と日本時間の月の境目のずれ、または購入の記録漏れが考えられます。",
  price_mismatch: "この価格の行は手数料の実額に使えません（概算のまま）。",
  not_in_report: "次のレポートに載る場合があります。続く場合は決済会社に再確認を依頼してください（支払いの状態を確かめます）。",
};

export interface PayoutIssue {
  /** payout_lines.id, or the order id for not_in_report. */
  id: string;
  kind: PayoutIssueKind;
  provider: Provider;
  reportId: string | null;
  ref: string | null;
  sku: string | null;
  orderId: string | null;
  orderState: string | null;
  /** The order is waiting for a person's decision (orders screen). */
  orderNeedsReview: boolean;
  reportAmount: number | null;
  orderAmount: number | null;
  reportCount: number | null;
  orderCount: number | null;
  acknowledged: { at: string; byEmail: string | null; note: string } | null;
}

export interface PayoutReportSummary {
  id: string;
  provider: Provider;
  filename: string;
  periodStart: string;
  periodEnd: string;
  importedAt: string;
  importedByEmail: string | null;
  lines: number;
  duplicates: number;
  skipped: Partial<Record<PayoutSkip, number>>;
  gross: number;
  fee: number;
  tax: number;
  payout: number;
  matched: number;
  issues: number;
  /** Used for a closed royalty month: cannot be deleted any more. */
  locked: boolean;
}

export interface PayoutImportResult {
  report: PayoutReportSummary;
  inserted: number;
  duplicates: number;
}

/** Per provider: how many of a statement's sales used the actual fee. */
export interface PayoutMonthCoverage {
  provider: Provider;
  sales: number;
  actual: number;
}
