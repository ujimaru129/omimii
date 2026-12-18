import { z } from "zod";
import { base64UrlDecode, base64UrlEncode, timingSafeEqual, utf8 } from "./encoding";

/**
 * Short-lived media ticket (SPEC 6): signed by the API after an entitlement check, verified by the
 * media Worker without a DB round trip. HMAC-SHA256 via WebCrypto (works in Workers and Node >= 20).
 *
 * Format: "v1.<base64url(json payload)>.<base64url(hmac)>"
 */
export const MediaPurpose = z.enum(["stream", "download"]);
export type MediaPurpose = z.infer<typeof MediaPurpose>;
/**
 * Ticket purposes: audio (stream/download), a photobook photo (ADR-0018), a purchase bonus (ADR-0022)
 * and a file the buyer keeps (ADR-0023: a voice track's delivery AAC or the buyer's own marked photo,
 * sent as an attachment with the file name in `fn`).
 */
export const TicketPurpose = z.enum(["stream", "download", "photo", "bonus", "file"]);
export type TicketPurpose = z.infer<typeof TicketPurpose>;

// File names for attachments: no control characters, quotes, slashes or backslashes.
// eslint-disable-next-line no-control-regex
const FILE_NAME = /^[^\u0000-\u001f\u007f"\\/]+$/;
/** A buyer's own marked photo copy (ADR-0021): never the unmarked viewing size. */
const MARKED_PHOTO_KEY = /^photos\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/m\/[0-9a-f-]{36}\.jpg$/;

export const MediaTicketPayload = z.object({
  v: z.literal(1),
  sub: z.uuid(),            // user id
  trk: z.uuid(),            // track id (audio, audio file) / photo id (photo, photo file) / bonus id (bonus)
  ast: z.uuid(),            // asset id (audio, audio file) / product id (photo, bonus, photo file)
  ver: z.int().positive(),  // asset version (photos: 1)
  // Private object key: delivery audio, a photobook's viewing copy / thumbnail, or a bonus's
  // processed file (bonuses/...: .jpg, .m4a, .mp4). Never a master.
  key: z.string().min(1).max(512).regex(/^(delivery|photos|bonuses)\/[A-Za-z0-9/_.-]+$/),
  pur: TicketPurpose,
  /** Attachment file name (purpose "file" only). */
  // 150 characters (safeFileName) can be 300 UTF-16 units when they are emoji.
  fn: z.string().min(1).max(320).regex(FILE_NAME).optional(),
  iat: z.int(),
  exp: z.int(),
}).strict()
  .refine((p) => p.pur !== "photo" || p.key.startsWith("photos/"), { message: "purpose does not match the object" })
  .refine((p) => !p.key.startsWith("photos/") || p.pur === "photo" || p.pur === "file", { message: "purpose does not match the object" })
  .refine((p) => (p.pur === "bonus") === p.key.startsWith("bonuses/"), { message: "purpose does not match the object" })
  .refine((p) => p.pur !== "file" || p.key.startsWith("delivery/") || MARKED_PHOTO_KEY.test(p.key), { message: "purpose does not match the object" })
  .refine((p) => (p.pur === "file") === (p.fn !== undefined), { message: "a file name goes with purpose file only" });

/** Content type the media Worker sends for a ticket's object. */
export function ticketContentType(p: Pick<MediaTicketPayload, "pur" | "key">): string {
  if (p.pur === "photo") return "image/jpeg";
  if (p.pur === "bonus" || p.pur === "file") {
    if (p.key.endsWith(".jpg")) return "image/jpeg";
    if (p.key.endsWith(".mp4")) return "video/mp4";
  }
  return "audio/mp4";
}

/**
 * Content-Disposition for purpose "file": an ASCII fallback plus the UTF-8 name (RFC 6266 / 5987),
 * so Japanese titles survive in every current browser.
 */
export function attachmentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\%;]/g, "_");
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
export type MediaTicketPayload = z.infer<typeof MediaTicketPayload>;

const PREFIX = "v1";
export const MAX_TICKET_TTL_SECONDS = 15 * 60;

async function hmacKey(secret: Uint8Array): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error("media ticket secret must be >= 32 bytes");
  return crypto.subtle.importKey("raw", secret as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

async function mac(secret: Uint8Array, data: string): Promise<Uint8Array> {
  const key = await hmacKey(secret);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8.encode(data) as BufferSource));
}

export async function signMediaTicket(
  input: Omit<MediaTicketPayload, "v" | "iat" | "exp">,
  secret: Uint8Array,
  opts: { ttlSeconds: number; nowSeconds?: number },
): Promise<{ ticket: string; expiresAt: Date }> {
  if (opts.ttlSeconds <= 0 || opts.ttlSeconds > MAX_TICKET_TTL_SECONDS) throw new Error("invalid ticket ttl");
  const iat = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  const payload = MediaTicketPayload.parse({ v: 1, ...input, iat, exp: iat + opts.ttlSeconds });
  const body = base64UrlEncode(utf8.encode(JSON.stringify(payload)));
  const sig = base64UrlEncode(await mac(secret, `${PREFIX}.${body}`));
  return { ticket: `${PREFIX}.${body}.${sig}`, expiresAt: new Date(payload.exp * 1000) };
}

export type TicketError = "malformed" | "bad_signature" | "expired" | "not_yet_valid";
export type TicketResult = { ok: true; payload: MediaTicketPayload } | { ok: false; error: TicketError };

export async function verifyMediaTicket(
  ticket: string,
  secret: Uint8Array,
  opts: { nowSeconds?: number; clockSkewSeconds?: number } = {},
): Promise<TicketResult> {
  const parts = ticket.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX || !parts[1] || !parts[2]) return { ok: false, error: "malformed" };
  let given: Uint8Array;
  try {
    given = base64UrlDecode(parts[2]);
  } catch {
    return { ok: false, error: "malformed" };
  }
  const expected = await mac(secret, `${PREFIX}.${parts[1]}`);
  if (!timingSafeEqual(given, expected)) return { ok: false, error: "bad_signature" };
  let payload: MediaTicketPayload;
  try {
    payload = MediaTicketPayload.parse(JSON.parse(utf8.decode(base64UrlDecode(parts[1]))));
  } catch {
    return { ok: false, error: "malformed" };
  }
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  const skew = opts.clockSkewSeconds ?? 30;
  if (payload.exp - payload.iat > MAX_TICKET_TTL_SECONDS) return { ok: false, error: "malformed" };
  if (payload.iat > now + skew) return { ok: false, error: "not_yet_valid" };
  if (payload.exp <= now) return { ok: false, error: "expired" };
  return { ok: true, payload };
}
