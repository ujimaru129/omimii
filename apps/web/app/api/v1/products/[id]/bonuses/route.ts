import { getBonuses } from "@mimii/server";
import { deps } from "../../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Purchase bonuses (ADR-0022): a paid order of the product; tickets only, never storage URLs. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return getBonuses(deps())(req, (await params).id);
}
