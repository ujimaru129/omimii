import { attachmentDisposition, base64Decode, contentRange, parseRange, ticketContentType, verifyMediaTicket } from "@mimii/domain";

/**
 * Minimal subset of the R2 bucket API we depend on. Kept structural so tests and the local dev
 * server can provide a file-backed implementation.
 */
export interface MediaObjectHead {
  size: number;
  httpEtag: string;
}
export interface MediaObjectBody extends MediaObjectHead {
  body: ReadableStream<Uint8Array>;
}
export interface MediaBucket {
  head(key: string): Promise<MediaObjectHead | null>;
  get(key: string, options?: { range?: { offset: number; length: number } }): Promise<MediaObjectBody | null>;
}

export interface MediaEnv {
  PRIVATE: MediaBucket;
  MEDIA_TICKET_SECRET: string; // base64, >= 32 bytes
  ALLOWED_ORIGINS?: string;    // comma separated, for the Web library (W02)
}

// Authorised responses must never be stored by shared caches (SPEC 6).
const PRIVATE_HEADERS = {
  "cache-control": "private, no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

function corsHeaders(req: Request, env: MediaEnv): Record<string, string> {
  const origin = req.headers.get("origin");
  const allowed = (env.ALLOWED_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!origin || !allowed.includes(origin)) return {};
  return {
    "access-control-allow-origin": origin,
    "access-control-expose-headers": "content-range, content-length, accept-ranges, etag, content-disposition",
    vary: "origin",
  };
}

function plain(status: number, extra: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { ...PRIVATE_HEADERS, ...extra } });
}

export async function handleMedia(req: Request, env: MediaEnv, nowSeconds?: number): Promise<Response> {
  const cors = corsHeaders(req, env);
  if (req.method === "OPTIONS") {
    return plain(204, { ...cors, "access-control-allow-methods": "GET, HEAD", "access-control-allow-headers": "range, authorization", "access-control-max-age": "600" });
  }
  if (req.method !== "GET" && req.method !== "HEAD") return plain(405, { allow: "GET, HEAD", ...cors });

  // Preferred: GET /m with "Authorization: Bearer <ticket>" so the ticket never appears in URLs
  // (platform request logs record URLs). Fallback: GET /m/<ticket> for players without headers.
  const url = new URL(req.url);
  let ticket: string | undefined;
  if (url.pathname === "/m") {
    ticket = /^Bearer\s+([A-Za-z0-9_.-]+)$/.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!ticket) return plain(401, cors);
  } else {
    ticket = /^\/m\/([A-Za-z0-9_.-]+)$/.exec(url.pathname)?.[1];
    if (!ticket) return plain(404, cors);
  }

  const secret = base64Decode(env.MEDIA_TICKET_SECRET);
  const verdict = await verifyMediaTicket(ticket, secret, nowSeconds === undefined ? {} : { nowSeconds });
  // 403 for every ticket problem; the client re-requests a ticket from the API and resumes (T15).
  if (!verdict.ok) return plain(403, { ...cors, "x-ticket-error": verdict.error });
  const key = verdict.payload.key;

  const head = await env.PRIVATE.head(key);
  if (!head) return plain(404, cors);

  // If-Range: only honour the range when the validator still matches.
  const ifRange = req.headers.get("if-range");
  const rangeHeader = ifRange && ifRange !== head.httpEtag ? null : req.headers.get("range");
  const range = parseRange(rangeHeader, head.size);
  const base: Record<string, string> = {
    ...PRIVATE_HEADERS,
    ...cors,
    "accept-ranges": "bytes",
    etag: head.httpEtag,
    // Photobook photos (ADR-0018) are JPEG; bonuses (ADR-0022) are JPEG / AAC / MP4 by extension. The
    // ticket schema ties purpose "photo" to photos/ keys and "bonus" to bonuses/ keys.
    "content-type": ticketContentType(verdict.payload),
    // Files the buyer keeps (ADR-0023) download with their name; everything else plays inline.
    ...(verdict.payload.pur === "file" && verdict.payload.fn ? { "content-disposition": attachmentDisposition(verdict.payload.fn) } : {}),
  };

  if (range.kind === "unsatisfiable") {
    return new Response(null, { status: 416, headers: { ...base, "content-range": `bytes */${head.size}` } });
  }
  if (range.kind === "full") {
    if (req.method === "HEAD") return new Response(null, { status: 200, headers: { ...base, "content-length": String(head.size) } });
    const obj = await env.PRIVATE.get(key);
    if (!obj) return plain(404, cors);
    return new Response(obj.body, { status: 200, headers: { ...base, "content-length": String(head.size) } });
  }
  const length = range.end - range.start + 1;
  const headers = { ...base, "content-length": String(length), "content-range": contentRange(range.start, range.end, head.size) };
  if (req.method === "HEAD") return new Response(null, { status: 206, headers });
  const obj = await env.PRIVATE.get(key, { range: { offset: range.start, length } });
  if (!obj) return plain(404, cors);
  return new Response(obj.body, { status: 206, headers });
}
