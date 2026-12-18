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

/**
 * `trackId`: the track about to play. A license signed for another track (a stored license copied to
 * another track's slot) is refused.
 */
export function evaluateOfflineLicense(
  license: string, publicKey: Uint8Array, ctx: LicenseContext & { trackId?: string },
): LicenseDecision | { ok: false; reason: "wrong_track" } {
  const d = evaluateSigned(PREFIX, OfflineLicensePayload, license, publicKey, ctx);
  if (d.ok && ctx.trackId !== undefined && d.payload.trk !== ctx.trackId) return { ok: false, reason: "wrong_track" };
  return d;
}

/**
 * Offline photobook license (ADR-0026). Same key and checks as the audio license, but its own
 * prefix and payload, so an audio license never opens a photobook and the other way round.
 * Bound to user, device and photobook (product). Format: "P1.<base64url(json)>.<base64url(signature)>"
 */
export const PhotobookLicensePayload = z.object({
  v: z.literal(1),
  lid: z.uuid(),
  sub: z.uuid(),
  pbk: z.uuid(),
  dev: z.string().min(8).max(128),
  env: z.enum(["sandbox", "production"]),
  iat: z.int(),
  exp: z.int(),
}).strict();
export type PhotobookLicensePayload = z.infer<typeof PhotobookLicensePayload>;
const PB_PREFIX = "P1";

export function signPhotobookLicense(payload: PhotobookLicensePayload, secretKey32: Uint8Array): string {
  const parsed = PhotobookLicensePayload.parse(payload);
  if (parsed.exp <= parsed.iat) throw new Error("license exp must be after iat");
  const body = base64UrlEncode(utf8.encode(JSON.stringify(parsed)));
  const sig = ed.sign(utf8.encode(`${PB_PREFIX}.${body}`), secretKey32);
  return `${PB_PREFIX}.${body}.${base64UrlEncode(sig)}`;
}

export type PhotobookLicenseDecision =
  | { ok: true; payload: PhotobookLicensePayload; remainingMs: number }
  | { ok: false; reason: Exclude<LicenseDecision, { ok: true }>["reason"] | "wrong_photobook" };

export function evaluatePhotobookLicense(
  license: string, publicKey: Uint8Array, ctx: LicenseContext & { productId: string },
): PhotobookLicenseDecision {
  const d = evaluateSigned(PB_PREFIX, PhotobookLicensePayload, license, publicKey, ctx);
  if (d.ok && d.payload.pbk !== ctx.productId) return { ok: false, reason: "wrong_photobook" };
  return d;
}

/**
 * Offline purchase-bonus license (ADR-0027). Same key and checks again, its own prefix and payload:
 * one license covers the voice / video bonuses of one product on one device.
 * Format: "B1.<base64url(json)>.<base64url(signature)>"
 */
export const BonusLicensePayload = z.object({
  v: z.literal(1),
  lid: z.uuid(),
  sub: z.uuid(),
  bnp: z.uuid(),
  dev: z.string().min(8).max(128),
  env: z.enum(["sandbox", "production"]),
  iat: z.int(),
  exp: z.int(),
}).strict();
export type BonusLicensePayload = z.infer<typeof BonusLicensePayload>;
const BN_PREFIX = "B1";

export function signBonusLicense(payload: BonusLicensePayload, secretKey32: Uint8Array): string {
  const parsed = BonusLicensePayload.parse(payload);
  if (parsed.exp <= parsed.iat) throw new Error("license exp must be after iat");
  const body = base64UrlEncode(utf8.encode(JSON.stringify(parsed)));
  const sig = ed.sign(utf8.encode(`${BN_PREFIX}.${body}`), secretKey32);
  return `${BN_PREFIX}.${body}.${base64UrlEncode(sig)}`;
}

export type BonusLicenseDecision =
  | { ok: true; payload: BonusLicensePayload; remainingMs: number }
  | { ok: false; reason: Exclude<LicenseDecision, { ok: true }>["reason"] | "wrong_product" };

export function evaluateBonusLicense(
  license: string, publicKey: Uint8Array, ctx: LicenseContext & { productId: string },
): BonusLicenseDecision {
  const d = evaluateSigned(BN_PREFIX, BonusLicensePayload, license, publicKey, ctx);
  if (d.ok && d.payload.bnp !== ctx.productId) return { ok: false, reason: "wrong_product" };
  return d;
}

/**
 * Offline lottery-prize license (ADR-0031 §6, B43). Same key and checks, its own prefix and payload:
 * one license covers the voice / video prizes the user won in one lottery (shop item) on one device.
 * Format: "K1.<base64url(json)>.<base64url(signature)>"
 */
export const PrizeLicensePayload = z.object({
  v: z.literal(1),
  lid: z.uuid(),
  sub: z.uuid(),
  lot: z.uuid(),
  dev: z.string().min(8).max(128),
  env: z.enum(["sandbox", "production"]),
  iat: z.int(),
  exp: z.int(),
}).strict();
export type PrizeLicensePayload = z.infer<typeof PrizeLicensePayload>;
const PZ_PREFIX = "K1";

export function signPrizeLicense(payload: PrizeLicensePayload, secretKey32: Uint8Array): string {
  const parsed = PrizeLicensePayload.parse(payload);
  if (parsed.exp <= parsed.iat) throw new Error("license exp must be after iat");
  const body = base64UrlEncode(utf8.encode(JSON.stringify(parsed)));
  const sig = ed.sign(utf8.encode(`${PZ_PREFIX}.${body}`), secretKey32);
  return `${PZ_PREFIX}.${body}.${base64UrlEncode(sig)}`;
}

export type PrizeLicenseDecision =
  | { ok: true; payload: PrizeLicensePayload; remainingMs: number }
  | { ok: false; reason: Exclude<LicenseDecision, { ok: true }>["reason"] | "wrong_lottery" };

export function evaluatePrizeLicense(
  license: string, publicKey: Uint8Array, ctx: LicenseContext & { itemId: string },
): PrizeLicenseDecision {
  const d = evaluateSigned(PZ_PREFIX, PrizeLicensePayload, license, publicKey, ctx);
  if (d.ok && d.payload.lot !== ctx.itemId) return { ok: false, reason: "wrong_lottery" };
  return d;
}

type Signed = { sub: string; dev: string; iat: number; exp: number };
type Decision<T> = { ok: true; payload: T; remainingMs: number } | Exclude<LicenseDecision, { ok: true }>;

function evaluateSigned<T extends Signed>(
  prefix: string, schema: z.ZodType<T>, license: string, publicKey: Uint8Array, ctx: LicenseContext,
): Decision<T> {
  const parts = license.split(".");
  if (parts.length !== 3 || parts[0] !== prefix || !parts[1] || !parts[2]) return { ok: false, reason: "malformed" };
  let payload: T;
  let sig: Uint8Array;
  try {
    sig = base64UrlDecode(parts[2]);
    payload = schema.parse(JSON.parse(utf8.decode(base64UrlDecode(parts[1]))));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  let valid: boolean;
  try {
    valid = ed.verify(sig, utf8.encode(`${prefix}.${parts[1]}`), publicKey);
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
