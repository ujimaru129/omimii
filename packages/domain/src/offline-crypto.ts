import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { utf8 } from "./encoding";

/**
 * At-rest encryption for photobooks saved on a device (ADR-0026). XChaCha20-Poly1305 with a
 * 32-byte key that never leaves the device (the app keeps it in the OS keychain / keystore) and a
 * random 24-byte nonce per file. The associated data names the file's slot (account, photobook,
 * photo, size), so a file copied into another slot, or altered, does not open.
 *
 * This keeps the photos unreadable to anyone who copies the app's files (backups, file browsers).
 * It does not stop someone who controls a rooted / jailbroken device from reading the key, nor
 * screenshots: the same limits as Kindle (ADR-0018 §3, ADR-0026).
 *
 * File layout: "PB1" (3 bytes) | nonce (24) | ciphertext + tag (16).
 */
const MAGIC = utf8.encode("PB1");
export const SEAL_KEY_BYTES = 32;
export const SEAL_NONCE_BYTES = 24;
export const SEAL_OVERHEAD = MAGIC.length + SEAL_NONCE_BYTES + 16;

export interface SealSlot { userId: string; productId: string; photoId: string; size: "view" | "thumb" }
const aad = (s: SealSlot) => utf8.encode(`pb1|${s.userId}|${s.productId}|${s.photoId}|${s.size}`);

export function sealPhoto(key: Uint8Array, nonce: Uint8Array, plain: Uint8Array, slot: SealSlot): Uint8Array {
  if (key.length !== SEAL_KEY_BYTES) throw new Error("seal key must be 32 bytes");
  if (nonce.length !== SEAL_NONCE_BYTES) throw new Error("seal nonce must be 24 bytes");
  const ct = xchacha20poly1305(key, nonce, aad(slot)).encrypt(plain);
  const out = new Uint8Array(MAGIC.length + nonce.length + ct.length);
  out.set(MAGIC, 0);
  out.set(nonce, MAGIC.length);
  out.set(ct, MAGIC.length + nonce.length);
  return out;
}

/** The plain bytes, or null when the file is not ours, damaged, or belongs to another slot. */
export function openPhoto(key: Uint8Array, sealed: Uint8Array, slot: SealSlot): Uint8Array | null {
  if (key.length !== SEAL_KEY_BYTES || sealed.length < SEAL_OVERHEAD) return null;
  for (let i = 0; i < MAGIC.length; i++) if (sealed[i] !== MAGIC[i]) return null;
  const nonce = sealed.subarray(MAGIC.length, MAGIC.length + SEAL_NONCE_BYTES);
  try {
    return xchacha20poly1305(key, nonce, aad(slot)).decrypt(sealed.subarray(MAGIC.length + SEAL_NONCE_BYTES));
  } catch {
    return null;
  }
}

/** Is it a JPEG? (The viewer only shows JPEG; checked before saving and after opening.) */
export function looksLikeJpeg(b: Uint8Array): boolean {
  return b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
}
