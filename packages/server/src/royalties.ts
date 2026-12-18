import {
  type AdminAgency,
  type AdminPayee,
  type BillingEnvironment,
  buildRoyaltyRows,
  type PayoutMonthCoverage,
  type PayoutProviderName,
  type RoyaltyAdjustment,
  type RoyaltyEvent,
  type RoyaltyMonthSummary,
  type RoyaltyStatement,
  type SettlementSettings,
  type StatementNames,
  sumTotals,
} from "@mimii/domain";
import type pg from "pg";
import type { Db } from "./db";
import { loadPayoutIssues } from "./payouts";

/** Reads for the monthly royalty statement (finance / admin). Writes live in admin.ts routes. */

type Q = Pick<pg.Pool, "query"> | pg.PoolClient;
const iso = (d: Date | string | null | undefined) => (d == null ? null : new Date(d).toISOString());

/** "2026-11" ⇄ "2026-11-01" (date columns hold the first day of the month, JST). */
export const monthDate = (m: string) => `${m}-01`;

/** Current month in Japan time as YYYY-MM. */
export function jstMonth(now = new Date()): string {
  const j = new Date(now.getTime() + 9 * 3600_000);
  return `${j.getUTCFullYear()}-${String(j.getUTCMonth() + 1).padStart(2, "0")}`;
}
export function addMonths(m: string, n: number): string {
  const [y, mo] = m.split("-").map(Number) as [number, number];
  const t = y * 12 + (mo - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
}


export function mapSettings(r: Record<string, unknown>): SettlementSettings {
  return {
    taxRateBps: Number(r.tax_rate_bps),
    feeBps: { apple: Number(r.fee_apple_bps), google: Number(r.fee_google_bps), stripe: Number(r.fee_stripe_bps), card: Number(r.fee_card_bps ?? 0) },
    withholdingBps: Number(r.withholding_bps),
    withholdingHighBps: Number(r.withholding_high_bps),
    withholdingThreshold: Number(r.withholding_threshold),
  };
}

export async function currentSettings(q: Q): Promise<SettlementSettings> {
  const r = await q.query("select * from public.settlement_settings where id");
  return mapSettings(r.rows[0] as Record<string, unknown>);
}

async function names(db: Db, events: RoyaltyEvent[], adjustments: RoyaltyAdjustment[]): Promise<StatementNames> {
  const castIds = [...new Set([...events.map((e) => e.castId), ...adjustments.map((a) => a.castId)])];
  const agencyIds = [...new Set([...events.map((e) => e.agencyId), ...adjustments.map((a) => a.agencyId)].filter((x): x is string => x != null))];
  const productIds = [...new Set(events.map((e) => e.productId))];
  const [c, a, p] = await Promise.all([
    db.query(
      `select c.id, c.name, c.slug, pc.contact_name, pc.contact_email
         from public.casts c left join public.cast_payment_contacts pc on pc.cast_id = c.id where c.id = any($1)`,
      [castIds],
    ),
    db.query("select id, name, contact_name, contact_email from public.agencies where id = any($1)", [agencyIds]),
    db.query("select id, title from public.products where id = any($1)", [productIds]),
  ]);
  return {
    casts: new Map(c.rows.map((r) => [r.id, { name: r.name, slug: r.slug, contactName: r.contact_name, contactEmail: r.contact_email }])),
    agencies: new Map(a.rows.map((r) => [r.id, { name: r.name, contactName: r.contact_name, contactEmail: r.contact_email }])),
    products: new Map(p.rows.map((r) => [r.id, r.title])),
  };
}

export async function loadAdjustments(db: Pick<Db, "query">, env: BillingEnvironment, month: string): Promise<RoyaltyAdjustment[]> {
  const r = await db.query(
    `select a.*, to_char(a.month, 'YYYY-MM') as m, to_char(a.source_month, 'YYYY-MM') as sm, u.email
       from public.royalty_adjustments a left join auth.users u on u.id = a.created_by
      where a.environment = $1 and a.month = $2::date order by a.created_at`,
    [env, monthDate(month)],
  );
  return r.rows.map((a) => ({
    id: a.id, month: a.m, castId: a.cast_id, agencyId: a.agency_id, amount: Number(a.amount), kind: a.kind, reason: a.reason,
    sourceMonth: a.sm, createdAt: iso(a.created_at) as string, createdByEmail: a.kind === "carry" ? null : (a.email ?? null),
  }));
}

function coverageOf(events: RoyaltyEvent[]): PayoutMonthCoverage[] {
  const out: PayoutMonthCoverage[] = (["apple", "google", "stripe"] as PayoutProviderName[]).map((provider) => ({ provider, sales: 0, actual: 0 }));
  for (const e of events) {
    if (e.kind !== "sale") continue;
    const c = out.find((x) => x.provider === e.provider);
    if (!c) continue;
    c.sales++;
    if (e.feeSource === "actual") c.actual++;
  }
  return out.filter((c) => c.sales > 0);
}

export async function loadStatement(db: Db, env: BillingEnvironment, month: string, now = new Date()): Promise<RoyaltyStatement> {
  const [ev, closing, first, adjustments, issues] = await Promise.all([
    db.query("select e.*, to_char(e.natural_month, 'YYYY-MM') as nm from public.royalty_events($1, $2::date) e", [env, monthDate(month)]),
    db.query(
      `select c.closed_at, c.settings, u.email from public.royalty_closings c left join auth.users u on u.id = c.closed_by
        where c.environment = $1 and c.month = $2::date`,
      [env, monthDate(month)],
    ),
    db.query<{ m: string }>("select to_char(public.royalty_first_open_month($1), 'YYYY-MM') as m", [env]),
    loadAdjustments(db, env, month),
    loadPayoutIssues(db, env),
  ]);
  const events: RoyaltyEvent[] = ev.rows.map((e) => ({
    orderId: e.order_id, kind: e.kind, naturalMonth: e.nm, castId: e.cast_id, productId: e.product_id,
    provider: e.provider, contractId: e.contract_id, agencyId: e.agency_id,
    gross: Number(e.gross), tax: Number(e.tax), fee: Number(e.fee), feeSource: e.fee_source, net: Number(e.net), base: Number(e.base),
    rateBps: e.rate_bps, royaltyBase: e.royalty_base, royaltyMonths: e.royalty_months,
    periodStart: iso(e.period_start), periodEnd: iso(e.period_end), inPeriod: e.in_period,
    royaltyE4: Number(e.royalty_e4), withholding: e.withholding, review: e.review,
  }));
  const closed = closing.rows[0];
  const settings = closed ? mapSettings(closed.settings) : await currentSettings(db);
  const casts = buildRoyaltyRows(month, events, await names(db, events, adjustments), settings, adjustments);
  const firstOpenMonth = (first.rows[0] as { m: string }).m;
  const closeBlocked = closed ? "closed" : month !== firstOpenMonth ? "not_next" : addMonths(month, 1) > jstMonth(now) ? "not_ended" : null;
  return {
    month, environment: env, state: closed ? "closed" : "open", closedAt: iso(closed?.closed_at), closedByEmail: closed?.email ?? null,
    firstOpenMonth, closeBlocked, settings, casts, totals: sumTotals(casts),
    canAdjust: !closed && month >= firstOpenMonth && month <= jstMonth(now),
    coverage: coverageOf(events), payoutIssues: issues.filter((i) => !i.acknowledged).length,
  };
}

/** The last 12 months up to the current one, plus older closed months, newest first. */
export async function loadMonths(db: Db, env: BillingEnvironment, now = new Date()): Promise<{ months: RoyaltyMonthSummary[]; firstOpenMonth: string; currentMonth: string }> {
  const cur = jstMonth(now);
  const [closed, first] = await Promise.all([
    db.query("select to_char(month, 'YYYY-MM') as month, closed_at from public.royalty_closings where environment = $1", [env]),
    db.query<{ m: string }>("select to_char(public.royalty_first_open_month($1), 'YYYY-MM') as m", [env]),
  ]);
  const map = new Map<string, RoyaltyMonthSummary>();
  for (let i = 0; i < 12; i++) {
    const m = addMonths(cur, -i);
    map.set(m, { month: m, state: "open", closedAt: null });
  }
  for (const r of closed.rows) map.set(r.month, { month: r.month, state: "closed", closedAt: iso(r.closed_at) });
  return { months: [...map.values()].sort((a, b) => b.month.localeCompare(a.month)), firstOpenMonth: (first.rows[0] as { m: string }).m, currentMonth: cur };
}

export async function loadAgencies(db: Db): Promise<AdminAgency[]> {
  const r = await db.query("select id, name, contact_name, contact_email from public.agencies order by name");
  return r.rows.map((a) => ({ id: a.id, name: a.name, contactName: a.contact_name, contactEmail: a.contact_email }));
}

/**
 * Payees: every agency, and every cast whose current (latest started) contract has no agency or
 * who has no contract yet. Each with the contract terms that decide the statement.
 */
export async function loadPayees(db: Db): Promise<AdminPayee[]> {
  const r = await db.query(
    `with k as (
       select distinct on (c.cast_id) c.cast_id, c.agency_id, c.royalty_bps, c.royalty_months, c.royalty_base, c.withholding,
              (c.starts_at <= now() and (c.ends_at is null or c.ends_at > now())) as active
         from public.cast_contracts c where c.starts_at <= now() order by c.cast_id, c.starts_at desc)
     select 'cast' as kind, c.id, c.name, c.slug, pc.contact_name, pc.contact_email, a.id as agency_id, a.name as agency_name,
            k.royalty_bps, k.royalty_months, k.royalty_base, k.withholding, k.active, k.cast_id is not null as has_contract, '[]'::json as casts
       from public.casts c left join k on k.cast_id = c.id
       left join public.agencies a on a.id = k.agency_id
       left join public.cast_payment_contacts pc on pc.cast_id = c.id
     union all
     select 'agency', a.id, a.name, null, a.contact_name, a.contact_email, null, null, null, null, 'net', false, false, false,
            coalesce((select json_agg(json_build_object('id', c.id, 'name', c.name) order by c.name)
                        from k join public.casts c on c.id = k.cast_id where k.agency_id = a.id), '[]'::json)
       from public.agencies a`,
  );
  return r.rows.map((p) => ({
    kind: p.kind, id: p.id, name: p.name, slug: p.slug, contactName: p.contact_name, contactEmail: p.contact_email,
    casts: p.casts, agencyId: p.agency_id ?? null, agencyName: p.agency_name,
    contract: p.kind === "cast" && p.has_contract
      ? { rateBps: p.royalty_bps, royaltyMonths: p.royalty_months, royaltyBase: p.royalty_base, withholding: p.withholding, active: p.active }
      : null,
  }));
}
