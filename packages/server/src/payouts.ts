import { createHash } from "node:crypto";
import {
  type BillingEnvironment,
  type PayoutImportResult,
  type PayoutIssue,
  type PayoutIssueKind,
  PayoutParseError,
  type PayoutReportSummary,
  parsePayoutReport,
  type PayoutProviderName as Provider,
} from "@mimii/domain";
import type { AuthUser } from "./auth";
import type { Db } from "./db";
import { AppError } from "./errors";

/**
 * Payout reports (ADR-0017): parse an uploaded store / payment report, keep only what
 * reconciliation needs, and compare it with our orders. Reports never create or revoke access.
 */

const iso = (d: Date | string | null | undefined) => (d == null ? null : new Date(d).toISOString());
const day = (d: Date | string) => (typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10));

/** Every reconciliation issue of an environment (optionally one report), newest report first. */
export async function loadPayoutIssues(db: Pick<Db, "query">, env: BillingEnvironment, reportId: string | null = null): Promise<PayoutIssue[]> {
  const r = await db.query(
    `with lines as (
       select l.*, r.period_start, r.period_end, r.imported_at
         from public.payout_lines l join public.payout_reports r on r.id = l.report_id
        where l.environment = $1 and ($2::uuid is null or l.report_id = $2::uuid)
     ),
     refunded as (
       select provider, ref, sum(-gross) as amount from public.payout_lines
        where environment = $1 and kind = 'refund' and ref is not null group by provider, ref
     ),
     tx as (
       select l.id, l.provider, l.report_id, l.ref, l.sku, l.gross as report_amount, null::bigint as report_count, null::bigint as order_count,
              l.ack_at, l.ack_by, l.ack_note, l.imported_at, o.id as order_id, o.state as order_state, o.amount_minor as order_amount,
              coalesce(o.needs_review, false) as order_review,
              case
                when o.id is null then 'not_found'
                when l.kind = 'sale' and (o.currency <> 'JPY' or o.amount_minor is distinct from l.gross) then 'amount_mismatch'
                when l.kind = 'refund' and o.state in ('paid','partially_refunded') and rf.amount >= coalesce(o.amount_minor, 0) then 'refund_missing'
                when l.kind = 'refund' and o.state = 'paid' then 'partial_refund_missing'
              end as kind
         from lines l
         left join public.orders o on o.environment = $1 and o.provider = l.provider and o.external_tx_id = l.ref
         left join refunded rf on rf.provider = l.provider and rf.ref = l.ref
        where l.provider in ('stripe','google')
     ),
     apple as (
       select l.id, l.provider, l.report_id, l.ref, l.sku, l.unit_price as report_amount, l.quantity::bigint as report_count,
              (select count(*) from public.orders o join public.skus s on s.id = o.sku_id
                where o.environment = $1 and o.provider = 'apple' and s.external_id = l.sku and o.amount_minor = l.unit_price
                  and case when l.kind = 'sale'
                        then o.state in ('paid','partially_refunded','refunded','revoked') and o.paid_at is not null
                             and (o.paid_at at time zone 'America/Los_Angeles')::date between l.period_start and l.period_end
                        else o.state in ('refunded','revoked') and o.refunded_at is not null
                             and (o.refunded_at at time zone 'America/Los_Angeles')::date between l.period_start and l.period_end end) as order_count,
              l.ack_at, l.ack_by, l.ack_note, l.imported_at, null::uuid as order_id, null::text as order_state, null::bigint as order_amount,
              false as order_review, l.kind as line_kind
         from lines l where l.provider = 'apple'
     ),
     missing as (
       select o.id, o.provider, null::uuid as report_id, o.external_tx_id as ref, null::text as sku, null::bigint as report_amount,
              null::bigint as report_count, null::bigint as order_count, null::timestamptz as ack_at, null::uuid as ack_by, null::text as ack_note,
              (select max(r.imported_at) from public.payout_reports r where r.environment = $1 and r.provider = o.provider) as imported_at,
              o.id as order_id, o.state as order_state, o.amount_minor as order_amount, o.needs_review as order_review, 'not_in_report' as kind
         from public.orders o
        where $2::uuid is null and o.environment = $1 and o.provider in ('stripe','google') and o.paid_at is not null
          and o.state in ('paid','partially_refunded','refunded','revoked')
          and exists (select 1 from public.payout_reports r
                       where r.environment = $1 and r.provider = o.provider
                         and (o.paid_at at time zone 'UTC')::date between r.period_start + 1 and r.period_end - 1)
          and not exists (select 1 from public.payout_lines l
                           where l.environment = $1 and l.provider = o.provider and l.ref = o.external_tx_id and l.kind = 'sale')
     ),
     all_issues as (
       select id, provider, report_id, ref, sku, report_amount, report_count, order_count, ack_at, ack_by, ack_note, imported_at,
              order_id, order_state, order_amount, order_review, kind from tx where kind is not null
       union all
       select id, provider, report_id, ref, sku, report_amount, report_count, order_count, ack_at, ack_by, ack_note, imported_at,
              order_id, order_state, order_amount, order_review, 'count_mismatch' from apple where report_count <> order_count
       union all
       select * from missing
     )
     select i.*, u.email as ack_email from all_issues i left join auth.users u on u.id = i.ack_by
      order by (i.ack_at is null) desc, i.imported_at desc nulls last, i.kind, i.ref nulls last, i.sku nulls last
      limit 1000`,
    [env, reportId],
  );
  return r.rows.map((x) => ({
    id: x.id, kind: x.kind as PayoutIssueKind, provider: x.provider as Provider, reportId: x.report_id, ref: x.ref, sku: x.sku,
    orderId: x.order_id, orderState: x.order_state, orderNeedsReview: !!x.order_review,
    reportAmount: x.report_amount == null ? null : Number(x.report_amount), orderAmount: x.order_amount == null ? null : Number(x.order_amount),
    reportCount: x.report_count == null ? null : Number(x.report_count), orderCount: x.order_count == null ? null : Number(x.order_count),
    acknowledged: x.ack_at ? { at: iso(x.ack_at) as string, byEmail: x.ack_email ?? null, note: x.ack_note } : null,
  }));
}

export async function loadPayoutReports(db: Pick<Db, "query">, env: BillingEnvironment, issues?: PayoutIssue[]): Promise<PayoutReportSummary[]> {
  const all = issues ?? (await loadPayoutIssues(db, env));
  const r = await db.query(
    `select r.*, u.email,
            (select count(*) from public.payout_lines l where l.report_id = r.id) as lines,
            (select coalesce(sum(gross), 0) from public.payout_lines l where l.report_id = r.id) as gross,
            (select coalesce(sum(fee), 0) from public.payout_lines l where l.report_id = r.id) as fee,
            (select coalesce(sum(tax), 0) from public.payout_lines l where l.report_id = r.id) as tax,
            (select coalesce(sum(payout), 0) from public.payout_lines l where l.report_id = r.id) as payout,
            exists (select 1 from public.royalty_entries e where e.fee_report_id = r.id) as locked
       from public.payout_reports r left join auth.users u on u.id = r.imported_by
      where r.environment = $1 order by r.imported_at desc limit 200`,
    [env],
  );
  return r.rows.map((x) => {
    const mine = all.filter((i) => i.reportId === x.id);
    return {
      id: x.id, provider: x.provider, filename: x.filename, periodStart: day(x.period_start), periodEnd: day(x.period_end),
      importedAt: iso(x.imported_at) as string, importedByEmail: x.email ?? null, lines: Number(x.lines), duplicates: x.duplicates,
      skipped: x.skipped, gross: Number(x.gross), fee: Number(x.fee), tax: Number(x.tax), payout: Number(x.payout),
      matched: Number(x.lines) - mine.length, issues: mine.filter((i) => !i.acknowledged).length, locked: x.locked,
    };
  });
}

/** Parses on the server (the browser only sends the text) and stores the lines in one SQL call. */
export async function importPayoutReport(
  db: Db, env: BillingEnvironment, user: AuthUser, input: { provider: Provider; filename: string; content: string },
): Promise<PayoutImportResult> {
  let parsed;
  try {
    parsed = parsePayoutReport(input.provider, input.content);
  } catch (err) {
    if (err instanceof PayoutParseError) throw new AppError("invalid_input", `${err.problem}: ${err.detail}`.slice(0, 500), { problem: err.problem });
    throw err;
  }
  const sha = createHash("sha256").update(input.content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n")).digest("hex");
  const r = await db.query<{ report_id: string; inserted: number; duplicates: number }>(
    "select * from public.admin_import_payout_report($1,$2,$3,$4,$5,$6::date,$7::date,$8::jsonb,$9::jsonb)",
    [user.id, env, input.provider, input.filename, sha, parsed.periodStart, parsed.periodEnd, JSON.stringify(parsed.skipped), JSON.stringify(parsed.lines)],
  );
  const row = r.rows[0];
  if (!row) throw new AppError("internal", "import returned nothing");
  const issues = await loadPayoutIssues(db, env, row.report_id);
  const report = (await loadPayoutReports(db, env, issues)).find((x) => x.id === row.report_id);
  if (!report) throw new AppError("internal", "report not found after import");
  return { report, inserted: row.inserted, duplicates: row.duplicates };
}
