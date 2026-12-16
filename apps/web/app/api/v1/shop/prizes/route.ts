import { listShopPrizes } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Digital prizes the user won and still holds: tickets only, never storage URLs. */
export const GET = (req: Request) => listShopPrizes(deps())(req);
