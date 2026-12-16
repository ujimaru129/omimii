import { shopCheckout } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Stripe Checkout for goods / lotteries. Prices and addresses never come from the client. */
export const POST = (req: Request) => shopCheckout(deps())(req);
