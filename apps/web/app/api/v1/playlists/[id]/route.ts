import { deletePlaylist, getPlaylist, updatePlaylist } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: Request, { params }: Ctx) {
  return getPlaylist(deps())(req, (await params).id);
}

export async function PUT(req: Request, { params }: Ctx) {
  return updatePlaylist(deps())(req, (await params).id);
}

export async function DELETE(req: Request, { params }: Ctx) {
  return deletePlaylist(deps())(req, (await params).id);
}
