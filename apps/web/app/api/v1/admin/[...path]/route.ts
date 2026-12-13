import { adminApi } from "@mimii/server";
import { adminDeps } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ path: string[] }> };
const run = async (req: Request, { params }: Ctx) => adminApi(adminDeps())(req, (await params).path);

export const GET = run;
export const POST = run;
export const PUT = run;
export const PATCH = run;
export const DELETE = run;
