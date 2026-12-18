import { getSentGift } from "@mimii/server";
import { deps } from "../../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The buyer's gift with its link; while unpaid it verifies the payment with Stripe server-side. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return getSentGift(deps())(req, (await params).id);
}
