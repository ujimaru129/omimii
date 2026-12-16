import { bonusLicense } from "@mimii/server";
import { deps } from "../../../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Offline purchase bonuses in the app (ADR-0027): a signed 7-day license for this device. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return bonusLicense(deps())(req, (await params).id);
}
