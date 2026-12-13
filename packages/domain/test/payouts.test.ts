import { describe, expect, it } from "vitest";
import {
  AdminPayoutImport,
  AdminRoyaltyAdjustment,
  parseAmount100,
  parseDelimited,
  parsePayoutReport,
  parseReportDate,
  PayoutParseError,
} from "../src/index";

// Synthetic files shaped after the providers' documented columns (real files: verification.md C26).

const STRIPE = [
  "balance_transaction_id,created_utc,available_on_utc,currency,gross,fee,net,reporting_category,source_id,description,customer_email,payment_intent_id",
  "txn_1,2026-11-03 01:02:03,2026-11-10 00:00:00,jpy,1650.00,59.00,1591.00,charge,ch_1,\"Order, 1\",buyer@example.test,pi_A",
  "txn_2,2026-11-20 10:00:00,2026-11-27 00:00:00,jpy,-1650.00,0.00,-1650.00,refund,re_1,,buyer@example.test,pi_A",
  "txn_3,2026-11-21 10:00:00,2026-11-28 00:00:00,usd,10.00,0.59,9.41,charge,ch_2,,x@example.test,pi_B",
  "txn_4,2026-11-30 10:00:00,2026-11-30 00:00:00,jpy,-1591.00,0.00,-1591.00,payout,po_1,,,",
  "txn_5,2026-11-05 10:00:00,2026-11-12 00:00:00,jpy,1100,-40,1060,charge,ch_3,,,pi_C",
].join("\r\n");

const GOOGLE = [
  "Description,Transaction Date,Transaction Time,Tax Type,Transaction Type,Refund Type,Product Title,Product id,Product Type,Sku Id,Hardware,Buyer Country,Buyer State,Buyer Postal Code,Buyer Currency,Amount (Buyer Currency),Currency Conversion Rate,Merchant Currency,Amount (Merchant Currency)",
  "GPA.1111-2222-3333-44444,\"Nov 3, 2026\",10:00:00 AM PST,,Charge,,作品A (app),app.example,inapp,short_1_1,phone,JP,,100-0001,JPY,1650,1,JPY,1650",
  "GPA.1111-2222-3333-44444,\"Nov 3, 2026\",10:00:00 AM PST,,Google fee,,作品A (app),app.example,inapp,short_1_1,phone,JP,,100-0001,JPY,-247.5,1,JPY,-247.5",
  "GPA.1111-2222-3333-44444,\"Nov 9, 2026\",10:00:00 AM PST,,Charge refund,Full,作品A (app),app.example,inapp,short_1_1,phone,JP,,100-0001,JPY,-1650,1,JPY,-1650",
  "GPA.1111-2222-3333-44444,\"Nov 9, 2026\",10:00:00 AM PST,,Google fee refund,Full,作品A (app),app.example,inapp,short_1_1,phone,JP,,100-0001,JPY,247.5,1,JPY,247.5",
  "GPA.5555-6666-7777-88888,\"Nov 30, 2026\",11:59:00 PM PST,,Charge,,作品B (app),app.example,inapp,short_2_1,phone,US,CA,94000,USD,9.99,150,JPY,1498",
  "GPA.5555-6666-7777-88888,\"Nov 30, 2026\",11:59:00 PM PST,Sales tax,Tax,,作品B (app),app.example,inapp,short_2_1,phone,US,CA,94000,USD,-0.5,150,JPY,-75",
  "GPA.5555-6666-7777-88888,\"Nov 30, 2026\",11:59:00 PM PST,,Google fee,,作品B (app),app.example,inapp,short_2_1,phone,US,CA,94000,USD,-1.5,150,JPY,-224.7",
  ",\"Nov 30, 2026\",,,Other,,,,,,,,,,,,,JPY,-10",
].join("\n");

const APPLE = [
  ["Start Date", "End Date", "UPC", "ISRC/ISBN", "Vendor Identifier", "Quantity", "Partner Share", "Extended Partner Share", "Partner Share Currency",
    "Sales or Return", "Apple Identifier", "Artist/Show/Developer/Author", "Title", "Label/Studio/Network/Developer/Publisher", "Grid",
    "Product Type Identifier", "ISAN/Other Identifier", "Country Of Sale", "Pre-order Flag", "Promo Code", "Customer Price", "Customer Currency"].join("\t"),
  ["11/02/2026", "11/29/2026", "", "", "omi_short_1_1", "3", "1403", "4209", "JPY", "S", "6400000001", "Dev", "作品A", "", "", "IA1", "", "JP", "", "", "1650", "JPY"].join("\t"),
  ["11/02/2026", "11/29/2026", "", "", "omi_short_1_1", "-1", "1403", "-1403", "JPY", "R", "6400000001", "Dev", "作品A", "", "", "IA1", "", "JP", "", "", "1650", "JPY"].join("\t"),
  ["11/02/2026", "11/29/2026", "", "", "omi_short_1_1", "2", "1403", "2806", "JPY", "S", "6400000001", "Dev", "作品A", "", "", "IA1", "", "JP", "", "", "1650", "JPY"].join("\t"),
  ["11/02/2026", "11/29/2026", "", "", "omi_short_2_1", "1", "6.99", "6.99", "USD", "S", "6400000002", "Dev", "作品B", "", "", "IA1", "", "US", "", "", "9.99", "USD"].join("\t"),
  "",
  ["Total_Rows", "4"].join("\t"),
  ["Total_Amount", "5612"].join("\t"),
  ["Total_Units", "5"].join("\t"),
].join("\n");

describe("delimited text and values", () => {
  it("reads quoted cells, doubled quotes, CRLF, BOM and tabs", () => {
    expect(parseDelimited('﻿a,b\r\n"x, ""y""",2\r\n\r\n')).toEqual([["a", "b"], ['x, "y"', "2"]]);
    expect(parseDelimited("a\tb\nc,d\te")).toEqual([["a", "b"], ["c,d", "e"]]);
    expect(parseDelimited('a,b\n"line\nbreak",1')).toEqual([["a", "b"], ["line\nbreak", "1"]]);
  });

  it("parses amounts exactly in hundredths and rejects anything else", () => {
    expect(parseAmount100("1,650.00", 1)).toBe(165000);
    expect(parseAmount100("-247.5", 1)).toBe(-24750);
    expect(parseAmount100("(59)", 1)).toBe(-5900);
    expect(parseAmount100("10.000", 1)).toBe(1000);
    for (const bad of ["", "abc", "1.005", "¥100", "1e3"]) expect(() => parseAmount100(bad, 7)).toThrow(PayoutParseError);
  });

  it("parses the three date styles and rejects impossible dates", () => {
    expect(parseReportDate("2026-11-03 01:02:03", 1)).toBe("2026-11-03");
    expect(parseReportDate("11/02/2026", 1)).toBe("2026-11-02");
    expect(parseReportDate("Nov 3, 2026", 1)).toBe("2026-11-03");
    expect(parseReportDate("Sept 30, 2026", 1)).toBe("2026-09-30");
    for (const bad of ["2026-02-30", "13/01/2026", "Foo 1, 2026", "yesterday"]) expect(() => parseReportDate(bad, 1)).toThrow(PayoutParseError);
  });
});

describe("Stripe itemized report", () => {
  const r = parsePayoutReport("stripe", STRIPE);

  it("keeps JPY charges and refunds keyed by payment intent; fee = gross − net in either sign convention", () => {
    expect(r.lines).toEqual([
      expect.objectContaining({ key: "txn_1", kind: "sale", ref: "pi_A", gross: 1650, fee: 59, payout: 1591, occurredAt: "2026-11-03T01:02:03.000Z" }),
      expect.objectContaining({ kind: "refund", ref: "pi_A", gross: -1650, fee: 0, payout: -1650 }),
      expect.objectContaining({ kind: "sale", ref: "pi_C", gross: 1100, fee: 40, payout: 1060 }),
    ]);
    expect(r.skipped).toEqual({ other_currency: 1, other_type: 1 });
    expect([r.periodStart, r.periodEnd]).toEqual(["2026-11-03", "2026-11-20"]);
  });

  it("never carries buyer e-mail or other columns", () => {
    expect(JSON.stringify(r)).not.toMatch(/example\.test|Order, 1|ch_1/);
  });

  it("names the missing columns instead of guessing", () => {
    const noPi = STRIPE.replace(",payment_intent_id", ",pi");
    expect(() => parsePayoutReport("stripe", noPi)).toThrow(/missing_columns: payment_intent_id/);
    expect(() => parsePayoutReport("stripe", STRIPE.replace("1650.00,59.00", "1650.00,abc"))).toThrow(/bad_amount: 2 行目/);
    expect(() => parsePayoutReport("stripe", "")).toThrow(/^empty/);
    expect(() => parsePayoutReport("stripe", STRIPE.split("\r\n").slice(0, 1).join("\n"))).toThrow(/^no_rows/);
  });
});

describe("Google Play earnings report", () => {
  const r = parsePayoutReport("google", GOOGLE);

  it("sums the rows of each order and kind, rounding once; store-withheld tax is kept apart from the fee", () => {
    expect(r.lines).toEqual([
      expect.objectContaining({ key: "GPA.1111-2222-3333-44444|sale|2026-11-03", kind: "sale", ref: "GPA.1111-2222-3333-44444", sku: "app.example", gross: 1650, fee: 248, tax: 0, payout: 1402 }),
      expect.objectContaining({ key: "GPA.1111-2222-3333-44444|refund|2026-11-09", kind: "refund", ref: "GPA.1111-2222-3333-44444", gross: -1650, fee: -248, payout: -1402 }),
      expect.objectContaining({ kind: "sale", ref: "GPA.5555-6666-7777-88888", gross: 1498, fee: 225, tax: 75, payout: 1198 }),
    ]);
    expect(r.skipped).toEqual({ other_type: 1 });
    expect([r.periodStart, r.periodEnd]).toEqual(["2026-11-03", "2026-11-30"]);
    expect(JSON.stringify(r)).not.toMatch(/100-0001|94000/); // postal codes are not kept
  });

  it("keeps one line per order, kind and day (a later partial refund is not folded into an earlier one)", () => {
    const head = GOOGLE.split("\n")[0];
    const row = (day: string, type: string, amount: string) =>
      `GPA.9,"${day}",10:00:00 AM PST,,${type},Partial,作品A (app),app.example,inapp,short_1_1,phone,JP,,100-0001,JPY,${amount},1,JPY,${amount}`;
    const two = parsePayoutReport("google", [head, row("Nov 20, 2026", "Charge refund", "-500"), row("Dec 3, 2026", "Charge refund", "-300")].join("\n"));
    expect(two.lines.map((l) => [l.key, l.gross])).toEqual([
      ["GPA.9|refund|2026-11-20", -500],
      ["GPA.9|refund|2026-12-03", -300],
    ]);
  });
});

describe("App Store financial report", () => {
  const r = parsePayoutReport("apple", APPLE);

  it("aggregates per product, kind and price; skips other currencies and the summary rows", () => {
    expect(r.lines).toEqual([
      expect.objectContaining({ key: null, kind: "sale", ref: null, sku: "omi_short_1_1", quantity: 5, unitPrice: 1650, unitPayout: 1403, gross: 8250, payout: 7015, fee: 1235 }),
      expect.objectContaining({ kind: "refund", sku: "omi_short_1_1", quantity: 1, gross: -1650, payout: -1403, fee: -247 }),
    ]);
    expect(r.skipped).toEqual({ other_currency: 1 });
    expect([r.periodStart, r.periodEnd]).toEqual(["2026-11-02", "2026-11-29"]);
  });

  it("refuses a file that mixes fiscal periods", () => {
    const mixed = `${APPLE}\n${["12/01/2026", "12/27/2026", "", "", "omi_short_1_1", "1", "1403", "1403", "JPY", "S", "", "", "", "", "", "", "", "JP", "", "", "1650", "JPY"].join("\t")}`;
    expect(() => parsePayoutReport("apple", mixed.replace(/\nTotal_[^\n]*/g, ""))).toThrow(/^mixed_period/);
  });
});

describe("request schemas", () => {
  it("validates uploads and adjustments", () => {
    expect(AdminPayoutImport.safeParse({ provider: "stripe", filename: "report.csv", content: "a" }).success).toBe(true);
    expect(AdminPayoutImport.safeParse({ provider: "paypal", filename: "x", content: "a" }).success).toBe(false);
    expect(AdminPayoutImport.safeParse({ provider: "stripe", filename: "a\nb", content: "a" }).success).toBe(false);
    const adj = { month: "2026-11", castId: crypto.randomUUID(), agencyId: null, amount: -500, reason: "前月の計算誤り" };
    expect(AdminRoyaltyAdjustment.safeParse(adj).success).toBe(true);
    expect(AdminRoyaltyAdjustment.safeParse({ ...adj, amount: 0 }).success).toBe(false);
    expect(AdminRoyaltyAdjustment.safeParse({ ...adj, amount: 1.5 }).success).toBe(false);
    expect(AdminRoyaltyAdjustment.safeParse({ ...adj, reason: "誤り" }).success).toBe(false);
  });
});
