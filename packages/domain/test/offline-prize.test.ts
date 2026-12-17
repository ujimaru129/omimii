import { describe, expect, it } from "vitest";
import { evaluateBonusLicense, evaluatePrizeLicense, publicKeyFromSecret, signBonusLicense, signPrizeLicense } from "../src";

// ADR-0031 §6 / B43: offline voice / video lottery prizes. Synthetic values only.
const SK = new Uint8Array(32).fill(9);
const PK = publicKeyFromSecret(SK);
const U = "11111111-1111-4111-8111-111111111111";
const LOT = "22222222-2222-4222-8222-222222222222";
const NOW = 1_800_000_000;
const base = { v: 1 as const, lid: "33333333-3333-4333-8333-333333333333", sub: U, dev: "device-0001", env: "sandbox" as const, iat: NOW, exp: NOW + 7 * 86400 };
const lic = (over: Partial<Parameters<typeof signPrizeLicense>[0]> = {}) => signPrizeLicense({ ...base, lot: LOT, ...over }, SK);
const ctx = (over: Partial<{ nowMs: number; highWaterMs: number; itemId: string; deviceId: string; userId: string }> = {}) =>
  ({ userId: U, deviceId: "device-0001", nowMs: NOW * 1000, highWaterMs: 0, itemId: LOT, ...over });

describe("lottery prize offline license (K1)", () => {
  it("valid for its user, device and lottery until it expires", () => {
    expect(evaluatePrizeLicense(lic(), PK, ctx())).toMatchObject({ ok: true, remainingMs: 7 * 86_400_000 });
    expect(evaluatePrizeLicense(lic(), PK, ctx({ nowMs: (NOW + 7 * 86400) * 1000 }))).toEqual({ ok: false, reason: "expired" });
    expect(evaluatePrizeLicense(lic(), PK, ctx({ itemId: "44444444-4444-4444-8444-444444444444" }))).toEqual({ ok: false, reason: "wrong_lottery" });
    expect(evaluatePrizeLicense(lic(), PK, ctx({ deviceId: "device-0002" }))).toEqual({ ok: false, reason: "wrong_device" });
    expect(evaluatePrizeLicense(lic(), PK, ctx({ userId: "55555555-5555-4555-8555-555555555555" }))).toEqual({ ok: false, reason: "wrong_user" });
    expect(evaluatePrizeLicense(lic(), PK, ctx({ highWaterMs: (NOW + 8 * 86400) * 1000 }))).toEqual({ ok: false, reason: "clock_rollback" });
    expect(() => lic({ exp: NOW })).toThrow();
  });

  it("a forged license never opens; bonus and prize licenses are not interchangeable", () => {
    const good = lic();
    const [p, body, sig] = good.split(".");
    const forged = JSON.parse(Buffer.from(body!, "base64url").toString());
    forged.exp += 365 * 86400;
    expect(evaluatePrizeLicense(`${p}.${Buffer.from(JSON.stringify(forged)).toString("base64url")}.${sig}`, PK, ctx()))
      .toEqual({ ok: false, reason: "bad_signature" });
    expect(evaluatePrizeLicense(good, publicKeyFromSecret(new Uint8Array(32).fill(8)), ctx())).toEqual({ ok: false, reason: "bad_signature" });
    expect(evaluateBonusLicense(good, PK, { ...ctx(), productId: LOT })).toEqual({ ok: false, reason: "malformed" });
    const bonus = signBonusLicense({ ...base, bnp: LOT }, SK);
    expect(evaluatePrizeLicense(bonus, PK, ctx())).toEqual({ ok: false, reason: "malformed" });
    // the bonus body under the prize prefix fails the signature (the prefix is signed)
    const [, bb, bs] = bonus.split(".");
    expect(evaluatePrizeLicense(`K1.${bb}.${bs}`, PK, ctx()).ok).toBe(false);
  });
});
