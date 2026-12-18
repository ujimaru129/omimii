import { createHmac } from "node:crypto";
import {
  AnalyticsBatch,
  type BillingEnvironment,
  type SalesCsvRow,
  type SalesFunnel,
  type SalesQuery,
  type SalesReport,
} from "@mimii/domain";
import type { Db } from "./db";
import { handle, json, readJson, type Handler } from "./http";
import { rateLimit } from "./ratelimit";

export interface EventDeps {
  db: Db;
  environment: BillingEnvironment;
  /** Server secret used only to key the rate limiter (HMAC of the client address; never stored as is). */
  rateLimitKey: Uint8Array;
  log?: (msg: string, fields: Record<string, unknown>) => void;
}

/** First hop of X-Forwarded-For (set by the platform's proxy), else X-Real-IP. */
/**
 * The address the hosting proxy saw. The first X-Forwarded-For entry is whatever the client sent, so
 * it is never used: the proxy's own header (x-real-ip), else the entry the nearest proxy appended (the
 * last one). Which header the production host sets is checked at deployment (verification.md).
 */
export function clientAddress(req: Request): string {
  const real = req.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const xff = req.headers.get("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean);
  return xff?.[xff.length - 1] || "unknown";
}

/**
 * POST /v1/events — anonymous product-interaction counts for the funnel. No auth, no cookies, no
 * identifiers: the batch is reduced to daily totals in the database. Abuse is bounded by the
 * batch size, a per-address rate limit (HMAC'd, kept at most a day) and dropping unknown ids.
 */
export function recordEvents(deps: EventDeps): Handler {
  return handle(async (req) => {
    const subject = createHmac("sha256", deps.rateLimitKey).update(`events:${clientAddress(req)}`).digest("base64url").slice(0, 22);
    await rateLimit(deps.db, "events", subject);
    const body = await readJson(req, AnalyticsBatch);
    const r = await deps.db.query<{ kept: number }>("select public.record_analytics($1,$2,$3) as kept", [deps.environment, body.platform, JSON.stringify(body.events)]);
    return json({ accepted: r.rows[0]?.kept ?? 0 }, 202);
  }, deps.log);
}

// ------------------------------------------------------------------------------------- dashboard
type Row = Record<string, unknown>;
const n = (v: unknown) => (v == null ? 0 : Number(v));
const JST_DAY = (col: string) => `((${col}) at time zone 'Asia/Tokyo')::date`;
const SOLD = "('paid','partially_refunded','refunded','revoked')";

/**
 * Sales for [from, to] (JST days, inclusive) of one billing environment. A sale counts on the day it
 * was paid, a refund (or revocation) on the day it happened, so a refunded order appears in both.
 * Yen only; other currencies are counted separately. Not accounting revenue (fees/tax not deducted).
 */
export async function loadSalesReport(db: Db, env: BillingEnvironment, q: SalesQuery): Promise<SalesReport> {
  const cast = q.castId ?? null;
  const base = [env, q.from, q.to, cast];
  const castCond = "($4::uuid is null or p.cast_id = $4::uuid)";
  const saleCond = `o.environment = $1 and o.paid_at is not null and o.state in ${SOLD} and ${JST_DAY("o.paid_at")} between $2::date and $3::date and ${castCond}`;
  const refundCond = `o.environment = $1 and o.refunded_at is not null and o.state in ('refunded','revoked') and ${JST_DAY("o.refunded_at")} between $2::date and $3::date and ${castCond}`;
  const yen = "case when o.currency = 'JPY' then coalesce(o.amount_minor, 0) else 0 end";

  const totals = (
    await db.query(
      `select (select coalesce(sum(${yen}), 0) from public.orders o join public.products p on p.id = o.product_id where ${saleCond}) as gross,
              (select count(*) from public.orders o join public.products p on p.id = o.product_id where ${saleCond} and o.currency = 'JPY') as orders,
              (select count(*) from public.orders o join public.products p on p.id = o.product_id where ${saleCond} and o.currency <> 'JPY') as other_currency,
              (select count(*) from public.orders o join public.products p on p.id = o.product_id where ${saleCond} and o.amount_minor is null) as unknown_amount,
              (select count(distinct o.user_id) from public.orders o join public.products p on p.id = o.product_id where ${saleCond}) as buyers,
              (select count(*) from public.orders o join public.products p on p.id = o.product_id where ${refundCond} and o.currency = 'JPY') as refunds,
              (select coalesce(sum(${yen}), 0) from public.orders o join public.products p on p.id = o.product_id where ${refundCond}) as refund_amount`,
      base,
    )
  ).rows[0] as Row;

  const daily = await db.query(
    `with d as (select generate_series($2::date, $3::date, interval '1 day')::date as day),
     s as (select ${JST_DAY("o.paid_at")} as day, sum(${yen}) as gross, count(*) filter (where o.currency = 'JPY') as orders
             from public.orders o join public.products p on p.id = o.product_id where ${saleCond} group by 1),
     r as (select ${JST_DAY("o.refunded_at")} as day, sum(${yen}) as amount
             from public.orders o join public.products p on p.id = o.product_id where ${refundCond} group by 1),
     a as (select x.day, sum(x.count) as previews from public.analytics_daily x join public.products p on p.id = x.product_id
            where x.environment = $1 and x.event = 'preview_start' and x.day between $2::date and $3::date and ${castCond} group by 1)
     select to_char(d.day, 'YYYY-MM-DD') as day, coalesce(s.gross, 0) as gross, coalesce(s.orders, 0) as orders,
            coalesce(r.amount, 0) as refund_amount, coalesce(a.previews, 0) as previews
       from d left join s using (day) left join r using (day) left join a using (day) order by d.day`,
    base,
  );

  const byProvider = await db.query(
    `select o.provider, coalesce(sum(${yen}), 0) as gross, count(*) as orders
       from public.orders o join public.products p on p.id = o.product_id where ${saleCond} group by 1 order by 2 desc`,
    base,
  );

  // Funnel per product: anonymous counts + confirmed purchases.
  const funnelSql = `select x.product_id,
            sum(x.count) filter (where x.event = 'view_product') as views,
            sum(x.count) filter (where x.event = 'preview_start') as preview_starts,
            sum(x.count) filter (where x.event = 'preview_complete') as preview_completes,
            sum(x.count) filter (where x.event = 'checkout_start') as checkout_starts
       from public.analytics_daily x join public.products p on p.id = x.product_id
      where x.environment = $1 and x.day between $2::date and $3::date and ${castCond} group by 1`;

  const byProduct = await db.query(
    `with s as (select o.product_id, sum(${yen}) as gross, count(*) as orders from public.orders o join public.products p on p.id = o.product_id where ${saleCond} group by 1),
          r as (select o.product_id, sum(${yen}) as amount, count(*) as n from public.orders o join public.products p on p.id = o.product_id where ${refundCond} group by 1),
          f as (${funnelSql})
     select p.id, p.title, p.kind, c.name as cast_name, coalesce(s.gross, 0) as gross, coalesce(s.orders, 0) as orders,
            coalesce(r.amount, 0) as refund_amount, coalesce(r.n, 0) as refunds,
            coalesce(f.views, 0) as views, coalesce(f.preview_starts, 0) as preview_starts, coalesce(f.preview_completes, 0) as preview_completes,
            coalesce(f.checkout_starts, 0) as checkout_starts
       from public.products p join public.casts c on c.id = p.cast_id
       left join s on s.product_id = p.id left join r on r.product_id = p.id left join f on f.product_id = p.id
      where (s.product_id is not null or r.product_id is not null or f.product_id is not null)
      order by gross desc, orders desc, preview_starts desc, p.title`,
    base,
  );

  const byCast = await db.query(
    `with s as (select p.cast_id, sum(${yen}) as gross, count(*) as orders from public.orders o join public.products p on p.id = o.product_id where ${saleCond} group by 1),
          r as (select p.cast_id, sum(${yen}) as amount, count(*) as n from public.orders o join public.products p on p.id = o.product_id where ${refundCond} group by 1),
          fl as (select f.cast_id, count(*) as n from public.follows f
                  where ${JST_DAY("f.created_at")} between $2::date and $3::date and ($4::uuid is null or f.cast_id = $4::uuid) group by 1),
          pv as (select p.cast_id, sum(x.count) as n from public.analytics_daily x join public.products p on p.id = x.product_id
                  where x.environment = $1 and x.event = 'preview_start' and x.day between $2::date and $3::date and ${castCond} group by 1)
     select c.id, c.name, coalesce(s.gross, 0) as gross, coalesce(s.orders, 0) as orders, coalesce(r.amount, 0) as refund_amount,
            coalesce(r.n, 0) as refunds, coalesce(fl.n, 0) as new_follows, coalesce(pv.n, 0) as preview_starts
       from public.casts c left join s on s.cast_id = c.id left join r on r.cast_id = c.id
       left join fl on fl.cast_id = c.id left join pv on pv.cast_id = c.id
      where s.cast_id is not null or r.cast_id is not null or fl.cast_id is not null or pv.cast_id is not null
      order by gross desc, orders desc, c.name`,
    base,
  );

  const ops = (
    await db.query(
      `select (select count(*) from public.orders o join public.products p on p.id = o.product_id where o.environment = $1 and o.needs_review and ${castCond}) as needs_review,
              (select count(*) from public.billing_events where environment = $1 and status = 'dead') as dead_events,
              (select count(*) from public.media_jobs where state = 'failed') as failed_jobs,
              (select coalesce(sum(x.count), 0) from public.analytics_daily x
                 where x.environment = $1 and x.event = 'play_start' and x.day between $2::date and $3::date
                   and ($4::uuid is null or exists (select 1 from public.product_tracks pt join public.products p on p.id = pt.product_id
                                                      where pt.track_id = x.track_id and p.cast_id = $4::uuid))) as plays`,
      base,
    )
  ).rows[0] as Row;

  const products = byProduct.rows.map((r) => ({
    productId: r.id as string,
    title: r.title as string,
    castName: r.cast_name as string,
    kind: r.kind as string,
    gross: n(r.gross),
    orders: n(r.orders),
    refundAmount: n(r.refund_amount),
    refunds: n(r.refunds),
    funnel: { views: n(r.views), previewStarts: n(r.preview_starts), previewCompletes: n(r.preview_completes), checkoutStarts: n(r.checkout_starts), purchases: n(r.orders) },
  }));
  const funnel = products.reduce<SalesFunnel>(
    (a, p) => ({
      views: a.views + p.funnel.views,
      previewStarts: a.previewStarts + p.funnel.previewStarts,
      previewCompletes: a.previewCompletes + p.funnel.previewCompletes,
      checkoutStarts: a.checkoutStarts + p.funnel.checkoutStarts,
      purchases: a.purchases,
    }),
    { views: 0, previewStarts: 0, previewCompletes: 0, checkoutStarts: 0, purchases: n(totals.orders) },
  );
  return {
    environment: env,
    from: q.from,
    to: q.to,
    castId: cast,
    totals: {
      gross: n(totals.gross),
      orders: n(totals.orders),
      refunds: n(totals.refunds),
      refundAmount: n(totals.refund_amount),
      netOfRefunds: n(totals.gross) - n(totals.refund_amount),
      buyers: n(totals.buyers),
      otherCurrencyOrders: n(totals.other_currency),
      unknownAmountOrders: n(totals.unknown_amount),
    },
    funnel,
    daily: daily.rows.map((r) => ({ day: r.day as string, gross: n(r.gross), orders: n(r.orders), refundAmount: n(r.refund_amount), previewStarts: n(r.previews) })),
    byProvider: byProvider.rows.map((r) => ({ provider: r.provider as "apple" | "google" | "stripe", gross: n(r.gross), orders: n(r.orders) })),
    byProduct: products,
    byCast: byCast.rows.map((r) => ({
      castId: r.id as string, name: r.name as string, gross: n(r.gross), orders: n(r.orders), refundAmount: n(r.refund_amount),
      refunds: n(r.refunds), newFollows: n(r.new_follows), previewStarts: n(r.preview_starts),
    })),
    ops: { needsReview: n(ops.needs_review), deadEvents: n(ops.dead_events), failedJobs: n(ops.failed_jobs), plays: n(ops.plays) },
  };
}

/** Order-level rows for the CSV: one line per sale (paid day) and per refund (refund day). */
export async function loadSalesCsvRows(db: Db, env: BillingEnvironment, q: SalesQuery): Promise<SalesCsvRow[]> {
  const r = await db.query(
    `select * from (
       select to_char(${JST_DAY("o.paid_at")}, 'YYYY-MM-DD') as day, 'sale' as kind, o.paid_at as at, o.id, p.title, c.name as cast_name, o.provider,
              o.amount_minor, o.currency, o.state
         from public.orders o join public.products p on p.id = o.product_id join public.casts c on c.id = p.cast_id
        where o.environment = $1 and o.paid_at is not null and o.state in ${SOLD}
          and ${JST_DAY("o.paid_at")} between $2::date and $3::date and ($4::uuid is null or p.cast_id = $4::uuid)
       union all
       select to_char(${JST_DAY("o.refunded_at")}, 'YYYY-MM-DD'), 'refund', o.refunded_at, o.id, p.title, c.name, o.provider,
              o.amount_minor, o.currency, o.state
         from public.orders o join public.products p on p.id = o.product_id join public.casts c on c.id = p.cast_id
        where o.environment = $1 and o.refunded_at is not null and o.state in ('refunded','revoked')
          and ${JST_DAY("o.refunded_at")} between $2::date and $3::date and ($4::uuid is null or p.cast_id = $4::uuid)
     ) x order by at, kind desc`,
    [env, q.from, q.to, q.castId ?? null],
  );
  return r.rows.map((x) => ({
    day: x.day, kind: x.kind, orderId: x.id, productTitle: x.title, castName: x.cast_name, provider: x.provider,
    amount: x.amount_minor == null ? null : Number(x.amount_minor), currency: x.currency, state: x.state,
  }));
}
