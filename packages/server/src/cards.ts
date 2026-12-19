import { createHmac, randomUUID } from "node:crypto";
import {
  type AdminCard,
  type AdminCardBatch,
  AdminCardBatchCreate,
  AdminCardReason,
  type AdminCardSale,
  AdminCardSaleCreate,
  type AdminCardSalesSummary,
  type CardRoyaltyRate,
  CardRoyaltyRateUpdate,
  CARD_SALE_CHANNEL_LABEL,
  type CardCheckResponse,
  CardCodeRequest,
  CardRedeemOutcome,
  type CardRedeemResponse,
  CardState,
  type GiftProduct,
  MonthParam,
  type StaffRole,
  cardCodeHash,
  cardNumber,
  cardRedeemPageUrl,
  cardRedeemUrl,
  csvText,
  deriveCardCode,
  formatCardCode,
  normalizeCardCode,
  parseCardNumber,
} from "@mimii/domain";
import { z } from "zod";
import type { ApiDeps } from "./api";
import { type AuthUser, optionalUser, requireUser } from "./auth";
import { type Db, withTx } from "./db";
import { AppError } from "./errors";
import { PRODUCT_COLS, type ProductRow, product } from "./gifts";
import { handle, json, readJson, type Handler } from "./http";
import { clientAddress } from "./insights";
import { rateLimit } from "./ratelimit";

/**
 * Download cards (ADR-0040). A card sold offline carries a code; a signed-in user redeems it on the Web
 * and the product is in their library (the app shows it; the app never asks for a code: App Store 3.1.1).
 * The grant is made by apply_verified_purchase inside redeem_card(), after the database matched an
 * unused card this server issued. Codes are derived from CARD_CODE_SECRET and never stored.
 */
type CardDeps = Pick<ApiDeps, "db" | "log" | "verifyJwt" | "environment" | "previewBaseUrl" | "downloadCardsEnabled" | "cardCodeSecret">;

const uuid = z.uuid();
const iso = (d: Date | string | null | undefined) => (d == null ? null : new Date(d).toISOString());

/** The calendar day in Japan (YYYY-MM-DD) of an instant: expiry is "until the end of this day" in JST. */
const jstDate = (iso: string) => new Date(new Date(iso).getTime() + 9 * 3_600_000).toISOString().slice(0, 10);

function enabled(deps: CardDeps): Uint8Array {
  if (!deps.downloadCardsEnabled) throw new AppError("not_found", "download cards are not enabled", undefined, "feature_disabled");
  return secretOf(deps.cardCodeSecret);
}

function secretOf(secret: Uint8Array | undefined): Uint8Array {
  if (!secret || secret.length < 32) throw new AppError("unavailable", "download cards are not configured (CARD_CODE_SECRET)");
  return secret;
}

async function readCode(req: Request): Promise<string | null> {
  return normalizeCardCode((await readJson(req, CardCodeRequest)).code);
}

async function productOf(db: Db, productId: string, deps: Pick<CardDeps, "previewBaseUrl">): Promise<GiftProduct | null> {
  const r = (await db.query<ProductRow>(
    `select ${PRODUCT_COLS} from public.products p join public.casts c on c.id = p.cast_id where p.id = $1`,
    [productId],
  )).rows[0];
  return r ? product(r, deps) : null;
}

/** States in which the page may show which work the card is for. */
const SHOWS_PRODUCT = new Set<CardState>(["ready", "already_owned", "redeemed_by_you"]);

/**
 * POST /v1/cards/check {code} — what this card is. No sign-in needed (the visitor may not have an account
 * yet); with one, it also says whether they already own the work. The code is in the body, never a URL.
 */
export function checkCard(deps: CardDeps): Handler {
  return handle(async (req) => {
    const secret = enabled(deps);
    const subject = createHmac("sha256", secret).update(`cardcheck:${clientAddress(req)}`).digest("base64url").slice(0, 22);
    await rateLimit(deps.db, "cardCheck", subject);
    await rateLimit(deps.db, "cardCheckAll", "all");
    const user = await optionalUser(req, deps.verifyJwt);
    const code = await readCode(req);
    const none: CardCheckResponse = { state: "not_found", product: null, expiresAt: null };
    if (!code) return json(none);
    const r = (await deps.db.query<{ state: string; expires_at: Date | null; product_id: string }>(
      `select public.card_state(cc.id, $3) as state, b.expires_at, b.product_id
         from public.card_codes cc join public.card_batches b on b.id = cc.batch_id
        where cc.code_hash = $1 and b.environment = $2`,
      [await cardCodeHash(code), deps.environment, user?.id ?? null],
    )).rows[0];
    if (!r) return json(none);
    const state = CardState.parse(r.state);
    const shown = SHOWS_PRODUCT.has(state);
    return json({
      state,
      product: shown ? await productOf(deps.db, r.product_id, deps) : null,
      expiresAt: shown ? iso(r.expires_at) : null,
    } satisfies CardCheckResponse);
  }, deps.log);
}

/** POST /v1/cards/redeem {code} — receive the work: it is in the signed-in user's library (Web and app). */
export function redeemCard(deps: CardDeps): Handler {
  return handle(async (req) => {
    enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    await rateLimit(deps.db, "cardRedeem", user.id);
    const code = await readCode(req);
    if (!code) return json({ outcome: "not_found", product: null } satisfies CardRedeemResponse);
    const r = (await deps.db.query<{ outcome: string; order_id: string | null; product_id: string | null }>(
      "select * from public.redeem_card($1,$2,$3)",
      [await cardCodeHash(code), user.id, deps.environment],
    )).rows[0];
    const outcome = CardRedeemOutcome.parse(r?.outcome ?? "not_found");
    const shown = outcome === "redeemed" || outcome === "redeemed_by_you" || outcome === "already_owned";
    if (outcome === "redeemed") deps.log?.("card redeemed", { orderId: r?.order_id });
    return json({
      outcome,
      product: shown && r?.product_id ? await productOf(deps.db, r.product_id, deps) : null,
    } satisfies CardRedeemResponse);
  }, deps.log);
}

// ------------------------------------------------------------------------------------------ admin
type Route = { method: string; pattern: string[]; run: (req: Request, p: Record<string, string>) => Promise<Response> };
type Staff = (req: Request, roles: StaffRole[], action: string) => Promise<AuthUser>;
export interface CardAdminDeps {
  db: Db;
  environment: string;
  webBaseUrl?: string | undefined;
  downloadCardsEnabled?: boolean | undefined;
  cardCodeSecret?: Uint8Array | undefined;
}

const F: StaffRole[] = ["finance"];
const S: StaffRole[] = ["support", "finance"];
const audit = (q: Pick<Db, "query">, actor: string, action: string, entity: string | null, detail: unknown) =>
  q.query("select public.audit($1,$2,$3,$4)", [actor, action, entity, JSON.stringify(detail ?? {})]);

async function loadBatches(db: Db, env: string, id: string | null = null): Promise<AdminCardBatch[]> {
  const r = await db.query(
    `select b.*, p.title as product_title, p.kind as product_kind, u.email as created_by_email,
            count(cc.*) filter (where cc.state = 'redeemed')::int as redeemed,
            count(cc.*) filter (where cc.state = 'voided')::int as voided,
            count(cc.*) filter (where cc.state = 'revoked')::int as revoked,
            -- The same count admin_record_card_sale() checks a sale against: cards voided one by one before any batch void.
            count(cc.*) filter (where cc.state = 'voided' and cc.voided_at is not null
                                  and (b.voided_at is null or cc.voided_at < b.voided_at))::int as voided_before_batch,
            (select coalesce(sum(case when s.kind = 'sale' then s.quantity else -s.quantity end), 0)::int
               from public.card_sales s where s.batch_id = b.id) as sold,
            (select coalesce(sum(case when s.kind = 'sale' then 1 else -1 end * s.quantity::bigint * s.unit_amount_jpy), 0)::bigint
               from public.card_sales s where s.batch_id = b.id) as sold_amount
       from public.card_batches b
       join public.products p on p.id = b.product_id
       left join auth.users u on u.id = b.created_by
       left join public.card_codes cc on cc.batch_id = b.id
      where b.environment = $1 and ($2::uuid is null or b.id = $2)
      group by b.id, p.title, p.kind, u.email
      order by b.created_at desc
      limit 500`,
    [env, id],
  );
  return r.rows.map((b) => ({
    id: b.id, ref: b.ref, label: b.label, productId: b.product_id, productTitle: b.product_title, productKind: b.product_kind,
    quantity: b.quantity, unitPriceJpy: b.unit_price_jpy, expiresAt: iso(b.expires_at), createdAt: iso(b.created_at) as string,
    createdByEmail: b.created_by_email ?? null, voidedAt: iso(b.voided_at), voidReason: b.void_reason,
    redeemed: b.redeemed, voided: b.voided, revoked: b.revoked,
    sold: b.sold, soldAmount: Number(b.sold_amount), sellable: b.quantity - b.voided_before_batch,
  }));
}

async function loadSales(db: Db, env: string, batchId: string, id: string | null = null): Promise<AdminCardSale[]> {
  const r = await db.query(
    `select s.*, to_char(s.sold_on, 'YYYY-MM-DD') as day, to_char(s.booked_on, 'YYYY-MM-DD') as booked, u.email as created_by_email,
            exists (select 1 from public.royalty_entries e where e.card_sale_id = s.id) as locked
       from public.card_sales s left join auth.users u on u.id = s.created_by
      where s.environment = $1 and s.batch_id = $2 and ($3::uuid is null or s.id = $3)
      order by s.booked_on desc, s.sold_on desc, s.created_at desc`,
    [env, batchId, id],
  );
  return r.rows.map((x) => ({
    id: x.id, batchId: x.batch_id, kind: x.kind, channel: x.channel, soldOn: x.day, bookedOn: x.booked, quantity: x.quantity,
    unitAmountJpy: x.unit_amount_jpy, amount: (x.kind === "return" ? -1 : 1) * x.quantity * x.unit_amount_jpy,
    counterparty: x.counterparty, note: x.note, royaltyBps: x.royalty_bps, createdAt: iso(x.created_at) as string, createdByEmail: x.created_by_email ?? null,
    locked: x.locked,
  }));
}

/** The card rate in force for a batch's work today (the form's default), or null without a contract. */
async function batchRate(db: Db, batchId: string): Promise<{ royaltyBps: number | null; cardRoyaltyBps: number | null } | null> {
  const k = (await db.query(
    `select k.royalty_bps, k.card_royalty_bps
       from public.card_batches b join public.products p on p.id = b.product_id
       join lateral (select * from public.cast_contracts c where c.cast_id = p.cast_id and c.starts_at <= now()
                      order by c.starts_at desc limit 1) k on true
      where b.id = $1`,
    [batchId],
  )).rows[0];
  return k ? { royaltyBps: k.royalty_bps, cardRoyaltyBps: k.card_royalty_bps } : null;
}

/** Each talent's current contract and its card rate (the royalty screen). */
async function loadCardRates(db: Db): Promise<CardRoyaltyRate[]> {
  const r = await db.query(
    `select c.id as cast_id, c.name, a.name as agency_name, k.id as contract_id, k.royalty_bps, k.card_royalty_bps
       from public.casts c
       join lateral (select * from public.cast_contracts x where x.cast_id = c.id and x.starts_at <= now()
                      order by x.starts_at desc limit 1) k on true
       left join public.agencies a on a.id = k.agency_id
      order by c.name`,
  );
  return r.rows.map((x) => ({
    castId: x.cast_id, name: x.name, agencyName: x.agency_name ?? null, contractId: x.contract_id,
    royaltyBps: x.royalty_bps, cardRoyaltyBps: x.card_royalty_bps,
  }));
}

/** Shop and event names recorded before, most recent first: offered as suggestions so one shop keeps one name. */
async function loadCounterparties(db: Db, env: string): Promise<string[]> {
  const r = await db.query<{ n: string }>(
    `select n from (
       select normalize(btrim(counterparty), NFKC) as n, max(created_at) as at
         from public.card_sales where environment = $1 and counterparty is not null group by 1
     ) x where n <> '' order by at desc limit 100`,
    [env],
  );
  return r.rows.map((x) => x.n);
}

/** month: YYYY-MM or "all". Grouped by channel, shop or event (trimmed, NFKC) and batch. */
async function loadSalesSummary(db: Db, env: string, month: string): Promise<AdminCardSalesSummary> {
  const from = month === "all" ? null : `${month}-01`;
  const r = await db.query(
    `select s.channel, nullif(normalize(btrim(coalesce(s.counterparty, '')), NFKC), '') as cp,
            b.id as batch_id, b.ref, b.label, p.title,
            coalesce(sum(s.quantity) filter (where s.kind = 'sale'), 0)::int as sold,
            coalesce(sum(s.quantity) filter (where s.kind = 'return'), 0)::int as returned,
            sum(case when s.kind = 'sale' then 1 else -1 end * s.quantity::bigint * s.unit_amount_jpy)::bigint as amount
       from public.card_sales s
       join public.card_batches b on b.id = s.batch_id
       join public.products p on p.id = b.product_id
      where s.environment = $1 and ($2::date is null or (s.booked_on >= $2::date and s.booked_on < ($2::date + interval '1 month')))
      group by 1, 2, 3, 4, 5, 6
      order by s.channel = 'shop' desc, cp nulls last, p.title, b.ref`,
    [env, from],
  );
  const months = (await db.query<{ m: string }>(
    "select distinct to_char(booked_on, 'YYYY-MM') as m from public.card_sales where environment = $1 order by m desc limit 120", [env],
  )).rows.map((x) => x.m);
  const rows = r.rows.map((x) => ({
    channel: x.channel, counterparty: x.cp, batchId: x.batch_id, batchRef: x.ref, batchLabel: x.label, productTitle: x.title,
    sold: x.sold, returned: x.returned, net: x.sold - x.returned, amount: Number(x.amount),
  }));
  const total = rows.reduce((t, x) => ({ sold: t.sold + x.sold, returned: t.returned + x.returned, net: t.net + x.net, amount: t.amount + x.amount }),
    { sold: 0, returned: 0, net: 0, amount: 0 });
  return { month, months, rows, total };
}

/** The month query of the summary: YYYY-MM, "all", or this month in Japan when absent. */
const summaryMonth = (req: Request) => {
  const m = new URL(req.url).searchParams.get("month");
  return m === "all" ? "all" : MonthParam.parse(m ?? new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 7));
};

const CARD_SQL = `select cc.*, b.ref, b.label, b.expires_at, b.voided_at as batch_voided_at, p.title as product_title, u.email as redeemed_by_email
   from public.card_codes cc
   join public.card_batches b on b.id = cc.batch_id
   join public.products p on p.id = b.product_id
   left join auth.users u on u.id = cc.redeemed_by
  where b.environment = $1`;

interface CardRow {
  id: string; batch_id: string; serial: number; state: AdminCard["state"]; ref: string; label: string; product_title: string;
  expires_at: Date | null; batch_voided_at: Date | null; redeemed_at: Date | null; redeemed_by_email: string | null;
  order_id: string | null; voided_at: Date | null; void_reason: string | null;
}

/** The :id of a path, as a uuid, or not found. */
function idOf(p: Record<string, string>, what: "batch" | "card"): string {
  const r = uuid.safeParse(p.id);
  if (!r.success) throw new AppError("not_found", `${what} not found`);
  return r.data;
}

function mapCard(c: CardRow): AdminCard {
  const expired = c.expires_at != null && new Date(c.expires_at).getTime() <= Date.now();
  return {
    id: c.id, number: cardNumber(c.ref, c.serial), batchId: c.batch_id, batchLabel: c.label, batchRef: c.ref, productTitle: c.product_title,
    state: c.state, usable: c.state === "active" && c.batch_voided_at == null && !expired,
    expiresAt: iso(c.expires_at), expired, batchVoidedAt: iso(c.batch_voided_at),
    redeemedAt: iso(c.redeemed_at), redeemedByEmail: c.redeemed_by_email ?? null, orderId: c.order_id ?? null,
    voidedAt: iso(c.voided_at), voidReason: c.void_reason ?? null,
  };
}

async function loadCard(db: Db, env: string, id: string): Promise<AdminCard> {
  const c = (await db.query<CardRow>(`${CARD_SQL} and cc.id = $2`, [env, id])).rows[0];
  if (!c) throw new AppError("not_found", "card not found");
  return mapCard(c);
}

export function cardAdminRoutes(deps: CardAdminDeps, staff: Staff): Route[] {
  const { db } = deps;
  const env = deps.environment;
  const configured = () => !!deps.cardCodeSecret && deps.cardCodeSecret.length >= 32;
  return [
    {
      // Batches can be issued and printed before the feature is switched on.
      method: "GET", pattern: ["cards"], run: async (req) => {
        await staff(req, S, "card.read");
        return json({
          enabled: !!deps.downloadCardsEnabled, configured: configured(), batches: await loadBatches(db, env),
          redeemPageUrl: deps.webBaseUrl ? cardRedeemPageUrl(deps.webBaseUrl) : null,
        });
      },
    },
    {
      // The works a batch can be for (finance may not have the editor's product list).
      method: "GET", pattern: ["cards", "products"], run: async (req) => {
        await staff(req, F, "card.read");
        const r = await db.query(
          `select p.id, p.title, p.kind, p.status, p.price_jpy, p.card_only, c.name as cast_name
             from public.products p join public.casts c on c.id = p.cast_id
            order by p.status = 'published' desc, p.updated_at desc limit 500`,
        );
        return json({ items: r.rows.map((x) => ({ id: x.id, title: x.title, kind: x.kind, status: x.status, priceJpy: x.price_jpy, castName: x.cast_name, cardOnly: x.card_only })) });
      },
    },
    {
      method: "POST", pattern: ["cards", "batches"], run: async (req) => {
        const user = await staff(req, F, "card.issue");
        const secret = secretOf(deps.cardCodeSecret);
        const b = await readJson(req, AdminCardBatchCreate);
        const id = randomUUID();
        const hashes: string[] = [];
        for (let i = 1; i <= b.quantity; i++) hashes.push(await cardCodeHash(await deriveCardCode(secret, id, i)));
        await withTx(db, async (c) => {
          const ref = (await c.query<{ r: string }>(
            "select public.admin_create_card_batch($1,$2,$3,$4,$5,$6,$7,$8) as r",
            [user.id, id, env, b.productId, b.label, b.unitPriceJpy, b.expiresAt, hashes],
          )).rows[0]?.r;
          await audit(c, user.id, "card.issue", id, {
            ref, productId: b.productId, label: b.label, quantity: b.quantity, unitPriceJpy: b.unitPriceJpy, expiresAt: b.expiresAt, environment: env,
          });
        });
        return json((await loadBatches(db, env, id))[0], 201);
      },
    },
    {
      // The printer's list. Derived again from the secret each time; refused if the secret changed since issue.
      method: "GET", pattern: ["cards", "batches", ":id", "csv"], run: async (req, p) => {
        const user = await staff(req, F, "card.export");
        const secret = secretOf(deps.cardCodeSecret);
        const batch = (await loadBatches(db, env, idOf(p, "batch")))[0];
        if (!batch) throw new AppError("not_found", "batch not found");
        if (!deps.webBaseUrl) throw new AppError("unavailable", "WEB_BASE_URL is not set");
        const codes = (await db.query<{ serial: number; code_hash: string; state: string }>(
          "select serial, code_hash, state from public.card_codes where batch_id = $1 order by serial", [batch.id],
        )).rows;
        // format=print: the printer's variable-data file. ASCII only and no BOM, so it reads the same in any
        // encoding (InDesign data merge and the like); unused cards only; "#qr" makes InDesign draw the QR code.
        const print = new URL(req.url).searchParams.get("format") === "print";
        const voided = (state: string) => state === "active" && batch.voidedAt != null;
        const STATE: Record<string, string> = { active: "未使用", redeemed: "使用済み", voided: "無効", revoked: "取り消し" };
        const rows: (string | number | null)[][] = print
          ? [["card_no", "lot", "serial", "code", "url", "#qr", "expires"]]
          : [["カード番号", "コード", "引き換えURL（QR）", "作品", "ロット", "有効期限", "状態"]];
        const day = batch.expiresAt ? jstDate(batch.expiresAt) : null;
        let n = 0;
        for (const c of codes) {
          if (print && (c.state !== "active" || voided(c.state))) continue;
          const code = await deriveCardCode(secret, batch.id, c.serial);
          if ((await cardCodeHash(code)) !== c.code_hash) {
            throw new AppError("conflict", "CARD_CODE_SECRET differs from the one used at issue", undefined, "secret_changed");
          }
          const url = cardRedeemUrl(deps.webBaseUrl, code);
          rows.push(print
            ? [cardNumber(batch.ref, c.serial), batch.ref, String(c.serial).padStart(4, "0"), formatCardCode(code), url, url, day ? day.replace(/-/g, "/") : ""]
            : [cardNumber(batch.ref, c.serial), formatCardCode(code), url, batch.productTitle, batch.label, day ?? "期限なし",
              voided(c.state) ? "無効" : (STATE[c.state] ?? c.state)]);
          n++;
        }
        await audit(db, user.id, "card.export", batch.id, { ref: batch.ref, rows: n, format: print ? "print" : "list", environment: env });
        const text = csvText(rows);
        return new Response(print ? text.slice(1) : text, {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="cards-${batch.ref}${print ? "-print" : ""}.csv"`,
            "cache-control": "private, no-store",
          },
        });
      },
    },
    {
      method: "POST", pattern: ["cards", "batches", ":id", "void"], run: async (req, p) => {
        const user = await staff(req, S, "card.batch_void");
        const id = idOf(p, "batch");
        const { reason } = await readJson(req, AdminCardReason);
        await withTx(db, async (c) => {
          const n = (await c.query<{ n: number }>("select public.admin_void_card_batch($1,$2,$3,$4) as n", [user.id, id, env, reason])).rows[0]?.n ?? 0;
          await audit(c, user.id, "card.batch_void", id, { voided: n, reason });
        });
        return json((await loadBatches(db, env, id))[0]);
      },
    },
    {
      // Card sales (ADR-0040 §15): how many cards were sold or returned, for the royalty statement.
      method: "GET", pattern: ["cards", "batches", ":id", "sales"], run: async (req, p) => {
        await staff(req, F, "card.sale_read");
        const id = idOf(p, "batch");
        if (!(await loadBatches(db, env, id))[0]) throw new AppError("not_found", "batch not found");
        return json({ items: await loadSales(db, env, id), counterparties: await loadCounterparties(db, env), rate: await batchRate(db, id) });
      },
    },
    {
      // Card rates per talent, on the royalty screen (ADR-0040 §15).
      method: "GET", pattern: ["royalties", "card-rates"], run: async (req) => {
        await staff(req, F, "royalty.read");
        return json({ items: await loadCardRates(db) });
      },
    },
    {
      method: "PUT", pattern: ["royalties", "card-rates"], run: async (req) => {
        const user = await staff(req, F, "contract.card_rate");
        const b = await readJson(req, CardRoyaltyRateUpdate);
        await db.query("select public.admin_set_card_royalty($1,$2,$3)", [user.id, b.castId, b.cardRoyaltyBps]);
        return json({ items: await loadCardRates(db) });
      },
    },
    {
      // Per shop or event, for a month: settle consignment and check the shops' reports (ADR-0040 §15).
      method: "GET", pattern: ["cards", "sales", "summary"], run: async (req) => {
        const csv = new URL(req.url).searchParams.get("format") === "csv";
        const user = await staff(req, F, csv ? "card.sale_export" : "card.sale_read");
        const month = summaryMonth(req);
        const sum = await loadSalesSummary(db, env, month);
        if (!csv) return json(sum);
        const label = month === "all" ? "全期間" : month;
        const rows: (string | number | null)[][] = [
          ["期間", "売り先", "お店・イベント名", "作品", "ロット", "ロット名", "販売（枚）", "返品（枚）", "差し引き（枚）", "金額（税込・円）"],
          ...sum.rows.map((x) => [label, CARD_SALE_CHANNEL_LABEL[x.channel], x.counterparty ?? "", x.productTitle, x.batchRef, x.batchLabel,
            x.sold, x.returned, x.net, x.amount]),
          [label, "合計", "", "", "", "", sum.total.sold, sum.total.returned, sum.total.net, sum.total.amount],
        ];
        await audit(db, user.id, "card.sale_export", null, { month, rows: sum.rows.length, environment: env });
        return new Response(csvText(rows), {
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": `attachment; filename="card-sales-${month}.csv"`,
            "cache-control": "private, no-store",
          },
        });
      },
    },
    {
      method: "POST", pattern: ["cards", "batches", ":id", "sales"], run: async (req, p) => {
        const user = await staff(req, F, "card.sale");
        const id = idOf(p, "batch");
        const b = await readJson(req, AdminCardSaleCreate);
        const saleId = await withTx(db, async (c) => {
          const sid = (await c.query<{ id: string }>(
            "select public.admin_record_card_sale($1,$2,$3,$4,$5,$6::date,$7,$8,$9,$10,$11,$12::date) as id",
            [user.id, env, id, b.kind, b.channel, b.soldOn, b.quantity, b.unitAmountJpy, b.counterparty ?? null, b.note ?? null, b.royaltyBps ?? null, b.bookedOn ?? null],
          )).rows[0]?.id as string;
          await audit(c, user.id, b.kind === "sale" ? "card.sale" : "card.sale_return", id, {
            sale: sid, channel: b.channel, soldOn: b.soldOn, bookedOn: b.bookedOn ?? null, quantity: b.quantity, unitAmountJpy: b.unitAmountJpy,
            counterparty: b.counterparty ?? null, royaltyBps: b.royaltyBps ?? null, environment: env,
          });
          return sid;
        });
        return json({ sale: (await loadSales(db, env, id, saleId))[0], batch: (await loadBatches(db, env, id))[0] }, 201);
      },
    },
    {
      method: "DELETE", pattern: ["cards", "sales", ":id"], run: async (req, p) => {
        const user = await staff(req, F, "card.sale_delete");
        const r = uuid.safeParse(p.id);
        if (!r.success) throw new AppError("not_found", "card sale not found");
        const gone = await withTx(db, async (c) => {
          const x = (await c.query(
            "select f.*, to_char(f.sold_on, 'YYYY-MM-DD') as day, to_char(f.booked_on, 'YYYY-MM-DD') as booked from public.admin_delete_card_sale($1,$2,$3) f", [user.id, env, r.data],
          )).rows[0];
          await audit(c, user.id, "card.sale_delete", x.batch_id, {
            sale: r.data, kind: x.kind, channel: x.channel, soldOn: x.day, bookedOn: x.booked, quantity: x.quantity, unitAmountJpy: x.unit_amount_jpy, environment: env,
          });
          return x;
        });
        return json({ batch: (await loadBatches(db, env, gone.batch_id))[0] });
      },
    },
    {
      // q: a card number (K7Q2M9-0042) or the code itself (from a customer's photo of the card).
      method: "GET", pattern: ["cards", "lookup"], run: async (req) => {
        await staff(req, S, "card.read");
        const q = new URL(req.url).searchParams.get("q") ?? "";
        const num = parseCardNumber(q);
        let row: CardRow | undefined;
        if (num) {
          row = (await db.query<CardRow>(`${CARD_SQL} and b.ref = $2 and cc.serial = $3`, [env, num.ref, num.serial])).rows[0];
        }
        const code = row ? null : normalizeCardCode(q);
        if (code) row = (await db.query<CardRow>(`${CARD_SQL} and cc.code_hash = $2`, [env, await cardCodeHash(code)])).rows[0];
        if (!row) throw new AppError("not_found", "card not found");
        return json(mapCard(row));
      },
    },
    {
      method: "POST", pattern: ["cards", ":id", "void"], run: async (req, p) => {
        const user = await staff(req, S, "card.void");
        const id = idOf(p, "card");
        const { reason } = await readJson(req, AdminCardReason);
        await withTx(db, async (c) => {
          await c.query("select public.admin_void_card($1,$2,$3,$4)", [user.id, id, env, reason]);
          await audit(c, user.id, "card.void", id, { reason });
        });
        return json(await loadCard(db, env, id));
      },
    },
    {
      method: "POST", pattern: ["cards", ":id", "revoke"], run: async (req, p) => {
        const user = await staff(req, F, "card.revoke");
        const id = idOf(p, "card");
        const { reason } = await readJson(req, AdminCardReason);
        await withTx(db, async (c) => {
          const out = (await c.query<{ r: string }>("select public.admin_revoke_card($1,$2,$3,$4) as r", [user.id, id, env, reason])).rows[0]?.r;
          await audit(c, user.id, "card.revoke", id, { reason, refund: out });
        });
        return json(await loadCard(db, env, id));
      },
    },
  ];
}
