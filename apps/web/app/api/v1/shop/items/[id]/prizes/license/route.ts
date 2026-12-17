import { shopPrizeLicense } from "@mimii/server";
import { deps } from "../../../../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Offline voice / video lottery prizes in the app (ADR-0031 §6): a signed 7-day license for this device. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return shopPrizeLicense(deps())(req, (await params).id);
}
