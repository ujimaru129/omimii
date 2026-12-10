import * as ed from "@noble/ed25519";
import { sha512 } from "@noble/hashes/sha2.js";
import { z } from "zod";
import { base64UrlDecode, base64UrlEncode, utf8 } from "./encoding";

// Synchronous SHA-512 so verification also works where WebCrypto is unavailable (React Native).
ed.hashes.sha512 = sha512;

/**
 * Offline download license (SPEC 6, API POST /v1/media/license). Signed with Ed25519 by the API;
 * the app holds only the public key. Bound to user, device, track and asset version.
 * Format: "L1.<base64url(json)>.<base64url(signature)>"
 */
export const OfflineLicensePayload = z.object({
  v: z.literal(1),
  lid: z.uuid(),
  sub: z.uuid(),
  trk: z.uuid(),
  ast: z.uuid(),
  ver: z.int().positive(),
  dev: z.string().min(8).max(128),
  env: z.enum(["sandbox", "production"]),
  iat: z.int(),
  exp: z.int(),
}).strict();
export type OfflineLicensePayload = z.infer<typeof OfflineLicensePayload>;

const PREFIX = "L1";

export function signOfflineLicense(payload: OfflineLicensePayload, secretKey32: Uint8Array): string {
  const parsed = OfflineLicensePayload.parse(payload);
  if (parsed.exp <= parsed.iat) throw new Error("license exp must be after iat");
  const body = base64UrlEncode(utf8.encode(JSON.stringify(parsed)));
  const sig = ed.sign(utf8.encode(`${PREFIX}.${body}`), secretKey32);
  return `${PREFIX}.${body}.${base64UrlEncode(sig)}`;
}

export function publicKeyFromSecret(secretKey32: Uint8Array): Uint8Array {
  return ed.getPublicKey(secretKey32);
}

export type LicenseDecision =
  | { ok: true; payload: OfflineLicensePayload; remainingMs: number }
  | { ok: false; reason: "malformed" | "bad_signature" | "wrong_user" | "wrong_device" | "expired" | "clock_rollback" | "not_yet_valid" };

export interface LicenseContext {
  userId: string;
  deviceId: string;
  /** device wall-clock time */
  nowMs: number;
  /**
   * Highest trusted time the app has observed (server time from the last online response, or the
   * highest local time seen since). Persisted in secure storage. Used to detect clock rollback,
   * which would otherwise extend an expired license.
   */
  highWaterMs: number;
  rollbackToleranceMs?: number;
}

export function evaluateOfflineLicense(license: string, publicKey: Uint8Array, ctx: LicenseContext): LicenseDecision {
  const parts = license.split(".");
  if (parts.length !== 3 || parts[0] !== PREFIX || !parts[1] || !parts[2]) return { ok: false, reason: "malformed" };
  let payload: OfflineLicensePayload;
  let sig: Uint8Array;
  try {
    sig = base64UrlDecode(parts[2]);
    payload = OfflineLicensePayload.parse(JSON.parse(utf8.decode(base64UrlDecode(parts[1]))));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  let valid: boolean;
  try {
    valid = ed.verify(sig, utf8.encode(`${PREFIX}.${parts[1]}`), publicKey);
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "bad_signature" };
  if (payload.sub !== ctx.userId) return { ok: false, reason: "wrong_user" };
  if (payload.dev !== ctx.deviceId) return { ok: false, reason: "wrong_device" };
  const tolerance = ctx.rollbackToleranceMs ?? 10 * 60_000;
  if (ctx.nowMs + tolerance < ctx.highWaterMs) return { ok: false, reason: "clock_rollback" };
  // Effective time is never earlier than the high-water mark, so rolling the clock back cannot
  // resurrect an expired license.
  const effectiveMs = Math.max(ctx.nowMs, ctx.highWaterMs);
  if (payload.iat * 1000 > effectiveMs + tolerance) return { ok: false, reason: "not_yet_valid" };
  const remainingMs = payload.exp * 1000 - effectiveMs;
  if (remainingMs <= 0) return { ok: false, reason: "expired" };
  return { ok: true, payload, remainingMs };
}
