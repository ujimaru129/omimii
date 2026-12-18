import type { ShopShipping } from "@mimii/domain";
import Stripe from "stripe";
import { AppError } from "../errors";

/** A shop (goods / lottery) checkout: amounts come from our database, never from the client. */
export interface ShopCheckoutInput {
  shopOrderId: string;
  userId: string;
  title: string;
  unitAmountJpy: number;
  quantity: number;
  shippingJpy: number;
  /** Goods and physical lotteries: Stripe collects a Japanese address and a phone number. */
  collectShipping: boolean;
  /** Return terms shown above Stripe's pay button (特商法 12 条の 6). */
  submitNote: string;
  /**
   * Lotteries: card (incl. Apple Pay / Google Pay) only. A delayed method (e.g. convenience-store
   * payment) could complete after the reservation lapsed: drawing from a box that has moved on, and
   * slipping past the minors' monthly cap (B37), which counts open reservations and paid orders.
   */
  cardOnly?: boolean;
  successUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
  expiresAt: Date;
}

/** A cart of goods (B41): several lines, one shipping fee, one payment. Amounts from our database. */
export interface ShopCartCheckoutInput {
  shopCartId: string;
  userId: string;
  lines: { title: string; unitAmountJpy: number; quantity: number }[];
  shippingJpy: number;
  submitNote: string;
  successUrl: string;
  cancelUrl: string;
  idempotencyKey: string;
  expiresAt: Date;
}

/** Narrow interface over Stripe so business logic is testable without network access. */
export interface StripeGateway {
  /** Verifies the raw body signature; throws on failure. */
  constructEvent(rawBody: string, signature: string | null): Promise<Stripe.Event>;
  retrieveCheckoutSession(id: string): Promise<VerifiedCheckoutSession>;
  createCheckoutSession(input: {
    orderId: string;
    userId: string;
    priceId: string;
    successUrl: string;
    cancelUrl: string;
    idempotencyKey: string;
    /** Gifts (ADR-0032 §7): cards only, no deferred or voucher payment methods. */
    cardOnly?: boolean;
    /** Gifts: close an abandoned checkout early (Stripe: 30 minutes to 24 hours; default 24 hours). */
    expiresAt?: Date;
  }): Promise<{ id: string; url: string }>;
  createShopCheckoutSession(input: ShopCheckoutInput): Promise<{ id: string; url: string }>;
  createShopCartCheckoutSession(input: ShopCartCheckoutInput): Promise<{ id: string; url: string }>;
}

export interface VerifiedCheckoutSession {
  id: string;
  /** Stripe may add values; only the literal "paid" is treated as paid. */
  paymentStatus: string;
  status: string | null;
  orderId: string | null;          // metadata.order_id, set by our server
  shopOrderId: string | null;      // metadata.shop_order_id (goods / lottery), set by our server
  shopCartId?: string | null;      // metadata.shop_cart_id (a cart of goods, B41), set by our server
  /** Collected by Checkout for goods and physical lotteries. */
  shipping: ShopShipping | null;
  userId: string | null;           // client_reference_id, set by our server
  amountTotal: number | null;
  currency: string | null;
  paymentIntentId: string | null;
  livemode: boolean;
}

export function createStripeGateway(opts: { secretKey: string; webhookSecret: string }): StripeGateway {
  // Bounded waits: the SDK default (80 s) would hold checkout / reconciliation far too long.
  const stripe = new Stripe(opts.secretKey, { timeout: 15_000, maxNetworkRetries: 2 });
  return {
    async constructEvent(rawBody, signature) {
      if (!signature) throw new AppError("invalid_input", "missing stripe-signature");
      try {
        return await stripe.webhooks.constructEventAsync(rawBody, signature, opts.webhookSecret);
      } catch {
        throw new AppError("invalid_input", "bad stripe signature");
      }
    },
    async retrieveCheckoutSession(id) {
      const s = await stripe.checkout.sessions.retrieve(id);
      return {
        id: s.id,
        paymentStatus: s.payment_status,
        status: s.status,
        orderId: s.metadata?.order_id ?? null,
        shopOrderId: s.metadata?.shop_order_id ?? null,
        shopCartId: s.metadata?.shop_cart_id ?? null,
        shipping: shippingOf(s),
        userId: s.client_reference_id,
        amountTotal: s.amount_total,
        currency: s.currency,
        paymentIntentId: typeof s.payment_intent === "string" ? s.payment_intent : (s.payment_intent?.id ?? null),
        livemode: s.livemode,
      };
    },
    async createCheckoutSession(input) {
      const s = await stripe.checkout.sessions.create(
        {
          mode: "payment",
          line_items: [{ price: input.priceId, quantity: 1 }],
          client_reference_id: input.userId,
          metadata: { order_id: input.orderId },
          payment_intent_data: { metadata: { order_id: input.orderId } },
          ...(input.cardOnly ? { payment_method_types: ["card" as const] } : {}),
          ...(input.expiresAt ? { expires_at: Math.floor(input.expiresAt.getTime() / 1000) } : {}),
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          locale: "ja",
        },
        { idempotencyKey: `checkout:${input.orderId}:${input.idempotencyKey}` },
      );
      if (!s.url) throw new AppError("unavailable", "stripe returned no checkout url");
      return { id: s.id, url: s.url };
    },
    async createShopCheckoutSession(input) {
      const s = await stripe.checkout.sessions.create(
        {
          mode: "payment",
          line_items: [{
            price_data: { currency: "jpy", unit_amount: input.unitAmountJpy, product_data: { name: input.title } },
            quantity: input.quantity,
          }],
          ...(input.collectShipping
            ? {
                shipping_address_collection: { allowed_countries: ["JP"] },
                phone_number_collection: { enabled: true },
                shipping_options: [{
                  shipping_rate_data: {
                    type: "fixed_amount",
                    display_name: "送料",
                    fixed_amount: { amount: input.shippingJpy, currency: "jpy" },
                  },
                }],
              }
            : {}),
          ...(input.cardOnly ? { payment_method_types: ["card" as const] } : {}),
          custom_text: { submit: { message: input.submitNote } },
          client_reference_id: input.userId,
          metadata: { shop_order_id: input.shopOrderId },
          payment_intent_data: { metadata: { shop_order_id: input.shopOrderId } },
          expires_at: Math.floor(input.expiresAt.getTime() / 1000),
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          locale: "ja",
        },
        { idempotencyKey: `shopcheckout:${input.shopOrderId}:${input.idempotencyKey}` },
      );
      if (!s.url) throw new AppError("unavailable", "stripe returned no checkout url");
      return { id: s.id, url: s.url };
    },
    async createShopCartCheckoutSession(input) {
      const s = await stripe.checkout.sessions.create(
        {
          mode: "payment",
          line_items: input.lines.map((l) => ({
            price_data: { currency: "jpy", unit_amount: l.unitAmountJpy, product_data: { name: l.title } },
            quantity: l.quantity,
          })),
          shipping_address_collection: { allowed_countries: ["JP"] },
          phone_number_collection: { enabled: true },
          shipping_options: [{
            shipping_rate_data: {
              type: "fixed_amount",
              display_name: "送料（まとめて 1 回）",
              fixed_amount: { amount: input.shippingJpy, currency: "jpy" },
            },
          }],
          custom_text: { submit: { message: input.submitNote } },
          client_reference_id: input.userId,
          metadata: { shop_cart_id: input.shopCartId },
          payment_intent_data: { metadata: { shop_cart_id: input.shopCartId } },
          expires_at: Math.floor(input.expiresAt.getTime() / 1000),
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          locale: "ja",
        },
        { idempotencyKey: `shopcart:${input.shopCartId}:${input.idempotencyKey}` },
      );
      if (!s.url) throw new AppError("unavailable", "stripe returned no checkout url");
      return { id: s.id, url: s.url };
    },
  };
}

function shippingOf(s: Stripe.Checkout.Session): ShopShipping | null {
  const d = s.collected_information?.shipping_details;
  if (!d) return null;
  const a = d.address;
  return {
    name: d.name ?? "",
    postalCode: a.postal_code ?? "",
    state: a.state ?? "",
    city: a.city ?? "",
    line1: a.line1 ?? "",
    line2: a.line2 ?? "",
    phone: s.customer_details?.phone ?? "",
  };
}

export type StripeAction =
  | { kind: "session_paid"; sessionId: string }
  | { kind: "session_pending"; sessionId: string; orderId: string | null; shopOrderId: string | null; shopCartId?: string | null }
  | { kind: "session_closed"; orderId: string | null; shopOrderId: string | null; shopCartId?: string | null; state: "failed" | "canceled" }
  | { kind: "refund"; paymentIntentId: string; full: boolean }
  | { kind: "dispute_lost"; paymentIntentId: string }
  | { kind: "ignore"; reason: string };

/**
 * What the webhook inbox keeps of a Stripe event: only the fields processing reads (ids, status,
 * metadata, amounts). Names, emails, phone numbers and addresses (customer_details,
 * collected_information, shipping, billing_details) are never stored: the address the shop needs
 * is read from the re-fetched Checkout Session into the order, which is erased on schedule (audit).
 */
const KEEP_OBJECT_FIELDS = [
  "id", "object", "status", "payment_status", "payment_intent", "metadata", "client_reference_id", "mode",
  "livemode", "currency", "amount", "amount_total", "amount_refunded", "refunded", "created",
] as const;
export function redactStripeEvent(ev: Stripe.Event): Record<string, unknown> {
  const o = (ev.data?.object ?? {}) as unknown as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  for (const k of KEEP_OBJECT_FIELDS) if (k in o) kept[k] = o[k];
  // payment_intent may be expanded into an object with billing details: keep its id only.
  const pi = kept.payment_intent;
  if (pi && typeof pi === "object") kept.payment_intent = (pi as { id?: unknown }).id ?? null;
  return { id: ev.id, object: "event", type: ev.type, livemode: ev.livemode, created: ev.created, api_version: ev.api_version, data: { object: kept } };
}

export function classifyStripeEvent(ev: Stripe.Event): StripeAction {
  switch (ev.type) {
    case "checkout.session.completed": {
      const s = ev.data.object;
      if (s.payment_status === "paid") return { kind: "session_paid", sessionId: s.id };
      return { kind: "session_pending", sessionId: s.id, ...sessionIds(s) };
    }
    case "checkout.session.async_payment_succeeded":
      return { kind: "session_paid", sessionId: ev.data.object.id };
    case "checkout.session.async_payment_failed":
      return { kind: "session_closed", ...sessionIds(ev.data.object), state: "failed" };
    case "checkout.session.expired":
      return { kind: "session_closed", ...sessionIds(ev.data.object), state: "canceled" };
    case "charge.refunded": {
      const c = ev.data.object;
      const pi = typeof c.payment_intent === "string" ? c.payment_intent : c.payment_intent?.id;
      if (!pi) return { kind: "ignore", reason: "refund without payment intent" };
      return { kind: "refund", paymentIntentId: pi, full: c.refunded || c.amount_refunded >= c.amount };
    }
    case "charge.dispute.closed": {
      const d = ev.data.object;
      const pi = typeof d.payment_intent === "string" ? d.payment_intent : d.payment_intent?.id;
      if (d.status === "lost" && pi) return { kind: "dispute_lost", paymentIntentId: pi };
      return { kind: "ignore", reason: `dispute ${d.status}` };
    }
    default:
      return { kind: "ignore", reason: `event ${ev.type} not used` };
  }
}

function sessionIds(s: Stripe.Checkout.Session): { orderId: string | null; shopOrderId: string | null; shopCartId: string | null } {
  return { orderId: s.metadata?.order_id ?? null, shopOrderId: s.metadata?.shop_order_id ?? null, shopCartId: s.metadata?.shop_cart_id ?? null };
}
