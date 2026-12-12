import { createPlaylist, listPlaylists } from "@mimii/server";
import { deps } from "../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return listPlaylists(deps())(req);
}

export async function POST(req: Request) {
  return createPlaylist(deps())(req);
}
