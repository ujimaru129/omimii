import { deleteFollow, putFollow } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ castId: string }> };

export async function PUT(req: Request, { params }: Ctx) {
  return putFollow(deps())(req, (await params).castId);
}

export async function DELETE(req: Request, { params }: Ctx) {
  return deleteFollow(deps())(req, (await params).castId);
}
