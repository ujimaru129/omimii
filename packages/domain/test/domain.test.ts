import { describe, expect, it } from "vitest";
import {
  billingEnvironmentFor,
  brandFromEnv,
  CheckoutRequest,
  evaluateOfflineLicense,
  featureFlagsFromEnv,
  parseRange,
  publicKeyFromSecret,
  signMediaTicket,
  signOfflineLicense,
  tickSleepTimer,
  verifyMediaTicket,
} from "../src/index";

const SECRET = new Uint8Array(32).fill(7);
const U = "11111111-1111-4111-8111-111111111111";
const T = "22222222-2222-4222-8222-222222222222";
const A = "33333333-3333-4333-8333-333333333333";
const base = { sub: U, trk: T, ast: A, ver: 1, key: `delivery/${T}/v1/a.m4a`, pur: "stream" as const };

describe("config", () => {
  it("only prod honours production purchases (T25)", () => {
    expect(billingEnvironmentFor("prod")).toBe("production");
    expect(billingEnvironmentFor("staging")).toBe("sandbox");
    expect(billingEnvironmentFor("dev")).toBe("sandbox");
  });
  it("brand is configurable and feature flags default off", () => {
    expect(brandFromEnv({ BRAND_NAME: "yoin." }).name).toBe("yoin.");
    expect(brandFromEnv({})).toMatchObject({ name: "memimi", nameKana: "メミミ" });
    expect(Object.values(featureFlagsFromEnv({})).every((v) => v === false)).toBe(true);
    expect(Object.keys(featureFlagsFromEnv({}))).toHaveLength(16);
    expect(featureFlagsFromEnv({ FEATURE_DOWNLOAD_CARDS: "true" }).downloadCards).toBe(true);
    expect(featureFlagsFromEnv({ FEATURE_GIFTS: "true" }).gifts).toBe(true);
    expect(featureFlagsFromEnv({ FEATURE_EMAIL_NOTICES: "true" }).emailNotices).toBe(true);
    expect(featureFlagsFromEnv({ FEATURE_REVIEW_LOGIN: "true" }).reviewLogin).toBe(true);
    expect(featureFlagsFromEnv({ FEATURE_SHOP_GOODS: "true" })).toMatchObject({ shopGoods: true, shopLottery: false, shopLotteryInApp: false });
    expect(featureFlagsFromEnv({ FEATURE_SHOP_LOTTERY: "yes", FEATURE_SHOP_LOTTERY_IN_APP: "true" })).toMatchObject({ shopLottery: false, shopLotteryInApp: true });
    expect(featureFlagsFromEnv({}).bonusContent).toBe(false);
    expect(featureFlagsFromEnv({ FEATURE_BONUS_CONTENT: "true" }).bonusContent).toBe(true);
    expect(featureFlagsFromEnv({}).fileDownload).toBe(false);
    expect(featureFlagsFromEnv({ FEATURE_FILE_DOWNLOAD: "1" }).fileDownload).toBe(false);
    expect(featureFlagsFromEnv({ FEATURE_FILE_DOWNLOAD: "true" }).fileDownload).toBe(true);
    expect(featureFlagsFromEnv({ FEATURE_SUBSCRIPTION: "1" }).subscription).toBe(false);
  });
});

describe("media ticket", () => {
  it("round-trips and expires", async () => {
    const { ticket } = await signMediaTicket(base, SECRET, { ttlSeconds: 300, nowSeconds: 1000 });
    const ok = await verifyMediaTicket(ticket, SECRET, { nowSeconds: 1200 });
    expect(ok.ok && ok.payload.trk).toBe(T);
    expect(await verifyMediaTicket(ticket, SECRET, { nowSeconds: 1300 })).toEqual({ ok: false, error: "expired" });
  });
  it("rejects tampering and wrong keys", async () => {
    const { ticket } = await signMediaTicket(base, SECRET, { ttlSeconds: 300, nowSeconds: 1000 });
    const [p, body, sig] = ticket.split(".");
    const forgedBody = Buffer.from(
      JSON.stringify({ ...JSON.parse(Buffer.from(body!, "base64url").toString()), sub: "44444444-4444-4444-8444-444444444444" }),
    ).toString("base64url");
    expect((await verifyMediaTicket(`${p}.${forgedBody}.${sig}`, SECRET, { nowSeconds: 1001 })).ok).toBe(false);
    expect((await verifyMediaTicket(ticket, new Uint8Array(32).fill(8), { nowSeconds: 1001 })).ok).toBe(false);
    expect((await verifyMediaTicket("garbage", SECRET)).ok).toBe(false);
  });
  it("refuses non-delivery keys and long TTLs", async () => {
    await expect(signMediaTicket({ ...base, key: "masters/x.wav" }, SECRET, { ttlSeconds: 300 })).rejects.toThrow();
    await expect(signMediaTicket(base, SECRET, { ttlSeconds: 3600 })).rejects.toThrow();
    await expect(signMediaTicket(base, new Uint8Array(8), { ttlSeconds: 300 })).rejects.toThrow();
  });
});

describe("range", () => {
  it.each([
    [null, 100, { kind: "full" }],
    ["bytes=0-9", 100, { kind: "partial", start: 0, end: 9 }],
    ["bytes=90-", 100, { kind: "partial", start: 90, end: 99 }],
    ["bytes=-10", 100, { kind: "partial", start: 90, end: 99 }],
    ["bytes=50-1000", 100, { kind: "partial", start: 50, end: 99 }],
    ["bytes=100-", 100, { kind: "unsatisfiable" }],
    ["bytes=-0", 100, { kind: "unsatisfiable" }],
    ["bytes=5-2", 100, { kind: "full" }],
    ["bytes=0-1,5-6", 100, { kind: "full" }],
    ["items=0-1", 100, { kind: "full" }],
  ])("%s of %d", (h, size, expected) => {
    expect(parseRange(h, size)).toEqual(expected);
  });
});

describe("sleep timer", () => {
  it("fades over the last 5 s and stops (T18)", () => {
    const s = { choice: { kind: "minutes" as const, minutes: 15 as const }, armedAtMs: 0 };
    const track = { positionMs: 0, durationMs: 600_000 };
    expect(tickSleepTimer(s, 0, track)).toMatchObject({ volume: 1, stop: false });
    expect(tickSleepTimer(s, 15 * 60_000 - 2500, track).volume).toBeCloseTo(0.5);
    expect(tickSleepTimer(s, 15 * 60_000, track)).toMatchObject({ volume: 0, stop: true });
  });
  it("end-of-track mode follows the track position", () => {
    const s = { choice: { kind: "endOfTrack" as const }, armedAtMs: 0 };
    expect(tickSleepTimer(s, 0, { positionMs: 598_000, durationMs: 600_000 }).volume).toBeCloseTo(0.4);
    expect(tickSleepTimer(s, 0, { positionMs: 0, durationMs: 0 }).remainingMs).toBeNull();
  });
});

describe("offline license", () => {
  const sk = new Uint8Array(32).fill(3);
  const pk = publicKeyFromSecret(sk);
  const payload = {
    v: 1 as const, lid: A, sub: U, trk: T, ast: A, ver: 1, dev: "device-0001", env: "production" as const,
    iat: 1_000_000, exp: 1_000_000 + 7 * 86400,
  };
  const lic = signOfflineLicense(payload, sk);
  const ctx = { userId: U, deviceId: "device-0001", nowMs: 1_000_100_000, highWaterMs: 1_000_100_000 };

  it("is valid within its window", () => {
    expect(evaluateOfflineLicense(lic, pk, ctx).ok).toBe(true);
  });
  it("is bound to user and device (T21)", () => {
    expect(evaluateOfflineLicense(lic, pk, { ...ctx, userId: T })).toEqual({ ok: false, reason: "wrong_user" });
    expect(evaluateOfflineLicense(lic, pk, { ...ctx, deviceId: "device-0002" })).toEqual({ ok: false, reason: "wrong_device" });
  });
  it("is bound to its track when the player names one (audit W5)", () => {
    expect(evaluateOfflineLicense(lic, pk, { ...ctx, trackId: T }).ok).toBe(true);
    expect(evaluateOfflineLicense(lic, pk, { ...ctx, trackId: A })).toEqual({ ok: false, reason: "wrong_track" });
  });
  it("expires and resists clock rollback", () => {
    const after = (payload.exp + 1) * 1000;
    expect(evaluateOfflineLicense(lic, pk, { ...ctx, nowMs: after, highWaterMs: after })).toMatchObject({ reason: "expired" });
    // user sets the device clock back to inside the window after having seen a later time
    expect(evaluateOfflineLicense(lic, pk, { ...ctx, nowMs: 1_000_100_000, highWaterMs: after })).toMatchObject({ reason: "clock_rollback" });
  });
  it("rejects signatures from another key", () => {
    const other = signOfflineLicense(payload, new Uint8Array(32).fill(4));
    expect(evaluateOfflineLicense(other, pk, ctx)).toMatchObject({ reason: "bad_signature" });
  });
});

describe("api contracts", () => {
  it("checkout never accepts a client price", () => {
    expect(CheckoutRequest.safeParse({ productId: U, idempotencyKey: "abcdefgh", amount: 1 }).success).toBe(false);
    expect(CheckoutRequest.safeParse({ productId: U, idempotencyKey: "abcdefgh" }).success).toBe(true);
  });
});

describe("display format", () => {
  it("formats durations, clocks and yen", async () => {
    const { formatDuration, formatClock, formatYen } = await import("../src/format");
    expect(formatDuration(600_000)).toBe("10分");
    expect(formatDuration(90 * 60_000)).toBe("1時間30分");
    expect(formatDuration(180 * 60_000)).toBe("3時間");
    expect(formatClock(65)).toBe("1:05");
    expect(formatClock(3 * 3600 + 5)).toBe("3:00:05");
    expect(formatYen(1650)).toBe("¥1,650");
  });
});

describe("photobook-only products (ADR-0020)", () => {
  it("photobook kinds, labels and the length text without audio", async () => {
    const { isPhotobookKind, PHOTOBOOK_KINDS, ProductKind } = await import("../src/api");
    const { itemLengthLabel, KIND_LABEL } = await import("../src/format");
    expect(ProductKind.safeParse("photobook").success).toBe(true);
    expect(PHOTOBOOK_KINDS).toEqual(["premium", "photobook"]);
    expect(["short", "story", "sleep", "premium", "photobook"].filter(isPhotobookKind)).toEqual(["premium", "photobook"]);
    expect(KIND_LABEL.photobook).toBe("写真集");
    expect(itemLengthLabel({ kind: "photobook", durationMs: 0, photoCount: 24, pageCount: 26 })).toBe("26ページ");
    expect(itemLengthLabel({ kind: "photobook", durationMs: 0, photoCount: 24 })).toBe("24ページ");
    expect(itemLengthLabel({ kind: "premium", durationMs: 600_000, photoCount: 24 })).toBe("10分");
    expect(itemLengthLabel({ kind: "short", durationMs: 600_000 })).toBe("10分");
  });

  it("every kind has both a Japanese and an English label (ADR-0030)", async () => {
    const { KIND_LABEL, KIND_LABEL_EN } = await import("../src/format");
    expect(Object.keys(KIND_LABEL_EN).sort()).toEqual(Object.keys(KIND_LABEL).sort());
    for (const v of Object.values(KIND_LABEL_EN)) expect(v).toMatch(/^[A-Z +]+$/);
  });
});

describe("jacketTone (typographic placeholder jackets)", () => {
  it("is stable per seed and only uses the four paper tones", async () => {
    const { jacketTone, JACKET_TONES } = await import("../src/design");
    expect(jacketTone("帰宅（テスト01）")).toEqual(jacketTone("帰宅（テスト01）"));
    const seen = new Set(["a", "b", "c", "d", "e", "f", "g", "h"].map((k) => jacketTone(k).bg));
    for (const bg of seen) expect(JACKET_TONES.map((t) => t.bg)).toContain(bg);
  });
  it("keeps the title and the small text readable on every tone (WCAG AA 4.5:1)", async () => {
    const { JACKET_TONES } = await import("../src/design");
    const lum = (hex: string) => {
      const c = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
    };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x! + 0.05) / (y! + 0.05); };
    for (const t of JACKET_TONES) {
      expect(ratio(t.fg, t.bg)).toBeGreaterThanOrEqual(4.5);
      expect(ratio(t.sub, t.bg)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("shop (ADR-0031)", () => {
  it("odds are what is left over what is left in the box", async () => {
    const { lotteryOdds, formatOdds } = await import("../src/shop");
    const odds = lotteryOdds([{ id: "a", quantityLeft: 1, lastOne: false }, { id: "b", quantityLeft: 3, lastOne: false }, { id: "c", quantityLeft: 0, lastOne: false }, { id: "z", quantityLeft: 1, lastOne: true }]);
    expect(odds.get("a")).toBe(0.25);
    expect(odds.get("c")).toBe(0);
    expect(formatOdds(0.25)).toBe("25%");
    expect(formatOdds(1 / 3)).toBe("33.3%");
    expect(formatOdds(0.9996)).toBe("99.9%超"); // never rounds up to a certain-looking 100% (audit W6)
    expect(formatOdds(1)).toBe("100%");
    expect(formatOdds(0.0004)).toBe("0.1%未満");
    expect(formatOdds(0)).toBe("0%");
    expect(lotteryOdds([{ id: "a", quantityLeft: 0, lastOne: false }]).get("a")).toBe(0);
    // The last-one prize (B38) is not in the box: no odds, not counted in what is left.
    expect(odds.get("z")).toBe(0);
  });

  it("the last-one prize is a single prize and stays out of the box", async () => {
    const { AdminLotteryPrizeSave, lotteryBoxLeft } = await import("../src/shop");
    const base = { position: 9, rankLabel: "ラストワン", title: "特大タペストリー", description: "", bonusId: null };
    expect(AdminLotteryPrizeSave.safeParse({ ...base, quantity: 1, lastOne: true }).success).toBe(true);
    expect(AdminLotteryPrizeSave.safeParse({ ...base, quantity: 2, lastOne: true }).success).toBe(false);
    expect(AdminLotteryPrizeSave.parse({ ...base, quantity: 3 }).lastOne).toBe(false);
    expect(lotteryBoxLeft([{ quantityLeft: 4, lastOne: false }, { quantityLeft: 1, lastOne: true }])).toBe(4);
  });

  it("checkout requests carry no price, prize or address", async () => {
    const { ShopCheckoutRequest, AdminShopItemSave } = await import("../src/shop");
    expect(ShopCheckoutRequest.safeParse({ itemId: "7f1b8a52-0a51-4f6c-9a43-1d2f43a5c001", quantity: 1, idempotencyKey: "idem-12345", priceJpy: 1 }).success).toBe(false);
    expect(ShopCheckoutRequest.safeParse({ itemId: "7f1b8a52-0a51-4f6c-9a43-1d2f43a5c001", quantity: 51, idempotencyKey: "idem-12345" }).success).toBe(false);
    const base = { slug: "kuji-1", kind: "lottery", lotteryMode: "digital", title: "t", description: "", notes: "", castId: null, productId: null,
      priceJpy: 700, shippingJpy: 0, maxPerOrder: 10, shipsNote: "", saleStartsAt: null, saleEndsAt: null };
    expect(AdminShopItemSave.safeParse(base).success).toBe(false); // a digital lottery needs a product
    expect(AdminShopItemSave.safeParse({ ...base, kind: "goods" }).success).toBe(false); // mode only with lotteries
  });
});
