import { describe, expect, it } from "vitest";
import { purchaseDayNumber, REFUND_POLICY_SUMMARY, refundDeadline, type RefundFacts, refundGuide } from "../src/refund";

const base: RefundFacts = {
  provider: "stripe", state: "paid", paidAt: "2026-12-10T03:00:00Z", // 12:00 JST on 12/10
  filesSaved: 0, playedMs: 0, audioMs: 600_000, hasPhotobook: false, pastRefunds: 0,
};

describe("refund policy (ADR-0024)", () => {
  it("counts days in JST with the purchase day as day 1", () => {
    const paid = new Date("2026-12-10T14:59:00Z"); // 23:59 JST on 12/10
    expect(purchaseDayNumber(paid, new Date("2026-12-10T14:59:30Z"))).toBe(1);
    expect(purchaseDayNumber(paid, new Date("2026-12-10T15:00:00Z"))).toBe(2); // 00:00 JST on 12/11
    expect(purchaseDayNumber(new Date("2026-12-10T15:00:00Z"), new Date("2026-12-17T14:59:59Z"))).toBe(7); // 00:00 JST 12/11 → 23:59 JST 12/17
  });

  it("the deadline is the end of day 7 (23:59:59.999 JST)", () => {
    expect(refundDeadline(new Date(base.paidAt as string)).toISOString()).toBe("2026-12-16T14:59:59.999Z");
    const last = refundGuide(base, new Date("2026-12-16T14:59:59Z"));
    expect(last).toMatchObject({ day: 7, accidental: "eligible" });
    expect(refundGuide(base, new Date("2026-12-16T15:00:00Z"))).toMatchObject({ day: 8, accidental: "not_eligible", reasons: ["past_window"] });
  });

  it("each condition ends the accidental-purchase exception on its own", () => {
    const now = new Date("2026-12-11T00:00:00Z");
    expect(refundGuide(base, now)).toMatchObject({ handledBy: "operator", accidental: "eligible", reasons: [], playedRatio: 0 });
    expect(refundGuide({ ...base, playedMs: 59_999 }, now).accidental).toBe("eligible"); // < 10%
    expect(refundGuide({ ...base, playedMs: 60_000 }, now).reasons).toEqual(["played"]); // 10%
    expect(refundGuide({ ...base, filesSaved: 1 }, now).reasons).toEqual(["files_saved"]);
    expect(refundGuide({ ...base, state: "partially_refunded" }, now).reasons).toEqual(["not_paid"]);
    expect(refundGuide({ ...base, state: "pending", paidAt: null }, now)).toMatchObject({ day: null, deadline: null, reasons: ["not_paid"] });
    const store = refundGuide({ ...base, provider: "apple" }, now);
    expect(store).toMatchObject({ handledBy: "store", accidental: "not_eligible", reasons: ["store"] });
    expect(refundGuide({ ...base, provider: "google", filesSaved: 2 }, now).reasons).toEqual(["store", "files_saved"]);
  });

  it("photobook-only orders have no play share; viewing is flagged as unknown", () => {
    const g = refundGuide({ ...base, audioMs: 0, hasPhotobook: true }, new Date("2026-12-11T00:00:00Z"));
    expect(g).toMatchObject({ playedRatio: null, photobookViewingUnknown: true, accidental: "eligible" });
    expect(refundGuide({ ...base, playedMs: 10_000_000 }, new Date("2026-12-11T00:00:00Z")).playedRatio).toBe(1);
  });

  it("the summary names both exceptions and the conditions", () => {
    for (const w of ["原則できません", "不具合", "7 日以内", "ファイルを保存しておらず", "10% 未満"]) expect(REFUND_POLICY_SUMMARY).toContain(w);
  });
});
