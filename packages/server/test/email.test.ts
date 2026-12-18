import { emailNoticeContent } from "@mimii/domain";
import { describe, expect, it } from "vitest";
import { createLogEmailSender, createResendEmailSender } from "../src/index";

// Order e-mail senders (ADR-0033). No network: fetch is replaced.

type Call = { url: string; init: RequestInit };
function fakeFetch(status: number, body: unknown, calls: Call[]): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
}
const MSG = { to: "someone@test.invalid", subject: "件名", text: "本文", idempotencyKey: "notice-abc" };

describe("resend sender", () => {
  it("posts plain text with the key in a bearer header and the idempotency key", async () => {
    const calls: Call[] = [];
    const s = createResendEmailSender({ apiKey: "re_test_dummy", from: "Brand <no-reply@mail.test>", fetchImpl: fakeFetch(200, { id: "msg_1" }, calls) });
    expect(await s.send(MSG)).toEqual({ status: "ok", id: "msg_1" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.resend.com/emails");
    const h = calls[0]!.init.headers as Record<string, string>;
    expect(h.authorization).toBe("Bearer re_test_dummy");
    expect(h["idempotency-key"]).toBe("notice-abc");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ from: "Brand <no-reply@mail.test>", to: ["someone@test.invalid"], subject: "件名", text: "本文" });
  });

  it("refusals fail for good; outages and network errors are retried; rate limits and a refused key stop the run", async () => {
    const at = async (status: number, body: unknown = { name: "validation_error", message: "someone@test.invalid is invalid" }) =>
      createResendEmailSender({ apiKey: "k", from: "f", fetchImpl: fakeFetch(status, body, []) }).send(MSG);
    expect(await at(422)).toEqual({ status: "rejected", error: "422 validation_error" });
    expect(await at(400)).toMatchObject({ status: "rejected" });
    // Our key or domain refused: stop and alert (nothing is failed); a rate limit: stop and wait.
    expect(await at(401)).toMatchObject({ status: "halt", alert: true });
    expect(await at(403)).toMatchObject({ status: "halt", alert: true });
    expect(await at(429)).toMatchObject({ status: "halt", alert: false });
    expect(await at(500)).toMatchObject({ status: "unsent" });
    expect(await at(409)).toMatchObject({ status: "unsent" });
    // The service's message may quote the address: it is never kept.
    expect(JSON.stringify(await at(422))).not.toContain("@");
    const broken = createResendEmailSender({ apiKey: "k", from: "f", fetchImpl: (async () => { throw new TypeError("fetch failed"); }) as typeof fetch });
    expect(await broken.send(MSG)).toEqual({ status: "unsent", error: "TypeError" });
    expect(() => createResendEmailSender({ apiKey: "", from: "f" })).toThrow(/RESEND_API_KEY/);
    expect(() => createResendEmailSender({ apiKey: "k", from: "" })).toThrow(/EMAIL_FROM/);
  });

  it("the log sender logs no address and no content", async () => {
    const logged: unknown[] = [];
    const r = await createLogEmailSender((msg, f) => logged.push({ msg, ...f })).send(MSG);
    expect(r.status).toBe("ok");
    expect(JSON.stringify(logged)).not.toMatch(/someone|件名|本文/);
  });

  it("the content strips control characters from titles and keeps one line per order", () => {
    const c = emailNoticeContent([{ kind: "shop_shipped", refId: "r1", title: "A\r\nBcc: x@test.invalid\u0007" }], { brandName: "B", webBaseUrl: "https://w.test/" });
    expect(c.subject).toBe("【B】ご注文の商品を発送しました");
    expect(c.text).toContain("・ご注文の商品「A Bcc: x@test.invalid」を発送しました\n  https://w.test/shop/orders/r1");
    expect(c.subject).not.toMatch(/[\r\n]/);
  });
});
