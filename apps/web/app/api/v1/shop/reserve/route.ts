import { shopReserve } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** App: hold draws of a digital lottery before buying its store consumable. */
export const POST = (req: Request) => shopReserve(deps())(req);
