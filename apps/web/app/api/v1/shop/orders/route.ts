import { listShopOrders } from "@mimii/server";
import { deps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (req: Request) => listShopOrders(deps())(req);
