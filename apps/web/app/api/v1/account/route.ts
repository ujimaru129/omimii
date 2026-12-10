import { deleteAccount } from "@mimii/server";
import { deps } from "../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const DELETE = (req: Request) => deleteAccount(deps())(req);
