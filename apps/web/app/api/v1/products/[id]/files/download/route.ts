import { downloadProductFile } from "@mimii/server";
import { deps } from "../../../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** File downloads (ADR-0023): attachment tickets for one file or every photo; each call is logged. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return downloadProductFile(deps())(req, (await params).id);
}
