import { describe, expect, it } from "vitest";
import { AppError, createRevenueCatRestVerifier } from "../src/index";

// T27 (server side): a hung payment provider fails fast as "unavailable" (503, retry) instead of
// holding billing/sync or the reconciliation cron open.

const stalled: typeof fetch = (_url, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("timeout", "TimeoutError")));
  });

describe("provider timeouts", () => {
  it("RevenueCat REST: a stalled call becomes AppError(unavailable) within the deadline", async () => {
    const rc = createRevenueCatRestVerifier({ secretApiKey: "sk_test", fetchImpl: stalled, timeoutMs: 50 });
    const t0 = Date.now();
    const err = await rc.listNonSubscriptionTransactions("u1").catch((e) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe("unavailable");
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it("RevenueCat REST: an unreachable host is unavailable too; 404 means no purchases", async () => {
    const down = createRevenueCatRestVerifier({ secretApiKey: "sk_test", fetchImpl: async () => { throw new TypeError("fetch failed"); } });
    expect(((await down.listNonSubscriptionTransactions("u1").catch((e) => e)) as AppError).code).toBe("unavailable");
    const none = createRevenueCatRestVerifier({ secretApiKey: "sk_test", fetchImpl: async () => new Response("{}", { status: 404 }) });
    expect(await none.listNonSubscriptionTransactions("u1")).toEqual([]);
  });
});
