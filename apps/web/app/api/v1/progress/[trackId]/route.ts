import { saveProgress } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(req: Request, { params }: { params: Promise<{ trackId: string }> }) {
  return saveProgress(deps())(req, (await params).trackId);
}
