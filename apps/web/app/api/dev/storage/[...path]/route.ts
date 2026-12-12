import { storage } from "../../../../../src/deps";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Local development only: stands in for R2 (signed PUT/GET, public bucket reads). Disabled unless
 * STORAGE_DRIVER=local and APP_ENV=dev; objectStoreFromEnv refuses local storage elsewhere too.
 */
type Ctx = { params: Promise<{ path: string[] }> };
async function run(req: Request, { params }: Ctx): Promise<Response> {
  if (process.env.STORAGE_DRIVER !== "local" || process.env.APP_ENV !== "dev") return new Response("not found", { status: 404 });
  const store = storage();
  if (!store.handler) return new Response("not found", { status: 404 });
  return store.handler(req, (await params).path);
}

export const GET = run;
export const HEAD = run;
export const PUT = run;
