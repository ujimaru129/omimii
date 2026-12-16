import { getShopOrder } from "@mimii/server";
import { deps } from "../../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Confirmation polling: verifies with Stripe / RevenueCat server-side, never trusts the redirect. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return getShopOrder(deps())(req, (await params).id);
}
