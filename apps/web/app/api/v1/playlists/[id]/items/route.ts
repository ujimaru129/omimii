import { addPlaylistItem } from "@mimii/server";
import { deps } from "../../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: Request, { params }: Ctx) {
  return addPlaylistItem(deps())(req, (await params).id);
}
