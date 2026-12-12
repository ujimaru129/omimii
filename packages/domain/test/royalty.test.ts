import { describe, expect, it } from "vitest";
import {
  buildRoyaltyRows,
  castFormula,
  filterRoyaltyRows,
  groupByPayee,
  lineFormula,
  roundRoyalty,
  royaltyCsv,
  type RoyaltyEvent,
  type SettlementSettings,
  withholdingTax,
  yenE4,
} from "../src/index";

const S: SettlementSettings = {
  taxRateBps: 1000, feeBps: { apple: 1500, google: 1500, stripe: 360 }, withholdingBps: 1021, withholdingHighBps: 2042, withholdingThreshold: 1_000_000,
};

function ev(p: Partial<RoyaltyEvent>): RoyaltyEvent {
  return {
    orderId: crypto.randomUUID(), kind: "sale", naturalMonth: "2026-11", castId: "c1", productId: "p1", provider: "apple",
    contractId: "k1", agencyId: null, gross: 1100, tax: 100, fee: 165, net: 835, base: 835, rateBps: 3000, royaltyBase: "net",
    royaltyMonths: 24, periodStart: "2026-10-01T00:00:00.000Z", periodEnd: "2028-10-01T00:00:00.000Z", inPeriod: true,
    royaltyE4: 835 * 3000, withholding: false, review: null, ...p,
  };
}
const names = {
  casts: new Map([
    ["c1", { name: "みなみ", slug: "minami", contactName: "南 本人", contactEmail: "m@example.test" }],
    ["c2", { name: "ユイ", slug: "yui", contactName: null, contactEmail: null }],
    ["c3", { name: "あおい", slug: "aoi", contactName: null, contactEmail: null }],
  ]),
  agencies: new Map([["a1", { name: "スタジオ北", contactName: "経理 北川", contactEmail: "pay@north.test" }]]),
  products: new Map([["p1", "眠れる夜の10分"], ["p2", "朝のひとこと"], ["p3", "雨音"]]),
};

describe("royalty arithmetic", () => {
  it("rounds once: down for payments, toward zero for deductions", () => {
    expect(roundRoyalty(2_505_000 + 2_883_000)).toBe(538); // ¥250.5 + ¥288.3 = ¥538.8
    expect(roundRoyalty(-1_670_000)).toBe(-167);
    expect(roundRoyalty(-1_675_000)).toBe(-167);
    expect(yenE4(2_505_000)).toBe("¥250.5");
    expect(yenE4(-1_670_000)).toBe("−¥167");
  });

  it("withholds 10.21% up to ¥1,000,000 and 20.42% above, per payment", () => {
    expect(withholdingTax(0, S)).toBe(0);
    expect(withholdingTax(-500, S)).toBe(0);
    expect(withholdingTax(100_000, S)).toBe(10_210);
    expect(withholdingTax(334_167, S)).toBe(34_118);
    expect(withholdingTax(1_000_000, S)).toBe(102_100);
    expect(withholdingTax(1_500_000, S)).toBe(102_100 + 102_100);
  });
});

describe("statement rows", () => {
  const events = [
    ev({}), ev({ provider: "stripe", fee: 39, net: 961, base: 961, royaltyE4: 961 * 3000 }),
    ev({ castId: "c2", agencyId: "a1", productId: "p2", rateBps: 2000, royaltyE4: 835 * 2000 }),
    ev({ castId: "c3", agencyId: "a1", productId: "p3", inPeriod: false, royaltyE4: 0 }),
    ev({ kind: "refund", naturalMonth: "2026-10", gross: -1100, tax: -100, fee: -165, net: -835, base: -835, royaltyE4: -835 * 3000, withholding: true }),
  ];
  const rows = buildRoyaltyRows("2026-11", events, names, S);

  it("groups lines per product and provider, sums, rounds and withholds per talent", () => {
    const c1 = rows.find((r) => r.castId === "c1");
    expect(c1?.lines.map((l) => `${l.provider}:${l.kind}`)).toEqual(["apple:sale", "apple:refund", "stripe:sale"]);
    expect(c1?.lines[1]).toMatchObject({ sales: 0, refunds: 1, carried: 1, gross: -1100, royaltyE4: -835 * 3000 });
    expect(c1).toMatchObject({ payee: { kind: "cast", name: "みなみ" }, royalty: 288, withholding: true, withholdingAmount: 29, payment: 259 });
    expect(rows.map((r) => r.castName)).toEqual(["あおい", "ユイ", "みなみ"]); // agency first (by name), then direct payees
  });

  it("groups talents under their agency as the payee", () => {
    const groups = groupByPayee(rows);
    const north = groups.find((g) => g.payee.kind === "agency");
    expect(north?.payee).toMatchObject({ name: "スタジオ北", contactName: "経理 北川" });
    expect(north?.rows.map((r) => r.castName)).toEqual(["あおい", "ユイ"]);
    expect(north?.totals.royalty).toBe(167);
  });

  it("searches talent, agency, contact and product names; hiragana finds katakana", () => {
    expect(filterRoyaltyRows(rows, "ゆい").map((r) => r.castId)).toEqual(["c2"]);
    expect(filterRoyaltyRows(rows, "北川").map((r) => r.castId)).toEqual(["c3", "c2"]);
    expect(filterRoyaltyRows(rows, "スタジオ 雨音").map((r) => r.castId)).toEqual(["c3"]);
    expect(filterRoyaltyRows(rows, "ＭＩＮＡＭＩ").map((r) => r.castId)).toEqual(["c1"]);
    expect(filterRoyaltyRows(rows, "  ")).toHaveLength(3);
  });

  it("writes the formula a person can check", () => {
    expect(lineFormula({ gross: 1100, tax: 100, fee: 165, net: 835, base: 835, rateBps: 3000, royaltyBase: "net", inPeriod: true, periodEnd: null, royaltyE4: 2_505_000 }))
      .toBe("税込¥1,100 − 消費税¥100 − 手数料¥165 = 純売上¥835 × 30% = 分配額 ¥250.5");
    expect(lineFormula({ gross: 1100, tax: 100, fee: 165, net: 835, base: 1000, rateBps: 1250, royaltyBase: "gross", inPeriod: true, periodEnd: null, royaltyE4: 1_250_000 }))
      .toBe("税込¥1,100 − 消費税¥100 = 税抜¥1,000 × 12.5% = 分配額 ¥125");
    expect(lineFormula({ gross: 1100, tax: 100, fee: 165, net: 835, base: 835, rateBps: 3000, royaltyBase: "net", inPeriod: false, periodEnd: "2028-10-01T00:00:00.000Z", royaltyE4: 0 }))
      .toContain("ロイヤリティ期間外");
    expect(lineFormula({ kind: "refund", gross: -1100, tax: -100, fee: -165, net: -835, base: -835, rateBps: 2000, royaltyBase: "net", inPeriod: true, periodEnd: null, royaltyE4: -1_670_000 }))
      .toBe("返金：税込¥1,100 − 消費税¥100 − 手数料¥165 = 純売上¥835 × 20% = ¥167 を差し引き");
    expect(castFormula({ royaltyE4: 3_341_670_000, royalty: 334_167, withholding: true, withholdingAmount: 34_118, payment: 300_049 }, S))
      .toBe("分配額計 ¥334,167 → 1円未満切捨て ¥334,167 − 源泉 ¥34,118（10.21%）= 支払額 ¥300,049");
  });

  it("exports CSV that Excel reads as Japanese and that cannot run formulas", () => {
    const evil = buildRoyaltyRows("2026-11", [ev({ agencyId: "a1" })], { ...names, agencies: new Map([["a1", { name: "=HYPERLINK(\"x\")", contactName: "+81", contactEmail: null }]]) }, S);
    const csv = royaltyCsv({ month: "2026-11", state: "open", settings: S }, evil);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const lines = csv.split("\r\n");
    expect(lines[0]).toMatch(/^\uFEFF対象月,状態,行種別,/);
    expect(lines).toHaveLength(4); // header, one line, one talent total, trailing empty
    expect(lines[1]).toContain(`"'=HYPERLINK(""x"")"`);
    expect(lines[1]).toContain(",'+81,");
    expect(lines[1]).toMatch(/^2026-11,見込み,明細,事務所,/);
    expect(lines[2]).toMatch(/^2026-11,見込み,タレント計,/);
  });
});
