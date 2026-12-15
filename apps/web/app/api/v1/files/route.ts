import { listFileProducts } from "@mimii/server";
import { deps } from "../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** File downloads (ADR-0023): the caller's products that offer them (Web library). */
export const GET = (req: Request) => listFileProducts(deps())(req);
