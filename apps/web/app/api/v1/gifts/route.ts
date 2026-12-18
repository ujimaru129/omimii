import { createGift } from "@mimii/server";
import { deps } from "../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A gift checkout (ADR-0032). 404 feature_disabled while FEATURE_GIFTS is off. */
export const POST = (req: Request) => createGift(deps())(req);
