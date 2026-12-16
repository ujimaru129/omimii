import { describe, expect, it } from "vitest";
import {
  evaluateOfflineLicense, evaluatePhotobookLicense, looksLikeJpeg, openPhoto, publicKeyFromSecret, sealPhoto, SEAL_OVERHEAD,
  signOfflineLicense, signPhotobookLicense,
} from "../src";

// ADR-0026: offline photobooks (signed license + at-rest encryption). Synthetic bytes only.
const SK = new Uint8Array(32).fill(7);
const PK = publicKeyFromSecret(SK);
const U = "11111111-1111-4111-8111-111111111111";
const PB = "22222222-2222-4222-8222-222222222222";
const NOW = 1_800_000_000;
const lic = (over: Partial<Parameters<typeof signPhotobookLicense>[0]> = {}) => signPhotobookLicense({
  v: 1, lid: "33333333-3333-4333-8333-333333333333", sub: U, pbk: PB, dev: "device-0001", env: "sandbox", iat: NOW, exp: NOW + 7 * 86400, ...over,
}, SK);
const ctx = (over: Partial<{ nowMs: number; highWaterMs: number; productId: string; deviceId: string }> = {}) =>
  ({ userId: U, deviceId: "device-0001", nowMs: NOW * 1000, highWaterMs: 0, productId: PB, ...over });

describe("photobook offline license", () => {
  it("valid for its user, device and photobook until it expires; rolling the clock back does not help", () => {
    const d = evaluatePhotobookLicense(lic(), PK, ctx());
    expect(d).toMatchObject({ ok: true, remainingMs: 7 * 86_400_000 });
    expect(evaluatePhotobookLicense(lic(), PK, ctx({ nowMs: (NOW + 7 * 86400) * 1000 }))).toEqual({ ok: false, reason: "expired" });
    expect(evaluatePhotobookLicense(lic(), PK, ctx({ productId: "44444444-4444-4444-8444-444444444444" }))).toEqual({ ok: false, reason: "wrong_photobook" });
    expect(evaluatePhotobookLicense(lic(), PK, ctx({ deviceId: "device-0002" }))).toEqual({ ok: false, reason: "wrong_device" });
    // the clock set back after the license expired
    expect(evaluatePhotobookLicense(lic(), PK, ctx({ nowMs: NOW * 1000, highWaterMs: (NOW + 8 * 86400) * 1000 }))).toEqual({ ok: false, reason: "clock_rollback" });
  });

  it("a tampered or foreign license never opens; audio and photobook licenses are not interchangeable", () => {
    const good = lic();
    const [p, body, sig] = good.split(".");
    const forged = JSON.parse(Buffer.from(body!, "base64url").toString());
    forged.exp += 365 * 86400;
    expect(evaluatePhotobookLicense(`${p}.${Buffer.from(JSON.stringify(forged)).toString("base64url")}.${sig}`, PK, ctx()))
      .toEqual({ ok: false, reason: "bad_signature" });
    expect(evaluatePhotobookLicense(good, publicKeyFromSecret(new Uint8Array(32).fill(8)), ctx())).toEqual({ ok: false, reason: "bad_signature" });
    expect(evaluateOfflineLicense(good, PK, ctx())).toEqual({ ok: false, reason: "malformed" });
    const audio = signOfflineLicense({
      v: 1, lid: "33333333-3333-4333-8333-333333333333", sub: U, trk: PB, ast: PB, ver: 1, dev: "device-0001", env: "sandbox", iat: NOW, exp: NOW + 86400,
    }, SK);
    expect(evaluatePhotobookLicense(audio, PK, ctx())).toEqual({ ok: false, reason: "malformed" });
    // the same body under the audio prefix fails the signature (the prefix is signed)
    expect(evaluatePhotobookLicense(`P1.${audio.split(".")[1]}.${audio.split(".")[2]}`, PK, ctx()).ok).toBe(false);
    expect(() => lic({ exp: NOW })).toThrow();
  });
});

describe("photobook at-rest encryption", () => {
  const key = new Uint8Array(32).map((_, i) => i);
  const nonce = new Uint8Array(24).fill(3);
  const slot = { userId: U, productId: PB, photoId: "55555555-5555-4555-8555-555555555555", size: "view" as const };
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...Array.from({ length: 5000 }, (_, i) => i % 251), 0xff, 0xd9]);

  it("round-trips; the stored bytes do not contain the photo", () => {
    const sealed = sealPhoto(key, nonce, jpeg, slot);
    expect(sealed.length).toBe(jpeg.length + SEAL_OVERHEAD);
    expect(Buffer.from(sealed.subarray(0, 3)).toString()).toBe("PB1");
    expect(looksLikeJpeg(sealed)).toBe(false);
    expect(Buffer.from(sealed).includes(Buffer.from(jpeg.subarray(0, 64)))).toBe(false);
    const opened = openPhoto(key, sealed, slot);
    expect(opened && looksLikeJpeg(opened)).toBe(true);
    expect(Buffer.from(opened!).equals(Buffer.from(jpeg))).toBe(true);
  });

  it("does not open with another key, in another slot, or after any change", () => {
    const sealed = sealPhoto(key, nonce, jpeg, slot);
    expect(openPhoto(new Uint8Array(32).fill(1), sealed, slot)).toBeNull();
    expect(openPhoto(key, sealed, { ...slot, size: "thumb" })).toBeNull();
    expect(openPhoto(key, sealed, { ...slot, userId: "66666666-6666-4666-8666-666666666666" })).toBeNull();
    expect(openPhoto(key, sealed, { ...slot, photoId: PB })).toBeNull();
    const flipped = sealed.slice();
    flipped[100] = flipped[100]! ^ 1;
    expect(openPhoto(key, flipped, slot)).toBeNull();
    expect(openPhoto(key, sealed.subarray(0, 20), slot)).toBeNull();
    expect(openPhoto(key, jpeg, slot)).toBeNull(); // a plain file is not accepted either
    expect(() => sealPhoto(new Uint8Array(16), nonce, jpeg, slot)).toThrow();
    expect(() => sealPhoto(key, new Uint8Array(12), jpeg, slot)).toThrow();
  });

  it("fresh nonces give different files for the same photo", () => {
    const a = sealPhoto(key, nonce, jpeg, slot);
    const b = sealPhoto(key, new Uint8Array(24).fill(4), jpeg, slot);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
    expect(looksLikeJpeg(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0]))).toBe(false);
  });
});
