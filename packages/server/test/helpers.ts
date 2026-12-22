import { createHash, randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from "jose";
import type Stripe from "stripe";
import { afterAll } from "vitest";
import {
  AppError,
  type ApiDeps,
  createDb,
  createJwtVerifier,
  LIMITS,
  type LimitName,
  type RevenueCatVerifier,
  type ShopCartCheckoutInput,
  type ShopCheckoutInput,
  type StripeGateway,
  type VerifiedCheckoutSession,
  type VerifiedStoreTransaction,
} from "../src/index";

export const DB_URL = process.env.IT_DATABASE_URL ?? `postgresql://postgres@127.0.0.1:54322/${process.env.IT_DB_NAME ?? "mimii_it"}`;

/** md5-derived ids used by supabase/seed.sql */
export const seedId = (s: string) => {
  const raw = createHash("md5").update(s).digest("hex");
  const h = `${raw.slice(0, 12)}4${raw.slice(13, 16)}8${raw.slice(17)}`; // same as pg_temp.sid() in seed.sql
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
export const SEED = {
  short: (c: number, n: number) => seedId(`product-short-${c}-${n}`),
  story: (c: number) => seedId(`product-story-${c}`),
  track: (c: number, n: number) => seedId(`track-${c}-${n}`),
  sku: (slug: string) => `jp.example.audio.${slug.replace(/-/g, "_")}`,
  price: (slug: string) => `price_test_placeholder_${slug.replace(/-/g, "_")}`,
};

const ISSUER = "http://127.0.0.1:54321/auth/v1";
const { publicKey, privateKey } = await generateKeyPair("ES256");
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "test", alg: "ES256" }] });
const { privateKey: otherKey } = await generateKeyPair("ES256");

export async function tokenFor(userId: string, opts: { aal?: string; authTime?: number; key?: "other"; audience?: string } = {}) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ aal: opts.aal ?? "aal1", amr: [{ method: "otp", timestamp: opts.authTime ?? now }] })
    .setProtectedHeader({ alg: "ES256", kid: "test" })
    .setSubject(userId)
    .setIssuer(ISSUER)
    .setAudience(opts.audience ?? "authenticated")
    .setIssuedAt(now)
    .setExpirationTime(now + 600)
    .sign(opts.key === "other" ? otherKey : privateKey);
}

export const db = createDb(DB_URL, 10);
afterAll(async () => {
  // No media worker runs in these tests: buyer-copy jobs (ADR-0021, shop prizes B39) queued by paid orders
  // would otherwise be claimed by the worker stand-ins of the next test file (files run serially).
  await db.query("delete from media_jobs where kind in ('photo_mark','photo_mark_purge','shop_mark','shop_mark_purge') and state = 'queued'");
  await db.end();
});

export async function newUser(): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users(id, email) values ($1, $2)", [id, `${id}@test.invalid`]);
  await db.query("insert into public.profiles(id) values ($1)", [id]);
  return id;
}

/**
 * Spends a fixed-window rate limit (`rateLimit(db, name, subject)`) for the current window and the next,
 * so the subject's next call is refused wherever in the window the test happens to run.
 * Filling only the current window flakes when the call lands just past the boundary.
 */
export async function spendRateLimit(name: LimitName, subject: string): Promise<void> {
  const { windowSeconds, max } = LIMITS[name];
  await db.query(
    `insert into rate_limits(key, window_start, hits)
     select $1, to_timestamp(floor(extract(epoch from now()) / $2::int) * $2::int) + make_interval(secs => $2::int * i), $3::int
       from generate_series(0, 1) i
     on conflict (key, window_start) do update set hits = greatest(rate_limits.hits, excluded.hits)`,
    [`${name}:${subject}`, windowSeconds, max],
  );
}

/** Fake RevenueCat REST: the test decides which transactions the "provider" confirms. */
export class FakeRevenueCat implements RevenueCatVerifier {
  readonly txs = new Map<string, VerifiedStoreTransaction[]>();
  add(user: string, t: Omit<VerifiedStoreTransaction, "purchasedAt"> & { purchasedAt?: Date }) {
    const list = this.txs.get(user) ?? [];
    list.push({ purchasedAt: new Date(), ...t });
    this.txs.set(user, list);
  }
  remove(user: string, transactionId: string) {
    this.txs.set(user, (this.txs.get(user) ?? []).filter((t) => t.transactionId !== transactionId));
  }
  async listNonSubscriptionTransactions(user: string) {
    return this.txs.get(user) ?? [];
  }
}

export class FakeStripe implements StripeGateway {
  readonly sessions = new Map<string, VerifiedCheckoutSession>();
  readonly created: { orderId: string; priceId: string }[] = [];
  readonly shopCreated: ShopCheckoutInput[] = [];
  readonly cartCreated: ShopCartCheckoutInput[] = [];
  /** Makes the next createShopCheckoutSession fail (Stripe outage). */
  failNextShop = false;
  async constructEvent(raw: string, signature: string | null): Promise<Stripe.Event> {
    if (signature !== "valid") throw new AppError("invalid_input", "bad stripe signature");
    return JSON.parse(raw) as Stripe.Event;
  }
  async retrieveCheckoutSession(id: string) {
    const s = this.sessions.get(id);
    if (!s) throw new Error("no such session");
    return s;
  }
  async createCheckoutSession(input: { orderId: string; priceId: string }) {
    this.created.push(input);
    const id = `cs_test_${randomUUID()}`;
    this.sessions.set(id, {
      id, paymentStatus: "unpaid", status: "open", orderId: input.orderId, shopOrderId: null, shipping: null, userId: null,
      amountTotal: null, currency: "jpy", paymentIntentId: null, livemode: false,
    });
    return { id, url: `https://checkout.stripe.test/${id}` };
  }
  async createShopCheckoutSession(input: ShopCheckoutInput) {
    if (this.failNextShop) {
      this.failNextShop = false;
      throw new Error("stripe unavailable");
    }
    // Same order + key: Stripe's idempotency returns the same session.
    const existing = [...this.sessions.values()].find((s) => s.shopOrderId === input.shopOrderId);
    if (existing) return { id: existing.id, url: `https://checkout.stripe.test/${existing.id}` };
    this.shopCreated.push(input);
    const id = `cs_test_${randomUUID()}`;
    this.sessions.set(id, {
      id, paymentStatus: "unpaid", status: "open", orderId: null, shopOrderId: input.shopOrderId, shipping: null, userId: input.userId,
      amountTotal: null, currency: "jpy", paymentIntentId: null, livemode: false,
    });
    return { id, url: `https://checkout.stripe.test/${id}` };
  }
  async createShopCartCheckoutSession(input: ShopCartCheckoutInput) {
    if (this.failNextShop) {
      this.failNextShop = false;
      throw new Error("stripe unavailable");
    }
    const existing = [...this.sessions.values()].find((s) => s.shopCartId === input.shopCartId);
    if (existing) return { id: existing.id, url: `https://checkout.stripe.test/${existing.id}` };
    this.cartCreated.push(input);
    const id = `cs_test_${randomUUID()}`;
    this.sessions.set(id, {
      id, paymentStatus: "unpaid", status: "open", orderId: null, shopOrderId: null, shopCartId: input.shopCartId, shipping: null,
      userId: input.userId, amountTotal: null, currency: "jpy", paymentIntentId: null, livemode: false,
    });
    return { id, url: `https://checkout.stripe.test/${id}` };
  }
}

export function makeDeps(overrides: Partial<ApiDeps> = {}) {
  const revenueCat = new FakeRevenueCat();
  const stripe = new FakeStripe();
  const deleted: string[] = [];
  const deps: ApiDeps = {
    db,
    revenueCat,
    stripe,
    allowedRevenueCatAppIds: ["app_test_ios", "app_test_android"],
    verifyJwt: createJwtVerifier({ issuer: ISSUER, audience: "authenticated", key: jwks }),
    environment: "sandbox",
    mediaBaseUrl: "https://media.test",
    previewBaseUrl: "https://previews.test",
    mediaTicketSecret: new Uint8Array(32).fill(9),
    mediaTicketTtlSeconds: 300,
    licenseSigningKey: new Uint8Array(32).fill(5),
    licenseTtlDays: 7,
    revenueCatWebhookAuth: "Bearer test-webhook-secret",
    webBaseUrl: "https://web.test",
    deleteAuthUser: async (id) => {
      deleted.push(id);
      await db.query("delete from auth.users where id = $1", [id]);
    },
    ...overrides,
  };
  return { deps, revenueCat, stripe, deleted };
}

export function rcEvent(over: Record<string, unknown>) {
  return {
    api_version: "1.0",
    event: {
      id: randomUUID(),
      type: "NON_RENEWING_PURCHASE",
      environment: "SANDBOX",
      store: "APP_STORE",
      app_id: "app_test_ios",
      event_timestamp_ms: Date.now(),
      currency: "JPY",
      price_in_purchased_currency: 480,
      ...over,
    },
  };
}

export function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new Request(`https://api.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

export async function activeTracks(user: string, env = "sandbox"): Promise<string[]> {
  const r = await db.query<{ track_id: string }>(
    `select distinct g.track_id from purchase_grants g join orders o on o.id = g.order_id
      where g.user_id = $1 and g.revoked_at is null and o.environment = $2 and o.state in ('paid','partially_refunded') order by 1`,
    [user, env],
  );
  return r.rows.map((x) => x.track_id);
}
