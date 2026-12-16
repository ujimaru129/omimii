import { listShopItems } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Goods and lotteries on sale (ADR-0031). 404 feature_disabled while both shop flags are off. */
export const GET = (req: Request) => listShopItems(deps())(req);
