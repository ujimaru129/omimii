import { checkout } from "@mimii/server";
import { deps } from "../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (req: Request) => checkout(deps())(req);
