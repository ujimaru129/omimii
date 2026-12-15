import { getProductFiles } from "@mimii/server";
import { deps } from "../../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** File downloads (ADR-0023): what the caller may keep of this product. No tickets here. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return getProductFiles(deps())(req, (await params).id);
}
