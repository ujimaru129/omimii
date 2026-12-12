import Stripe from "stripe";
import { AppError } from "../errors";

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
  }): Promise<{ id: string; url: string }>;
}

export interface VerifiedCheckoutSession {
  id: string;
  /** Stripe may add values; only the literal "paid" is treated as paid. */
  paymentStatus: string;
  status: string | null;
  orderId: string | null;          // metadata.order_id, set by our server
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
          success_url: input.successUrl,
          cancel_url: input.cancelUrl,
          locale: "ja",
        },
        { idempotencyKey: `checkout:${input.orderId}:${input.idempotencyKey}` },
      );
      if (!s.url) throw new AppError("unavailable", "stripe returned no checkout url");
      return { id: s.id, url: s.url };
    },
  };
}

export type StripeAction =
  | { kind: "session_paid"; sessionId: string }
  | { kind: "session_pending"; sessionId: string; orderId: string | null }
  | { kind: "session_closed"; orderId: string | null; state: "failed" | "canceled" }
  | { kind: "refund"; paymentIntentId: string; full: boolean }
  | { kind: "dispute_lost"; paymentIntentId: string }
  | { kind: "ignore"; reason: string };

export function classifyStripeEvent(ev: Stripe.Event): StripeAction {
  switch (ev.type) {
    case "checkout.session.completed": {
      const s = ev.data.object;
      if (s.payment_status === "paid") return { kind: "session_paid", sessionId: s.id };
      return { kind: "session_pending", sessionId: s.id, orderId: s.metadata?.order_id ?? null };
    }
    case "checkout.session.async_payment_succeeded":
      return { kind: "session_paid", sessionId: ev.data.object.id };
    case "checkout.session.async_payment_failed":
      return { kind: "session_closed", orderId: ev.data.object.metadata?.order_id ?? null, state: "failed" };
    case "checkout.session.expired":
      return { kind: "session_closed", orderId: ev.data.object.metadata?.order_id ?? null, state: "canceled" };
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
