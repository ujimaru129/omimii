import { createHmac } from "node:crypto";
import { describe, expect, it, beforeEach } from "vitest";
import { reviewLogin, reviewLoginConfigFromEnv, type ReviewLoginConfig } from "../src/index";
import { db, newUser, spendRateLimit } from "./helpers";

// ADR-0035: the store reviewer's sign-in with a fixed code. Off by default, one account, no staff,
// same answer for a wrong address and a wrong code, capped guesses, audited.

const KEY = new Uint8Array(32).fill(9);
const CODE = "4815162342";
const NOW = new Date("2027-01-10T00:00:00Z");

async function setup(o: { config?: ReviewLoginConfig | null; staffRole?: string } = {}) {
  const user = await newUser();
  if (o.staffRole) await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [user, o.staffRole]);
  const email = `${user}@review.test`;
  const config = o.config === undefined ? { email, code: CODE, until: new Date("2027-02-01T00:00:00Z") } : o.config;
  const links: string[] = [];
  const handler = reviewLogin({
    db,
    config,
    rateLimitKey: KEY,
    now: () => NOW,
    generateLink: async (e) => {
      links.push(e);
      return { userId: user, tokenHash: `hash-${user}` };
    },
  });
  let n = 0;
  const call = async (body: unknown, ip = `198.51.100.${(n++ % 200) + 1}`) => {
    const res = await handler(new Request("https://api.test/v1/auth/review-login", { method: "POST", headers: { "content-type": "application/json", "x-real-ip": ip }, body: JSON.stringify(body) }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown> & { error?: { code: string; reason?: string } } };
  };
  return { user, email, call, links };
}

const audits = async (user: string) =>
  (await db.query<{ outcome: string }>("select outcome from audit_logs where actor = $1 and action = 'auth.review_login' order by created_at", [user])).rows.map((r) => r.outcome);

beforeEach(async () => {
  await db.query("delete from rate_limits where key like 'reviewLogin%'");
});

describe("review sign-in (ADR-0035)", () => {
  it("is off unless configured: 404 feature_disabled, no link is generated", async () => {
    const t = await setup({ config: null });
    const r = await t.call({ email: t.email, code: CODE });
    expect(r.status).toBe(404);
    expect(r.body.error?.reason).toBe("feature_disabled");
    expect(t.links).toEqual([]);
  });

  it("is off after REVIEW_LOGIN_UNTIL even with the flag left on", async () => {
    const t = await setup();
    const t2 = await setup({ config: { email: t.email, code: CODE, until: new Date("2027-01-09T23:59:59Z") } });
    const r = await t2.call({ email: t.email, code: CODE });
    expect(r.status).toBe(404);
    expect(t2.links).toEqual([]);
  });

  it("signs in the review account with the fixed code (address in any case) and audits it", async () => {
    const t = await setup();
    const r = await t.call({ email: `  ${t.email.toUpperCase()} `, code: CODE });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ tokenHash: `hash-${t.user}` });
    expect(t.links).toEqual([t.email]);
    expect(await audits(t.user)).toEqual(["ok"]);
  });

  it("gives the same 401 for a wrong code and for another address, without generating a link", async () => {
    const t = await setup();
    const wrongCode = await t.call({ email: t.email, code: "4815162343" });
    const otherAddress = await t.call({ email: "someone@example.com", code: CODE });
    expect(wrongCode.status).toBe(401);
    expect(otherAddress.status).toBe(401);
    expect(wrongCode.body.error?.code).toBe(otherAddress.body.error?.code);
    expect(t.links).toEqual([]);
  });

  it("rejects malformed input", async () => {
    const t = await setup();
    expect((await t.call({ email: t.email, code: "12ab" })).status).toBe(400);
    expect((await t.call({ email: t.email })).status).toBe(400);
  });

  it("refuses a staff account (audited as denied, no token returned)", async () => {
    const t = await setup({ staffRole: "support" });
    const r = await t.call({ email: t.email, code: CODE });
    expect(r.status).toBe(403);
    expect(r.body.tokenHash).toBeUndefined();
    expect(await audits(t.user)).toEqual(["denied"]);
  });

  it("caps guesses per address", async () => {
    const t = await setup();
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await t.call({ email: t.email, code: "0000000000" }, "203.0.113.9")).status);
    expect(statuses.every((s) => s === 401)).toBe(true);
    // The calls can straddle a window boundary (fixed window): pin the next one to a spent window.
    await spendRateLimit("reviewLogin", createHmac("sha256", KEY).update("review:203.0.113.9").digest("base64url").slice(0, 22));
    expect((await t.call({ email: t.email, code: "0000000000" }, "203.0.113.9")).status).toBe(429);
    // Even the right code waits once the address is capped.
    expect((await t.call({ email: t.email, code: CODE }, "203.0.113.9")).status).toBe(429);
  });

  it("caps guesses overall, so spreading them over addresses gains nothing", async () => {
    const t = await setup();
    const statuses: number[] = [];
    for (let i = 0; i < 30; i++) statuses.push((await t.call({ email: t.email, code: "0000000000" })).status);
    expect(statuses.every((s) => s === 401)).toBe(true);
    await spendRateLimit("reviewLoginAll", "all");
    expect((await t.call({ email: t.email, code: "0000000000" })).status).toBe(429);
  });
});

describe("review sign-in settings", () => {
  const base = { FEATURE_REVIEW_LOGIN: "true", REVIEW_LOGIN_EMAIL: "Review@Example.com", REVIEW_LOGIN_CODE: CODE, REVIEW_LOGIN_UNTIL: "2027-02-01T00:00:00+09:00" };
  it("is null while the flag is off, whatever else is set", () => {
    expect(reviewLoginConfigFromEnv({ ...base, FEATURE_REVIEW_LOGIN: "1" })).toBeNull();
    expect(reviewLoginConfigFromEnv({})).toBeNull();
  });
  it("reads the settings (address lower-cased)", () => {
    expect(reviewLoginConfigFromEnv(base)).toEqual({ email: "review@example.com", code: CODE, until: new Date("2027-01-31T15:00:00Z") });
  });
  it("refuses a half-configured setup", () => {
    expect(() => reviewLoginConfigFromEnv({ ...base, REVIEW_LOGIN_CODE: "123456" })).toThrow(/10 digits/);
    expect(() => reviewLoginConfigFromEnv({ ...base, REVIEW_LOGIN_EMAIL: "" })).toThrow(/e-mail/);
    expect(() => reviewLoginConfigFromEnv({ ...base, REVIEW_LOGIN_UNTIL: "" })).toThrow(/REVIEW_LOGIN_UNTIL/);
  });
});
