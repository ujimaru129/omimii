import { registerPushDevice, unregisterPushDevice } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PUT(req: Request) {
  return registerPushDevice(deps())(req);
}

export async function DELETE(req: Request) {
  return unregisterPushDevice(deps())(req);
}
