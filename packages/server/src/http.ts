import { AppError, fromDbError } from "./errors";
import { z } from "zod";

const NO_STORE = { "cache-control": "private, no-store", "content-type": "application/json; charset=utf-8" };

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...NO_STORE, ...headers } });
}

export function requestId(req: Request): string {
  return req.headers.get("x-request-id") ?? crypto.randomUUID();
}

/** Strips tickets/tokens from URLs before anything is logged (SPEC 6). */
export function redactUrl(url: string): string {
  return url.replace(/\/m\/[^/?#]+/g, "/m/[redacted]").replace(/([?&](token|ticket|sig)=)[^&#]+/gi, "$1[redacted]");
}

export type Handler = (req: Request) => Promise<Response>;

export function handle(fn: Handler, log?: (msg: string, f: Record<string, unknown>) => void): Handler {
  return async (req) => {
    const rid = requestId(req);
    try {
      return await fn(req);
    } catch (err) {
      const app = err instanceof AppError ? err : err instanceof z.ZodError ? new AppError("invalid_input", "invalid request") : fromDbError(err);
      if (app) {
        const retryAfter = (app.detail as { retryAfter?: number } | undefined)?.retryAfter;
        return json(
          { error: { code: app.code, message: app.message, requestId: rid, ...(app.reason ? { reason: app.reason } : {}) } },
          app.status,
          retryAfter ? { "retry-after": String(retryAfter) } : {},
        );
      }
      log?.("unhandled error", { requestId: rid, url: redactUrl(req.url), error: err instanceof Error ? err.message : String(err) });
      return json({ error: { code: "internal", message: "internal error", requestId: rid } }, 500);
    }
  };
}

export async function readJson<T>(req: Request, schema: z.ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new AppError("invalid_input", "body must be JSON");
  }
  return schema.parse(body);
}
