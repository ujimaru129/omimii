import { listPhotobooks } from "@mimii/server";
import { deps } from "../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return listPhotobooks(deps())(req);
}
