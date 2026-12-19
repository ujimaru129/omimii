import { type AdminAuditPage, type AdminAuditQuery, AUDIT_PAGE_SIZE, AUDIT_VIEW_ACTIONS, type AuditEntityKind, type AuditEntityRef } from "@mimii/domain";
import type { Db } from "./db";

const iso = (d: unknown) => (d instanceof Date ? d.toISOString() : d == null ? null : String(d));

/**
 * What an entry's entity_id names, looked up by id in the tables the CMS works on (ids are UUIDs, unique across
 * tables). `ref` is the id of the page to open (a photo opens its product, a contract its cast, ...).
 */
const ENTITY_SQL = `
  select * from (
    select 'product' as kind, p.title as name, p.id::text as ref from public.products p where p.id = x.uid
    union all select 'cast', c.name, c.id::text from public.casts c where c.id = x.uid
    union all select 'track', t.title, t.id::text from public.tracks t where t.id = x.uid
    union all select 'order', p.title, o.id::text from public.orders o join public.products p on p.id = o.product_id where o.id = x.uid
    union all select 'card_batch', b.ref || ' ' || b.label, null from public.card_batches b where b.id = x.uid
    union all select 'card', b.ref || '-' || lpad(cc.serial::text, 4, '0'), null from public.card_codes cc join public.card_batches b on b.id = cc.batch_id where cc.id = x.uid
    union all select 'card_sale', b.ref || ' ' || b.label, null from public.card_sales s join public.card_batches b on b.id = s.batch_id where s.id = x.uid
    union all select 'shop_item', i.title, i.id::text from public.shop_items i where i.id = x.uid
    union all select 'shop_prize', i.title || ' ' || z.rank_label, i.id::text from public.lottery_prizes z join public.shop_items i on i.id = z.item_id where z.id = x.uid
    union all select 'shop_order', i.title, null from public.shop_orders so join public.shop_items i on i.id = so.item_id where so.id = x.uid
    union all select 'agency', a.name, null from public.agencies a where a.id = x.uid
    union all select 'asset', t.title, t.id::text from public.assets s join public.tracks t on t.id = s.track_id where s.id = x.uid
    union all select 'photo', p.title, p.id::text from public.photos ph join public.products p on p.id = ph.product_id where ph.id = x.uid
    union all select 'bonus', p.title || ' ' || coalesce(bi.title, ''), p.id::text from public.bonus_items bi join public.products p on p.id = bi.product_id where bi.id = x.uid
    union all select 'contract', c.name, c.id::text from public.cast_contracts k join public.casts c on c.id = k.cast_id where k.id = x.uid
    union all select 'payout_report', r.filename, null from public.payout_reports r where r.id = x.uid
    union all select 'royalty_adjustment', c.name, to_char(a.month, 'YYYY-MM') from public.royalty_adjustments a join public.casts c on c.id = a.cast_id where a.id = x.uid
  ) e limit 1`;

function entityRef(kind: AuditEntityKind, name: string, ref: string | null): AuditEntityRef {
  const href = (() => {
    switch (kind) {
      case "product": case "order": case "photo": case "bonus": return ref ? `/admin/${kind === "order" ? "orders" : "products"}/${ref}` : null;
      case "cast": case "contract": return ref ? `/admin/casts/${ref}` : null;
      case "track": case "asset": return ref ? `/admin/tracks/${ref}` : null;
      case "shop_item": case "shop_prize": return ref ? `/admin/shop/${ref}` : null;
      case "shop_order": return "/admin/shop/orders";
      case "card_batch": case "card": case "card_sale": return "/admin/cards";
      case "agency": return "/admin/payees";
      case "payout_report": return "/admin/payouts";
      case "royalty_adjustment": return ref ? `/admin/royalties?month=${ref}` : "/admin/royalties";
    }
  })();
  return { kind, name, href };
}

/**
 * One page of the audit log, newest first, filtered (GET /v1/admin/audit; admin only, checked by the caller).
 * hideViews drops successful views (AUDIT_VIEW_ACTIONS); refused views stay.
 */
export async function loadAuditPage(db: Db, q: AdminAuditQuery): Promise<AdminAuditPage> {
  const where: string[] = [];
  const args: unknown[] = [];
  const arg = (v: unknown) => { args.push(v); return `$${args.length}`; };
  if (q.before) where.push(`l.id < ${arg(q.before)}`);
  if (q.action?.endsWith(".*")) where.push(`l.action like ${arg(`${q.action.slice(0, -2)}.%`)}`); // [a-z_] only: no wildcards to escape
  else if (q.action) where.push(`l.action = ${arg(q.action)}`);
  if (q.actor) where.push(`l.actor = ${arg(q.actor)}::uuid`);
  if (q.from) where.push(`l.created_at >= (${arg(q.from)}::date)::timestamp at time zone 'Asia/Tokyo'`);
  if (q.to) where.push(`l.created_at < (${arg(q.to)}::date + 1)::timestamp at time zone 'Asia/Tokyo'`);
  if (q.hideViews) where.push(`not (l.outcome = 'ok' and l.action = any(${arg(AUDIT_VIEW_ACTIONS)}::text[]))`);
  const r = await db.query(
    `select l.id, l.actor, u.email as actor_email, l.action, l.outcome, l.entity_id, l.detail, l.created_at,
            e.kind as entity_kind, e.name as entity_name, e.ref as entity_ref
       from public.audit_logs l
       left join auth.users u on u.id = l.actor
       cross join lateral (select case when l.entity_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                       then l.entity_id::uuid end as uid) x
       left join lateral (${ENTITY_SQL}) e on x.uid is not null
      ${where.length ? `where ${where.join(" and ")}` : ""}
      order by l.id desc limit ${AUDIT_PAGE_SIZE + 1}`,
    args,
  );
  const actors = await db.query(
    `select distinct s.user_id as id, u.email from public.staff_roles s left join auth.users u on u.id = s.user_id order by u.email nulls last`,
  );
  const rows = r.rows.slice(0, AUDIT_PAGE_SIZE);
  return {
    items: rows.map((a) => ({
      id: Number(a.id), actor: a.actor, actorEmail: a.actor_email ?? null, action: a.action, outcome: a.outcome, entityId: a.entity_id,
      detail: a.detail, createdAt: iso(a.created_at) as string,
      entity: a.entity_kind ? entityRef(a.entity_kind as AuditEntityKind, a.entity_name ?? "", a.entity_ref ?? null) : null,
    })),
    actors: actors.rows.map((x) => ({ id: x.id, email: x.email ?? null })),
    hasMore: r.rows.length > AUDIT_PAGE_SIZE,
  };
}
