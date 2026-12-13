import { getNotificationSettings, putNotificationSettings } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return getNotificationSettings(deps())(req);
}

export async function PUT(req: Request) {
  return putNotificationSettings(deps())(req);
}
