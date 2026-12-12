import { describe, expect, it } from "vitest";
import { AdminOrderQuery, AdminOrderReview, billingNoteText, orderCursor, parseOrderCursor } from "../src/index";

describe("order support helpers", () => {
  it("explains inbox notes in Japanese and keeps unknown ones as they are", () => {
    expect(billingNoteText("granted")).toBe("購入を確認して権利を付与");
    expect(billingNoteText("rejected: unknown_sku")).toBe("受け付けず：登録されていない商品 ID（要確認）");
    expect(billingNoteText("rejected: something new")).toBe("受け付けず：something new（要確認）");
    expect(billingNoteText("ignored_refunded")).toMatch(/無視/);
    expect(billingNoteText("boom")).toBe("boom");
    expect(billingNoteText(null)).toBe("");
  });

  it("cursor round-trips and rejects anything else", () => {
    const c = orderCursor("2026-12-12T01:02:03.456Z", "5f0c6c1e-8a51-4d5e-9b7a-0c2b7d1f9e10");
    expect(parseOrderCursor(c)).toEqual({ createdAt: "2026-12-12T01:02:03.456Z", id: "5f0c6c1e-8a51-4d5e-9b7a-0c2b7d1f9e10" });
    expect(parseOrderCursor("x'; drop table orders; --")).toBeNull();
    expect(parseOrderCursor(undefined)).toBeNull();
  });

  it("review needs a reason; query rejects unknown states", () => {
    expect(AdminOrderReview.safeParse({ decision: "keep", note: "  ok " }).success).toBe(false);
    expect(AdminOrderReview.safeParse({ decision: "refund", note: "long enough" }).success).toBe(false);
    expect(AdminOrderReview.safeParse({ decision: "revoke", note: "long enough" }).success).toBe(true);
    expect(AdminOrderQuery.safeParse({ state: "deleted" }).success).toBe(false);
    expect(AdminOrderQuery.safeParse({ q: "a@b.c", review: "1" }).success).toBe(true);
  });
});
