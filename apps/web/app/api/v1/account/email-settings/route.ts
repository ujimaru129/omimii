import { getEmailSettings, putEmailSettings } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return getEmailSettings(deps())(req);
}

export async function PUT(req: Request) {
  return putEmailSettings(deps())(req);
}
