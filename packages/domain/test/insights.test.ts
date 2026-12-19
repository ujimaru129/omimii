import { describe, expect, it } from "vitest";
import { AnalyticsBatch, csvCell, csvText, jstToday, presetRange, rateText, salesCsv, SalesQuery } from "../src/index";

const P = "6f1c2b3a-1111-4222-8333-944455556666";

describe("sales helpers", () => {
  it("JST business day", () => {
    expect(jstToday(new Date("2026-12-31T14:59:00Z"))).toBe("2026-12-31");
    expect(jstToday(new Date("2026-12-31T15:00:00Z"))).toBe("2027-01-01");
  });

  it("preset ranges", () => {
    expect(presetRange("7d", "2026-03-03")).toEqual({ from: "2026-02-25", to: "2026-03-03" });
    expect(presetRange("30d", "2026-03-30")).toEqual({ from: "2026-03-01", to: "2026-03-30" });
    expect(presetRange("thisMonth", "2026-03-15")).toEqual({ from: "2026-03-01", to: "2026-03-15" });
    expect(presetRange("lastMonth", "2026-03-15")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(presetRange("lastMonth", "2026-01-05")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(presetRange("lastMonth", "2024-03-31")).toEqual({ from: "2024-02-01", to: "2024-02-29" });
  });

  it("query validation", () => {
    expect(SalesQuery.safeParse({ from: "2026-01-01", to: "2026-12-31" }).success).toBe(true);
    expect(SalesQuery.safeParse({ from: "2024-01-01", to: "2024-12-31" }).success).toBe(true); // 366 days (leap year)
    expect(SalesQuery.safeParse({ from: "2026-01-01", to: "2027-01-02" }).success).toBe(false); // 367 days
    expect(SalesQuery.safeParse({ from: "2026-02-02", to: "2026-02-01" }).success).toBe(false);
    expect(SalesQuery.safeParse({ from: "2026-2-1", to: "2026-02-01" }).success).toBe(false);
  });

  it("rates", () => {
    expect(rateText(1, 3)).toBe("33.3%");
    expect(rateText(0, 0)).toBe("—");
    expect(rateText(5, 5)).toBe("100.0%");
  });
});

describe("analytics batch", () => {
  it("accepts only known events with the matching id kind, nothing else", () => {
    expect(AnalyticsBatch.safeParse({ platform: "web", events: [{ name: "view_product", productId: P }, { name: "play_start", trackId: P }] }).success).toBe(true);
    for (const bad of [
      { platform: "web", events: [{ name: "play_start", productId: P }] },
      { platform: "web", events: [{ name: "view_product", productId: P, at: 1 }] },
      { platform: "web", events: [{ name: "view_product", productId: P }], deviceId: "x" },
      { platform: "web", events: [{ name: "view_product", productId: "not-a-uuid" }] },
    ]) {
      expect(AnalyticsBatch.safeParse(bad).success).toBe(false);
    }
  });
});

describe("csv", () => {
  it("guards formulas, quotes separators, BOM + CRLF", () => {
    expect(csvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(csvCell("-1")).toBe("'-1");
    expect(csvCell(-1)).toBe("-1");
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell(null)).toBe("");
    expect(csvText([["a", 1]])).toBe("﻿a,1\r\n");
  });

  it("sales CSV: refunds negative, unknown amount blank", () => {
    const text = salesCsv([
      { day: "2026-03-02", kind: "sale", orderId: "o1", productTitle: "=evil", castName: "c", provider: "apple", amount: 1200, currency: "JPY", state: "refunded" },
      { day: "2026-03-04", kind: "refund", orderId: "o1", productTitle: "=evil", castName: "c", provider: "apple", amount: 1200, currency: "JPY", state: "refunded" },
      { day: "2026-03-04", kind: "sale", orderId: "o2", productTitle: "t", castName: "c", provider: "stripe", amount: null, currency: "JPY", state: "paid" },
      { day: "2026-03-05", kind: "sale", orderId: "s1", productTitle: "t", castName: "c", provider: "card", amount: 3300, currency: "JPY", state: "card_sale", quantity: 3 },
    ]);
    const lines = text.slice(1).trim().split("\r\n");
    expect(lines[1]).toBe("2026-03-02,売上,o1,'=evil,c,App Store,1200,JPY,refunded,1");
    expect(lines[2]).toBe("2026-03-04,返金,o1,'=evil,c,App Store,-1200,JPY,refunded,1");
    expect(lines[3]).toBe("2026-03-04,売上,o2,t,c,Web（Stripe）,,JPY,paid,1");
    // A download card sale record: its cards at the list price.
    expect(lines[4]).toBe("2026-03-05,売上,s1,t,c,ダウンロードカード,3300,JPY,カードの販売（記録）,3");
  });
});
