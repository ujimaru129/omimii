import { adminPublish } from "@mimii/server";
import { deps } from "../../../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminPublish(deps())(req, (await params).id);
}
