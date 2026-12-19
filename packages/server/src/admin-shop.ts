import {
  type AdminShopItem, AdminShopItemSave, type AdminShopOrder, AdminLotteryPrizeSave, AdminShopStock, AdminShopSku,
  AdminClearBirthMonth, AdminShipment, AdminShipmentHold, AdminShipmentTracking, AdminBonusLotteryOnly, PHOTOBOOK_MARK_CODE, ShopShipping, type StaffRole,
} from "@mimii/domain";
import { z } from "zod";
import type { AuthUser } from "./auth";
import type { Db } from "./db";
import { AppError } from "./errors";
import { json, readJson } from "./http";

/**
 * CMS for goods and lotteries (ADR-0031). Every write goes through a SECURITY-checked SQL function
 * (assert_staff + audit). Editors build drafts; only an admin publishes or sets store products;
 * shipping labels are support / finance data. The UI hiding a button is never the check.
 */
type Route = { method: string; pattern: string[]; run: (req: Request, p: Record<string, string>) => Promise<Response> };
type Staff = (req: Request, roles: StaffRole[], action: string) => Promise<AuthUser>;

const uuid = z.uuid();
const iso = (d: Date | string | null | undefined) => (d == null ? null : new Date(d).toISOString());
const FulfilmentFilter = z.enum(["to_ship", "hold", "shipped", "review", "all"]);

async function loadItems(db: Db, id: string | null): Promise<AdminShopItem[]> {
  const r = await db.query(
    `select i.*,
            coalesce((select json_agg(json_build_object('id', lp.id, 'position', lp.position, 'rankLabel', lp.rank_label, 'title', lp.title,
                        'description', lp.description, 'quantityTotal', lp.quantity_total, 'quantityLeft', lp.quantity_left,
                        'imageUrl', lp.image_url, 'imageApproved', lp.image_approved, 'bonusId', lp.bonus_id, 'bonusTitle', b.title,
                        'lastOne', lp.last_one) order by lp.position)
                       from public.lottery_prizes lp left join public.bonus_items b on b.id = lp.bonus_id where lp.item_id = i.id), '[]') as prizes,
            coalesce((select json_agg(json_build_object('provider', s.provider, 'externalId', s.external_id, 'environment', s.environment,
                        'draws', s.draws, 'active', s.active) order by s.created_at)
                       from public.shop_skus s where s.item_id = i.id), '[]') as skus,
            (select count(*)::int from public.shop_orders o where o.item_id = i.id and o.state in ('paid','partially_refunded')) as paid_orders,
            (select coalesce(sum(o.quantity), 0)::int from public.shop_orders o where o.item_id = i.id and o.state in ('paid','partially_refunded')
                and o.stock_state = 'committed') as sold_units,
            (select coalesce(sum(o.quantity), 0)::int from public.shop_orders o where o.item_id = i.id and o.stock_state = 'reserved') as held_units
       from public.shop_items i
      where $1::uuid is null or i.id = $1
      order by i.status = 'draft' desc, coalesce(i.published_at, i.created_at) desc
      limit 200`,
    [id],
  );
  return r.rows.map((i) => ({
    id: i.id, slug: i.slug, kind: i.kind, lotteryMode: i.lottery_mode, title: i.title, description: i.description, notes: i.notes,
    castId: i.cast_id, productId: i.product_id, priceJpy: i.price_jpy, shippingJpy: i.shipping_jpy, maxPerOrder: i.max_per_order,
    shipsNote: i.ships_note, stockTotal: i.stock_total, stockLeft: i.stock_left, status: i.status,
    saleStartsAt: iso(i.sale_starts_at), saleEndsAt: iso(i.sale_ends_at), imageUrl: i.image_url, imageApproved: i.image_approved,
    publishedAt: iso(i.published_at), prizes: i.prizes, skus: i.skus,
    paidOrders: i.paid_orders, soldUnits: i.sold_units, heldUnits: i.held_units,
  }));
}

async function loadOrders(db: Db, environment: string, filter: z.infer<typeof FulfilmentFilter>, itemId: string | null, code: string | null = null): Promise<AdminShopOrder[]> {
  const where = {
    to_ship: "o.fulfilment = 'to_ship'",
    hold: "o.fulfilment = 'hold'",
    shipped: "o.fulfilment = 'shipped'",
    review: "o.needs_review",
    all: "o.state not in ('created')",
  }[filter];
  // A purchase code read from a leaked wallpaper prize (B39) finds its order whatever the filter.
  const r = await db.query(
    `select o.*, i.title as item_title, i.kind, (select m.code from public.shop_marks m where m.order_id = o.id) as mark_code,
            (select count(*)::int from public.shop_orders co where co.cart_id = o.cart_id) as cart_lines,
            (select c.shipping_jpy from public.shop_carts c where c.id = o.cart_id) as cart_shipping,
            coalesce((select json_agg(json_build_object('seq', d.seq, 'rankLabel', lp.rank_label, 'title', lp.title, 'lastOne', lp.last_one, 'revoked', d.revoked_at is not null) order by d.seq)
                       from public.lottery_draws d join public.lottery_prizes lp on lp.id = d.prize_id where d.order_id = o.id), '[]') as draws
       from public.shop_orders o join public.shop_items i on i.id = o.item_id
      where o.environment = $1 and ($2::uuid is null or o.item_id = $2)
        and (case when $3::text is null then ${where}
                  else exists (select 1 from public.shop_marks m where m.order_id = o.id and m.code = $3) end)
      order by o.paid_at nulls last, o.cart_id nulls first, o.created_at
      limit 500`,
    [environment, itemId, code],
  );
  return r.rows.map((o) => {
    const ship = ShopShipping.safeParse(o.shipping);
    return {
      id: o.id, itemId: o.item_id, itemTitle: o.item_title, kind: o.kind, provider: o.provider, state: o.state, quantity: o.quantity,
      amount: Number(o.amount_minor), fulfilment: o.fulfilment, stockState: o.stock_state, needsReview: o.needs_review,
      reviewNote: o.review_note, shipping: ship.success ? ship.data : null, shippingPurged: o.shipping_purged_at !== null,
      draws: o.draws, paidAt: iso(o.paid_at), shippedAt: iso(o.shipped_at), trackingNote: o.tracking_note,
      carrier: o.carrier, trackingNumber: o.tracking_number,
      purchaseCode: o.mark_code ? `${o.mark_code.slice(0, 4)}-${o.mark_code.slice(4)}` : null,
      cart: o.cart_id ? { id: o.cart_id, lines: o.cart_lines, shippingJpy: o.cart_shipping } : null,
      createdAt: iso(o.created_at) ?? "",
    };
  });
}

/** How many orders each fulfilment filter holds (the CMS shows 「発送待ち（3）」). Same conditions as loadOrders. */
async function countOrders(db: Db, environment: string, itemId: string | null): Promise<Record<z.infer<typeof FulfilmentFilter>, number>> {
  const r = await db.query(
    `select count(*) filter (where o.fulfilment = 'to_ship')::int as to_ship,
            count(*) filter (where o.fulfilment = 'hold')::int as hold,
            count(*) filter (where o.fulfilment = 'shipped')::int as shipped,
            count(*) filter (where o.needs_review)::int as review,
            count(*) filter (where o.state not in ('created'))::int as "all"
       from public.shop_orders o
      where o.environment = $1 and ($2::uuid is null or o.item_id = $2)`,
    [environment, itemId],
  );
  const c = r.rows[0];
  return { to_ship: c.to_ship, hold: c.hold, shipped: c.shipped, review: c.review, all: c.all };
}

export function shopAdminRoutes(deps: { db: Db; environment: string; shopEnabled?: boolean }, staff: Staff): Route[] {
  const db = deps.db;
  const E: StaffRole[] = ["editor"];
  const A: StaffRole[] = ["admin"];
  const S: StaffRole[] = ["support", "finance"];
  const save = (actor: string, id: string | null, b: z.infer<typeof AdminShopItemSave>) =>
    db.query<{ id: string }>(
      "select public.admin_save_shop_item($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) as id",
      [actor, id, b.slug, b.kind, b.lotteryMode, b.title, b.description, b.notes, b.castId, b.productId, b.priceJpy, b.shippingJpy,
        b.maxPerOrder, b.shipsNote, b.saleStartsAt, b.saleEndsAt],
    );
  const savePrize = (actor: string, id: string | null, item: string, b: z.infer<typeof AdminLotteryPrizeSave>) =>
    db.query<{ id: string }>(
      "select public.admin_save_lottery_prize($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as id",
      [actor, id, item, b.position, b.rankLabel, b.title, b.description, b.quantity, b.bonusId, b.lastOne],
    );

  return [
    {
      method: "GET", pattern: ["shop", "items"], run: async (req) => {
        await staff(req, [...E, ...S], "shop.items_read");
        return json({ enabled: deps.shopEnabled === true, items: await loadItems(db, null) });
      },
    },
    {
      method: "GET", pattern: ["shop", "items", ":id"], run: async (req, p) => {
        await staff(req, [...E, ...S], "shop.items_read");
        const item = (await loadItems(db, uuid.parse(p.id)))[0];
        if (!item) throw new AppError("not_found", "shop item");
        return json(item);
      },
    },
    {
      method: "POST", pattern: ["shop", "items"], run: async (req) => {
        const user = await staff(req, E, "shop.item_create");
        const b = await readJson(req, AdminShopItemSave);
        const r = await save(user.id, null, b);
        return json({ id: r.rows[0]?.id }, 201);
      },
    },
    {
      method: "PUT", pattern: ["shop", "items", ":id"], run: async (req, p) => {
        const user = await staff(req, E, "shop.item_update");
        const b = await readJson(req, AdminShopItemSave);
        await save(user.id, uuid.parse(p.id), b);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["shop", "items", ":id", "publish"], run: async (req, p) => {
        const user = await staff(req, A, "shop.item_publish");
        await db.query("select public.admin_publish_shop_item($1,$2)", [user.id, uuid.parse(p.id)]);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["shop", "items", ":id", "close"], run: async (req, p) => {
        const user = await staff(req, E, "shop.item_close");
        await db.query("select public.admin_close_shop_item($1,$2)", [user.id, uuid.parse(p.id)]);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["shop", "items", ":id", "stock"], run: async (req, p) => {
        const user = await staff(req, E, "shop.stock_adjust");
        const b = await readJson(req, AdminShopStock);
        const r = await db.query<{ n: number }>("select public.admin_adjust_shop_stock($1,$2,$3,$4) as n", [user.id, uuid.parse(p.id), b.delta, b.reason]);
        return json({ stockLeft: r.rows[0]?.n });
      },
    },
    {
      method: "POST", pattern: ["shop", "items", ":id", "skus"], run: async (req, p) => {
        const user = await staff(req, A, "shop.sku_set");
        const b = await readJson(req, AdminShopSku);
        await db.query("select public.admin_set_shop_sku($1,$2,$3,$4,$5,$6,$7)", [user.id, uuid.parse(p.id), b.provider, b.externalId, b.environment, b.draws, b.active]);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["shop", "items", ":id", "prizes"], run: async (req, p) => {
        const user = await staff(req, E, "shop.prize_save");
        const b = await readJson(req, AdminLotteryPrizeSave);
        const r = await savePrize(user.id, null, uuid.parse(p.id), b);
        return json({ id: r.rows[0]?.id }, 201);
      },
    },
    {
      method: "PUT", pattern: ["shop", "items", ":id", "prizes", ":prize"], run: async (req, p) => {
        const user = await staff(req, E, "shop.prize_save");
        const b = await readJson(req, AdminLotteryPrizeSave);
        await savePrize(user.id, uuid.parse(p.prize), uuid.parse(p.id), b);
        return json({ ok: true });
      },
    },
    {
      method: "DELETE", pattern: ["shop", "items", ":id", "prizes", ":prize"], run: async (req, p) => {
        const user = await staff(req, E, "shop.prize_delete");
        await db.query("select public.admin_delete_lottery_prize($1,$2)", [user.id, uuid.parse(p.prize)]);
        return json({ ok: true });
      },
    },
    // ------------------------------------------------------------- fulfilment (customer data)
    {
      method: "GET", pattern: ["shop", "orders"], run: async (req) => {
        await staff(req, S, "shop.orders_read");
        const q = new URL(req.url).searchParams;
        const filter = FulfilmentFilter.parse(q.get("filter") ?? "to_ship");
        const item = q.get("item");
        const code = q.get("code");
        if (code !== null && !PHOTOBOOK_MARK_CODE.test(code)) throw new AppError("invalid_input", "purchase code must look like XXXX-XXXX");
        const itemId = item ? uuid.parse(item) : null;
        return json({
          orders: await loadOrders(db, deps.environment, filter, itemId, code ? code.replace("-", "").toUpperCase() : null),
          counts: await countOrders(db, deps.environment, itemId),
        });
      },
    },
    {
      method: "POST", pattern: ["shop", "orders", ":id", "ship"], run: async (req, p) => {
        const user = await staff(req, S, "shop.ship");
        const b = await readJson(req, AdminShipment);
        await db.query("select public.admin_mark_shipped($1,$2,$3,$4,$5)", [user.id, uuid.parse(p.id), b.note ?? null, b.carrier ?? null, b.trackingNumber ?? null]);
        return json({ ok: true });
      },
    },
    {
      // A cart (B41) goes in one parcel: every line waiting for shipment is marked shipped together.
      method: "POST", pattern: ["shop", "carts", ":id", "ship"], run: async (req, p) => {
        const user = await staff(req, S, "shop.ship");
        const b = await readJson(req, AdminShipment);
        const r = await db.query<{ n: number }>("select public.admin_mark_cart_shipped($1,$2,$3,$4,$5) as n",
          [user.id, uuid.parse(p.id), b.note ?? null, b.carrier ?? null, b.trackingNumber ?? null]);
        return json({ ok: true, shipped: r.rows[0]?.n ?? 0 });
      },
    },
    {
      // A buyer declared a wrong birth month (B37): support clears it so they can declare again.
      method: "POST", pattern: ["shop", "buyers", ":id", "clear-birth-month"], run: async (req, p) => {
        const user = await staff(req, ["support"], "shop.birth_month_clear");
        const b = await readJson(req, AdminClearBirthMonth);
        await db.query("select public.admin_clear_birth_month($1,$2,$3)", [user.id, uuid.parse(p.id), b.reason]);
        return json({ ok: true });
      },
    },
    {
      // Corrects the carrier / tracking number of a shipped order (B40).
      method: "POST", pattern: ["shop", "orders", ":id", "tracking"], run: async (req, p) => {
        const user = await staff(req, S, "shop.tracking");
        const b = await readJson(req, AdminShipmentTracking);
        await db.query("select public.admin_set_tracking($1,$2,$3,$4)", [user.id, uuid.parse(p.id), b.carrier, b.trackingNumber]);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["shop", "orders", ":id", "hold"], run: async (req, p) => {
        const user = await staff(req, S, "shop.hold");
        const b = await readJson(req, AdminShipmentHold);
        await db.query("select public.admin_hold_shipment($1,$2,$3,$4)", [user.id, uuid.parse(p.id), b.hold, b.note ?? null]);
        return json({ ok: true });
      },
    },
    {
      method: "POST", pattern: ["bonuses", ":id", "lottery-only"], run: async (req, p) => {
        const user = await staff(req, E, "bonus.lottery_only");
        const b = await readJson(req, AdminBonusLotteryOnly);
        await db.query("select public.admin_set_bonus_lottery_only($1,$2,$3)", [user.id, uuid.parse(p.id), b.lotteryOnly]);
        return json({ ok: true });
      },
    },
  ];
}
