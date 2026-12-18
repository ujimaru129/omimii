import {
  type AdminBillingAttention,
  type AdminBillingEvent,
  type AdminOrderDetail,
  type AdminOrderPage,
  type AdminOrderQuery,
  type AdminOrderSummary,
  type BillingEnvironment,
  formatMarkCode,
  refundGuide,
  orderCursor,
  PHOTOBOOK_MARK_CODE,
  parseOrderCursor,
} from "@mimii/domain";
import type { z } from "zod";
import type { Db } from "./db";
import { SUPPORT_EVENT_SQL } from "./billing/service";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The app's 問い合わせ ID: first 8 hex of the user id + a timestamp (apps/mobile supportId). */
const SUPPORT_ID = /^([0-9a-f]{8})(-\d{12})?$/i;
const iso = (d: Date | null | undefined) => (d == null ? null : new Date(d).toISOString());
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
const PAGE = 30;

const SUMMARY_COLS = `o.id, o.state, o.provider, o.product_id, p.title as product_title, c.name as cast_name, o.amount_minor, o.currency,
  o.user_id, u.email as user_email, o.needs_review, o.review_note, o.recheck_requested_at is not null as recheck_pending,
  o.created_at, o.paid_at, o.refunded_at`;
const FROM = `from public.orders o join public.products p on p.id = o.product_id join public.casts c on c.id = p.cast_id
  left join auth.users u on u.id = o.user_id`;

type Row = Record<string, unknown>;
function mapSummary(r: Row): AdminOrderSummary {
  return {
    id: r.id as string,
    state: r.state as AdminOrderSummary["state"],
    provider: r.provider as AdminOrderSummary["provider"],
    productId: r.product_id as string,
    productTitle: r.product_title as string,
    castName: r.cast_name as string,
    amount: r.amount_minor == null ? null : Number(r.amount_minor),
    currency: r.currency as string,
    userId: (r.user_id as string | null) ?? null,
    userEmail: (r.user_email as string | null) ?? null,
    needsReview: r.needs_review as boolean,
    reviewNote: (r.review_note as string | null) ?? null,
    recheckPending: r.recheck_pending as boolean,
    createdAt: iso(r.created_at as Date) as string,
    paidAt: iso(r.paid_at as Date | null),
    refundedAt: iso(r.refunded_at as Date | null),
  };
}

function mapEvent(r: Row): AdminBillingEvent {
  return {
    provider: r.provider as AdminBillingEvent["provider"],
    environment: r.environment as AdminBillingEvent["environment"],
    eventId: r.event_id as string,
    eventType: r.event_type as string,
    eventAt: iso(r.event_at as Date | null),
    status: r.status as AdminBillingEvent["status"],
    attempts: r.attempts as number,
    nextAttemptAt: iso(r.next_attempt_at as Date) as string,
    note: (r.last_error as string | null) ?? null,
    orderId: (r.order_id as string | null) ?? null,
    receivedAt: iso(r.received_at as Date) as string,
    processedAt: iso(r.processed_at as Date | null),
  };
}
const EVENT_COLS = "provider, environment, event_id, event_type, event_at, status, attempts, next_attempt_at, last_error, order_id, received_at, processed_at";

/** What kind of search term this is; audited instead of the term itself (it may be an e-mail). */
export function queryKind(q: string): "none" | "id" | "support_id" | "mark_code" | "email" | "provider_id" {
  if (!q) return "none";
  if (UUID.test(q)) return "id";
  if (SUPPORT_ID.test(q)) return "support_id";
  if (PHOTOBOOK_MARK_CODE.test(q)) return "mark_code";
  if (q.includes("@")) return "email";
  return "provider_id";
}

export async function searchOrders(db: Db, env: BillingEnvironment, f: z.infer<typeof AdminOrderQuery>): Promise<AdminOrderPage> {
  const where = ["o.environment = $1"];
  const args: unknown[] = [env];
  const add = (sql: (n: number) => string, v: unknown) => {
    args.push(v);
    where.push(sql(args.length));
  };
  const q = f.q ?? "";
  const kind = queryKind(q);
  // Gifts (ADR-0032): the buyer is found by their id / e-mail too (they paid; the order's user received it).
  if (kind === "id") add((n) => `(o.id = $${n}::uuid or o.user_id = $${n}::uuid
    or exists (select 1 from public.gifts g where g.order_id = o.id and g.buyer_id = $${n}::uuid))`, q);
  if (kind === "support_id") add((n) => `o.user_id::text like $${n}`, `${(SUPPORT_ID.exec(q)?.[1] ?? "").toLowerCase()}-%`);
  // Purchase code read from a (leaked) photobook photo (ADR-0021), shown as XXXX-XXXX.
  if (kind === "mark_code") add((n) => `exists (select 1 from public.photobook_marks m where m.order_id = o.id and m.code = $${n})`, q.replace("-", "").toUpperCase());
  // Exact provider ids: store transaction id, payment intent (external_tx_id) or checkout session.
  if (kind === "provider_id") add((n) => `(o.external_tx_id = $${n} or o.provider_session_id = $${n})`, q);
  if (kind === "email") add((n) => `(lower(u.email) like $${n} escape '\\'
    or exists (select 1 from public.gifts g join auth.users b on b.id = g.buyer_id where g.order_id = o.id and lower(b.email) like $${n} escape '\\'))`, `${likeEscape(q.toLowerCase())}%`);
  if (f.state) add((n) => `o.state = $${n}`, f.state);
  if (f.provider) add((n) => `o.provider = $${n}`, f.provider);
  if (f.review) where.push("o.needs_review");
  const cur = parseOrderCursor(f.cursor);
  if (cur) {
    args.push(cur.createdAt, cur.id);
    where.push(`(o.created_at, o.id) < ($${args.length - 1}::timestamptz, $${args.length}::uuid)`);
  }
  const r = await db.query(`select ${SUMMARY_COLS} ${FROM} where ${where.join(" and ")} order by o.created_at desc, o.id desc limit ${PAGE + 1}`, args);
  const items = r.rows.slice(0, PAGE).map(mapSummary);
  const last = items[items.length - 1];
  return { items, nextCursor: r.rows.length > PAGE && last ? orderCursor(last.createdAt, last.id) : null };
}

export async function loadOrder(db: Db, env: BillingEnvironment, id: string, now: Date = new Date()): Promise<AdminOrderDetail | null> {
  const r = await db.query(
    `select ${SUMMARY_COLS}, o.environment, o.external_tx_id, o.provider_session_id, o.updated_at, o.reviewed_at, rv.email as reviewed_by_email,
            o.recheck_requested_at, o.rechecked_at, o.recheck_note
       ${FROM} left join auth.users rv on rv.id = o.reviewed_by
      where o.id = $1 and o.environment = $2`,
    [id, env],
  );
  const row = r.rows[0];
  if (!row) return null;
  const items = await db.query(
    `select i.track_id, t.title, g.granted_at, g.revoked_at, g.revoked_reason,
            exists (select 1 from public.purchase_grants g2 join public.orders o2 on o2.id = g2.order_id
                     where g2.user_id = $2 and g2.track_id = i.track_id and g2.order_id <> i.order_id and g2.revoked_at is null
                       and o2.environment = $3 and o2.state in ('paid','partially_refunded')) as elsewhere
       from public.order_items i join public.tracks t on t.id = i.track_id
       left join public.purchase_grants g on g.order_id = i.order_id and g.track_id = i.track_id
      where i.order_id = $1 order by i.position`,
    [id, row.user_id, env],
  );
  const lic = await db.query<{ n: number }>(
    `select count(*)::int as n from public.device_licenses
      where user_id = $1 and environment = $2 and revoked_at is null and expires_at > now()
        and track_id in (select track_id from public.order_items where order_id = $3)`,
    [row.user_id, env, id],
  );
  // Events linked to the order, plus events that mention its transaction / checkout session but were
  // not linked (e.g. rejected before the order was known, or a refund that arrived first).
  const ev = await db.query(
    `select ${EVENT_COLS} from public.billing_events
      where environment = $2 and (order_id = $1
         or ($3::text is not null and strpos(payload::text, $3::text) > 0)
         or ($4::text is not null and strpos(payload::text, $4::text) > 0))
      order by coalesce(event_at, received_at) limit 100`,
    [id, env, row.external_tx_id, row.provider_session_id],
  );
  const gift = (await db.query<{ buyer_email: string | null; state: string; claimed_at: Date | null; canceled_at: Date | null; expires_at: Date | null }>(
    `select b.email as buyer_email, public.gift_state(g.order_id) as state, g.claimed_at, g.canceled_at, g.expires_at
       from public.gifts g left join auth.users b on b.id = g.buyer_id where g.order_id = $1`,
    [id],
  )).rows[0];
  const mark = (await db.query<{ code: string; state: string; copies: number }>(
    `select m.code, m.state, (select count(*)::int from public.photobook_mark_copies c where c.order_id = m.order_id) as copies
       from public.photobook_marks m where m.order_id = $1`,
    [id],
  )).rows[0];
  // Refund policy facts (ADR-0024): files saved from this order, how far the buyer got in its audio
  // (furthest saved position per track: a guide, not listening time), and the buyer's other refunds.
  const facts = (await db.query<{ files: number; played: string; audio: string; photobook: boolean; past: number }>(
    `select (select count(*)::int from public.file_downloads d where d.order_id = $1) as files,
            coalesce((select sum(least(coalesce(pp.position_ms, 0), coalesce(t.duration_ms, 0)))
                        from public.order_items i join public.tracks t on t.id = i.track_id
                        left join public.playback_progress pp on pp.user_id = $2 and pp.track_id = i.track_id
                       where i.order_id = $1), 0)::text as played,
            coalesce((select sum(coalesce(t.duration_ms, 0)) from public.order_items i join public.tracks t on t.id = i.track_id
                       where i.order_id = $1), 0)::text as audio,
            (select p.kind in ('premium','photobook') from public.products p join public.orders o on o.product_id = p.id where o.id = $1) as photobook,
            (select count(*)::int from public.orders o2
              where o2.environment = $3 and o2.id <> $1 and o2.state in ('refunded','partially_refunded','revoked')
                and (o2.user_id = coalesce((select g.buyer_id from public.gifts g where g.order_id = $1), $2::uuid)
                  or exists (select 1 from public.gifts g2 where g2.order_id = o2.id
                              and g2.buyer_id = coalesce((select g.buyer_id from public.gifts g where g.order_id = $1), $2::uuid)))) as past`,
    [id, row.user_id, env],
  )).rows[0];
  const summary = mapSummary(row);
  return {
    ...summary,
    environment: row.environment as AdminOrderDetail["environment"],
    externalTxId: (row.external_tx_id as string | null) ?? null,
    providerSessionId: (row.provider_session_id as string | null) ?? null,
    updatedAt: iso(row.updated_at as Date) as string,
    reviewedAt: iso(row.reviewed_at as Date | null),
    reviewedByEmail: (row.reviewed_by_email as string | null) ?? null,
    recheckRequestedAt: iso(row.recheck_requested_at as Date | null),
    recheckedAt: iso(row.rechecked_at as Date | null),
    recheckNote: (row.recheck_note as string | null) ?? null,
    items: items.rows.map((i) => ({
      trackId: i.track_id as string,
      title: i.title as string,
      grantedAt: iso(i.granted_at as Date | null),
      revokedAt: iso(i.revoked_at as Date | null),
      revokedReason: (i.revoked_reason as string | null) ?? null,
      alsoOwnedElsewhere: i.elsewhere as boolean,
    })),
    activeLicenses: lic.rows[0]?.n ?? 0,
    photobookMark: mark
      ? { code: formatMarkCode(mark.code), state: mark.state as NonNullable<AdminOrderDetail["photobookMark"]>["state"], copies: mark.copies }
      : null,
    refundGuide: refundGuide(
      {
        provider: summary.provider,
        state: summary.state,
        paidAt: summary.paidAt,
        filesSaved: facts?.files ?? 0,
        playedMs: Number(facts?.played ?? 0),
        audioMs: Number(facts?.audio ?? 0),
        hasPhotobook: facts?.photobook ?? false,
        pastRefunds: facts?.past ?? 0,
        giftReceived: gift?.claimed_at != null,
        giftCanceled: gift?.canceled_at != null,
      },
      now,
    ),
    gift: gift
      ? { buyerEmail: gift.buyer_email, state: gift.state, claimedAt: iso(gift.claimed_at), canceledAt: iso(gift.canceled_at), expiresAt: iso(gift.expires_at) }
      : null,
    events: ev.rows.map(mapEvent),
  };
}

export type EventFilter = "attention" | "dead" | "retry" | "support";
export async function loadBillingEvents(db: Db, env: BillingEnvironment, status: EventFilter): Promise<AdminBillingEvent[]> {
  const cond = {
    attention: `(status in ('dead','retry') or (${SUPPORT_EVENT_SQL}))`,
    dead: "status = 'dead'",
    retry: "status = 'retry'",
    support: SUPPORT_EVENT_SQL,
  }[status];
  const r = await db.query(`select ${EVENT_COLS} from public.billing_events where environment = $1 and ${cond} order by received_at desc limit 200`, [env]);
  return r.rows.map(mapEvent);
}

export async function billingAttention(db: Db, env: BillingEnvironment): Promise<AdminBillingAttention> {
  const r = await db.query<{ dead: number; retry: number; support: number; review: number; stale: number }>(
    `select (select count(*)::int from public.billing_events where environment = $1 and status = 'dead') as dead,
            (select count(*)::int from public.billing_events where environment = $1 and status = 'retry') as retry,
            (select count(*)::int from public.billing_events where environment = $1 and ${SUPPORT_EVENT_SQL}) as support,
            (select count(*)::int from public.orders where environment = $1 and needs_review) as review,
            (select count(*)::int from public.orders where environment = $1 and provider = 'stripe' and state in ('created','pending')
                and updated_at < now() - interval '1 hour') as stale`,
    [env],
  );
  const a = r.rows[0];
  return { deadEvents: a?.dead ?? 0, retryEvents: a?.retry ?? 0, supportEvents: a?.support ?? 0, needsReview: a?.review ?? 0, staleCheckouts: a?.stale ?? 0 };
}
