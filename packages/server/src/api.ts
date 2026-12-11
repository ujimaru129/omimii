import {
  type BillingEnvironment,
  BillingSyncRequest,
  CheckoutRequest,
  MediaLicenseRequest,
  MediaTicketRequest,
  type OrderStatusResponse,
  type ProductDetail,
  ProgressRequest,
  signMediaTicket,
  signOfflineLicense,
} from "@mimii/domain";
import { z } from "zod";
import { optionalUser, requireStaff, requireUser, type JwtVerifier } from "./auth";
import { type BillingDeps, drainBillingInbox, recordRevenueCatEvent, recordStripeEvent, syncRevenueCat, verifyStripeSession } from "./billing/service";
import { checkRevenueCatAuthorization, RevenueCatWebhookBody } from "./billing/revenuecat";
import { AppError } from "./errors";
import { handle, json, readJson, type Handler } from "./http";

export interface ApiDeps extends BillingDeps {
  verifyJwt: JwtVerifier;
  environment: BillingEnvironment;
  mediaBaseUrl: string;
  previewBaseUrl: string;
  mediaTicketSecret: Uint8Array;
  mediaTicketTtlSeconds: number;
  licenseSigningKey: Uint8Array;
  licenseTtlDays: number;
  revenueCatWebhookAuth: string;
  webBaseUrl: string;
  /** Deletes the Supabase auth user (Admin API). Injected so tests do not need Supabase. */
  deleteAuthUser: (userId: string) => Promise<void>;
  /** Process the inbox right after persisting (best effort). A scheduled drain retries failures. */
  processInline?: boolean;
  log?: (msg: string, fields: Record<string, unknown>) => void;
}

const uuid = z.uuid();
const PRODUCT_SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;

// ------------------------------------------------------------------------------------- catalog
export type CatalogReadDeps = Pick<ApiDeps, "db" | "environment" | "previewBaseUrl">;

/**
 * Product detail for P01/W01. Accepts the UUID (apps) or the slug (SEO URLs on the web).
 * Returns null when the product is not published. `userId` adds ownership (duplicate warning).
 */
export async function loadProduct(deps: CatalogReadDeps, idOrSlug: string, userId: string | null): Promise<ProductDetail | null> {
  const byId = uuid.safeParse(idOrSlug).success;
  if (!byId && !PRODUCT_SLUG.test(idOrSlug)) return null;
  const p = await deps.db.query(
    `select p.id, p.slug, p.title, p.description, p.kind, p.price_jpy, p.status, p.sale_starts_at, p.sale_end_at,
            c.slug as cast_slug, c.name as cast_name
       from public.products p join public.casts c on c.id = p.cast_id
      where ${byId ? "p.id = $1" : "p.slug = $1"} and p.status = 'published' and c.published`,
    [idOrSlug],
  );
  const row = p.rows[0];
  if (!row) return null;
  const productId: string = row.id;
  const tracks = await deps.db.query(
    `select t.id, t.title, t.duration_ms, pt.position, t.tags, case when t.artwork_approved then t.artwork_url end as artwork_url,
            (select a.object_key from public.assets a where a.track_id = t.id and a.kind = 'preview'
               and a.bucket = 'public' and a.state = 'ready' and a.qc_passed order by a.version desc limit 1) as preview_key
       from public.product_tracks pt join public.tracks t on t.id = pt.track_id
      where pt.product_id = $1 order by pt.position`,
    [productId],
  );
  const skus = await deps.db.query<{ provider: string; external_id: string }>(
    `select provider, external_id from public.skus where product_id = $1 and active and environment in ('any', $2)`,
    [productId, deps.environment],
  );
  const owned = userId
    ? (await deps.db.query<{ id: string }>("select public.owned_track_ids($1,$2,$3) as id", [userId, productId, deps.environment])).rows.map((r) => r.id)
    : [];
  const now = Date.now();
  const onSale =
    (!row.sale_starts_at || new Date(row.sale_starts_at).getTime() <= now) && (!row.sale_end_at || new Date(row.sale_end_at).getTime() > now);
  const firstPreview = tracks.rows.find((t) => t.preview_key)?.preview_key as string | undefined;
  const sku = (prov: string) => skus.rows.find((s) => s.provider === prov)?.external_id ?? null;
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    description: row.description ?? null,
    kind: row.kind,
    artworkUrl: (tracks.rows.find((t) => t.artwork_url)?.artwork_url as string | undefined) ?? null,
    cast: { slug: row.cast_slug, name: row.cast_name },
    tracks: tracks.rows.map((t) => ({ id: t.id, title: t.title, durationMs: t.duration_ms, position: t.position, tags: t.tags })),
    durationMs: tracks.rows.reduce((s, t) => s + Number(t.duration_ms), 0),
    skuIds: { apple: sku("apple"), google: sku("google") },
    webPrice: sku("stripe") ? { amount: row.price_jpy, currency: "JPY", taxIncluded: true } : null,
    ownedTrackIds: owned,
    purchasable: onSale && owned.length < tracks.rows.length,
    // Public preview: an independent short file, never the full track.
    previewUrl: firstPreview ? `${deps.previewBaseUrl}/${firstPreview}` : null,
  };
}

/** GET /v1/products/:idOrSlug */
export function getProduct(deps: CatalogReadDeps & Pick<ApiDeps, "verifyJwt" | "log">): (req: Request, idOrSlug: string) => Promise<Response> {
  return (req, idOrSlug) =>
    handle(async () => {
      const user = await optionalUser(req, deps.verifyJwt);
      const product = await loadProduct(deps, idOrSlug, user?.id ?? null);
      if (!product) throw new AppError("not_found", "product not found");
      return json(product);
    }, deps.log)(req);
}

// ------------------------------------------------------------------------------------- media
export function mediaTicket(deps: ApiDeps): Handler {
  return handle(async (req) => {
    const user = await requireUser(req, deps.verifyJwt);
    const body = await readJson(req, MediaTicketRequest);
    const access = await deps.db.query<{ ok: boolean }>("select public.has_track_access($1,$2,$3) as ok", [user.id, body.trackId, deps.environment]);
    // Same response for "does not exist" and "not owned" so track ids cannot be probed (T02).
    if (!access.rows[0]?.ok) throw new AppError("forbidden", "no entitlement");
    const asset = await deps.db.query<{ id: string; object_key: string; version: number }>(
      `select id, object_key, version from public.assets
        where track_id = $1 and kind = 'delivery' and bucket = 'private' and state = 'ready' and qc_passed
        order by version desc limit 1`,
      [body.trackId],
    );
    const a = asset.rows[0];
    if (!a) throw new AppError("unavailable", "audio not available");
    const { ticket, expiresAt } = await signMediaTicket(
      { sub: user.id, trk: body.trackId, ast: a.id, ver: a.version, key: a.object_key, pur: body.purpose },
      deps.mediaTicketSecret,
      { ttlSeconds: deps.mediaTicketTtlSeconds },
    );
    return json({
      url: `${deps.mediaBaseUrl}/m/${ticket}`,
      stream: { url: `${deps.mediaBaseUrl}/m`, headers: { authorization: `Bearer ${ticket}` } },
      expiresAt: expiresAt.toISOString(),
      assetVersion: a.version,
    });
  }, deps.log);
}

export function mediaLicense(deps: ApiDeps): Handler {
  return handle(async (req) => {
    const user = await requireUser(req, deps.verifyJwt);
    const body = await readJson(req, MediaLicenseRequest);
    const r = await deps.db.query<{ license_id: string; asset_id: string; asset_version: number; expires_at: Date; issued_at: Date }>(
      "select * from public.issue_device_license($1,$2,$3,$4,$5, make_interval(days => $6))",
      [user.id, body.trackId, body.deviceId, body.assetVersion, deps.environment, deps.licenseTtlDays],
    );
    const row = r.rows[0];
    if (!row) throw new AppError("internal", "license not issued");
    const iat = Math.floor(row.issued_at.getTime() / 1000);
    const license = signOfflineLicense(
      {
        v: 1, lid: row.license_id, sub: user.id, trk: body.trackId, ast: row.asset_id, ver: row.asset_version,
        dev: body.deviceId, env: deps.environment, iat, exp: Math.floor(row.expires_at.getTime() / 1000),
      },
      deps.licenseSigningKey,
    );
    return json({ license, expiresAt: row.expires_at.toISOString(), serverTime: new Date().toISOString() });
  }, deps.log);
}

export function saveProgress(deps: ApiDeps): (req: Request, trackId: string) => Promise<Response> {
  return (req, trackId) =>
    handle(async () => {
      const user = await requireUser(req, deps.verifyJwt);
      uuid.parse(trackId);
      const body = await readJson(req, ProgressRequest);
      await deps.db.query("select public.save_progress($1,$2,$3,$4)", [user.id, trackId, body.positionMs, deps.environment]);
      return json({ positionMs: body.positionMs });
    }, deps.log)(req);
}

// ------------------------------------------------------------------------------------- billing
export function revenueCatWebhook(deps: ApiDeps): Handler {
  return handle(async (req) => {
    checkRevenueCatAuthorization(req.headers.get("authorization"), deps.revenueCatWebhookAuth);
    const raw = await req.json().catch(() => {
      throw new AppError("invalid_input", "body must be JSON");
    });
    const body = RevenueCatWebhookBody.parse(raw);
    const inserted = await recordRevenueCatEvent(deps.db, body.event, raw);
    if (deps.processInline && inserted) await drainBillingInbox(deps, 5).catch(() => undefined);
    return json({ received: true, duplicate: !inserted });
  }, deps.log);
}

export function stripeWebhook(deps: ApiDeps): Handler {
  return handle(async (req) => {
    const raw = await req.text(); // raw body is required for signature verification
    const ev = await deps.stripe.constructEvent(raw, req.headers.get("stripe-signature"));
    const inserted = await recordStripeEvent(deps.db, ev);
    if (deps.processInline && inserted) await drainBillingInbox(deps, 5).catch(() => undefined);
    return json({ received: true, duplicate: !inserted });
  }, deps.log);
}

export function billingSync(deps: ApiDeps): Handler {
  return handle(async (req) => {
    const user = await requireUser(req, deps.verifyJwt);
    const body = await readJson(req, BillingSyncRequest);
    if (body.provider === "stripe") {
      await drainBillingInbox(deps, 10);
      const r = await deps.db.query<{ track_id: string }>(
        `select distinct g.track_id from public.purchase_grants g join public.orders o on o.id = g.order_id
          where g.user_id = $1 and g.revoked_at is null and o.environment = $2 and o.state in ('paid','partially_refunded')`,
        [user.id, deps.environment],
      );
      const pending = await deps.db.query("select 1 from public.orders where user_id = $1 and provider = 'stripe' and state in ('created','pending') and environment = $2 limit 1", [user.id, deps.environment]);
      return json({ status: pending.rowCount ? "pending" : "verified", grantedTrackIds: r.rows.map((x) => x.track_id) });
    }
    return json(await syncRevenueCat(deps, user.id, deps.environment));
  }, deps.log);
}

export function checkout(deps: ApiDeps): Handler {
  return handle(async (req) => {
    const user = await requireUser(req, deps.verifyJwt);
    const body = await readJson(req, CheckoutRequest);
    const r = await deps.db.query<{ order_id: string; reused: boolean; sku_external_id: string; amount_minor: string }>(
      "select * from public.create_checkout_order($1,$2,$3,$4)",
      [user.id, body.productId, body.idempotencyKey, deps.environment],
    );
    const o = r.rows[0];
    if (!o) throw new AppError("internal", "order not created");
    const session = await deps.stripe.createCheckoutSession({
      orderId: o.order_id,
      userId: user.id,
      priceId: o.sku_external_id,
      successUrl: `${deps.webBaseUrl}/purchase/confirming?order=${o.order_id}`,
      cancelUrl: `${deps.webBaseUrl}/products/${body.productId}`,
      idempotencyKey: body.idempotencyKey,
    });
    await deps.db.query(
      "update public.orders set provider_session_id = coalesce(provider_session_id, $2), state = case when state = 'created' then 'pending' else state end, updated_at = now() where id = $1",
      [o.order_id, session.id],
    );
    return json({ url: session.url, orderId: o.order_id });
  }, deps.log);
}

type OrderRow = { id: string; state: string; provider: string; provider_session_id: string | null; amount_minor: string | null; product_id: string; slug: string; title: string };
const ORDER_SQL = `select o.id, o.state, o.provider, o.provider_session_id, o.amount_minor, p.id as product_id, p.slug, p.title
  from public.orders o join public.products p on p.id = o.product_id
 where o.id = $1 and o.user_id = $2 and o.environment = $3`;
const ORDER_STATUS: Record<string, OrderStatusResponse["status"]> = {
  created: "pending", pending: "pending", paid: "paid", partially_refunded: "paid",
  failed: "closed", canceled: "closed", refunded: "refunded", revoked: "refunded",
};

/**
 * Web purchase confirmation (B02 for Stripe): the success page polls this. Only the buyer can read
 * the order. While it is open, process webhooks that already arrived, then ask Stripe directly
 * (verifyStripeSession re-reads the session server-side). Nothing here trusts the redirect itself.
 */
export function getOrder(deps: ApiDeps): (req: Request, orderId: string) => Promise<Response> {
  return (req, orderId) =>
    handle(async () => {
      const user = await requireUser(req, deps.verifyJwt);
      if (!uuid.safeParse(orderId).success) throw new AppError("not_found", "order not found");
      const read = async () => (await deps.db.query<OrderRow>(ORDER_SQL, [orderId, user.id, deps.environment])).rows[0];
      let o = await read();
      if (!o) throw new AppError("not_found", "order not found");
      if (ORDER_STATUS[o.state] === "pending" && o.provider === "stripe" && o.provider_session_id) {
        await drainBillingInbox(deps, 10);
        o = (await read()) ?? o;
        if (ORDER_STATUS[o.state] === "pending" && o.provider_session_id) {
          try {
            await verifyStripeSession(deps, deps.environment, o.provider_session_id);
            o = (await read()) ?? o;
          } catch (e) {
            deps.log?.("order poll: stripe verification failed", { orderId, error: (e as Error).message });
          }
        }
      }
      return json({
        orderId: o.id,
        status: ORDER_STATUS[o.state] ?? "pending",
        product: { id: o.product_id, slug: o.slug, title: o.title },
        amount: o.amount_minor == null ? null : Number(o.amount_minor),
      } satisfies OrderStatusResponse);
    }, deps.log)(req);
}

// ------------------------------------------------------------------------------------- account
export function deleteAccount(deps: ApiDeps): Handler {
  return handle(async (req) => {
    const user = await requireUser(req, deps.verifyJwt);
    // Re-authentication: the session must have authenticated within the last 5 minutes (T26).
    if (!user.authTime || Date.now() / 1000 - user.authTime > 300) throw new AppError("forbidden", "recent re-authentication required");
    const r = await deps.db.query<{ id: string }>("select public.begin_account_deletion($1) as id", [user.id]);
    const requestId = r.rows[0]?.id;
    if (!requestId) throw new AppError("internal", "deletion not started");
    await deps.deleteAuthUser(user.id);
    await deps.db.query("select public.complete_account_deletion($1)", [requestId]);
    return json({ deletionId: requestId, retained: "purchase records are kept de-identified for statutory accounting retention" }, 202);
  }, deps.log);
}

// ------------------------------------------------------------------------------------- admin
const PublishBody = z.object({ expectedVersion: z.int().positive() }).strict();

export function adminPublish(deps: ApiDeps): (req: Request, productId: string) => Promise<Response> {
  return (req, productId) =>
    handle(async () => {
      const user = await requireUser(req, deps.verifyJwt);
      await requireStaff(deps.db, user, ["editor"], "product.publish");
      const body = await readJson(req, PublishBody);
      try {
        const r = await deps.db.query<{ v: number }>("select public.publish_product($1,$2,$3,$4) as v", [user.id, uuid.parse(productId), body.expectedVersion, deps.environment]);
        return json({ version: r.rows[0]?.v });
      } catch (e) {
        await deps.db.query("select public.audit($1,'product.publish',$2,$3,'denied')", [user.id, productId, JSON.stringify({ error: (e as Error).message })]);
        throw e;
      }
    }, deps.log)(req);
}

const ContractBody = z.object({
  castId: z.uuid(), agencyId: z.uuid().nullable(), adultVerified: z.boolean(), startsAt: z.iso.datetime({ offset: true }),
  endsAt: z.iso.datetime({ offset: true }).nullable(), continuingAccess: z.boolean(), termsRef: z.string().min(1), royaltyBps: z.int().min(0).max(10000).nullable(),
}).strict();

export function adminUpsertContract(deps: ApiDeps): Handler {
  return handle(async (req) => {
    const user = await requireUser(req, deps.verifyJwt);
    await requireStaff(deps.db, user, ["admin"], "contract.upsert");
    const b = await readJson(req, ContractBody);
    const r = await deps.db.query<{ id: string }>(
      "select public.admin_upsert_contract($1,null,$2,$3,$4,$5,$6,$7,$8,$9) as id",
      [user.id, b.castId, b.agencyId, b.adultVerified, b.startsAt, b.endsAt, b.continuingAccess, b.termsRef, b.royaltyBps],
    );
    return json({ id: r.rows[0]?.id }, 201);
  }, deps.log);
}
