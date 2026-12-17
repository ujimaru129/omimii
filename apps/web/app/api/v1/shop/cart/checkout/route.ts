import { shopCartCheckout } from "@mimii/server";
import { deps } from "../../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Stripe Checkout for a cart of goods (B41): one payment, one shipping fee. Prices never come from the client. */
export const POST = (req: Request) => shopCartCheckout(deps())(req);
