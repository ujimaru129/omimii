import { shopBuyer } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Birth month and this month's lottery cap for minors (ADR-0031 §10). */
export const GET = (req: Request) => shopBuyer(deps())(req);
export const PUT = (req: Request) => shopBuyer(deps())(req);
