import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { ReviewLoginRequest, type ReviewLoginResponse } from "@mimii/domain";
import type { Db } from "./db";
import { AppError } from "./errors";
import { type Handler, handle, json, readJson } from "./http";
import { clientAddress } from "./insights";
import { rateLimit } from "./ratelimit";

/** Settings while FEATURE_REVIEW_LOGIN is on (all server-only; see ADR-0035). */
export interface ReviewLoginConfig {
  /** The one review account, compared case-insensitively. */
  email: string;
  /** Exactly 10 digits, written only in the store's review notes. */
  code: string;
  /** After this moment the endpoint is off again, even if the flag was left on. */
  until: Date;
}

export interface ReviewLoginDeps {
  db: Db;
  /** null = FEATURE_REVIEW_LOGIN off: 404 `feature_disabled`, nothing else is read. */
  config: ReviewLoginConfig | null;
  /** HMAC key for the per-address rate limit (addresses are never stored as such). */
  rateLimitKey: Uint8Array;
  /** Supabase Auth admin `generate_link` (magiclink): the user id and the token hash, never e-mailed. */
  generateLink: (email: string) => Promise<{ userId: string; tokenHash: string }>;
  now?: () => Date;
  log?: (msg: string, fields: Record<string, unknown>) => void;
}

export const REVIEW_CODE = /^\d{10}$/;

/** Reads and checks the review settings from the environment; throws on a half-configured setup. */
export function reviewLoginConfigFromEnv(env: Record<string, string | undefined>): ReviewLoginConfig | null {
  if (env.FEATURE_REVIEW_LOGIN !== "true") return null;
  const email = (env.REVIEW_LOGIN_EMAIL ?? "").trim().toLowerCase();
  const code = env.REVIEW_LOGIN_CODE ?? "";
  const until = new Date(env.REVIEW_LOGIN_UNTIL ?? "");
  if (!/^[^@\s]+@[^@\s]+$/.test(email)) throw new Error("REVIEW_LOGIN_EMAIL must be an e-mail address");
  if (!REVIEW_CODE.test(code)) throw new Error("REVIEW_LOGIN_CODE must be exactly 10 digits");
  if (Number.isNaN(until.getTime())) throw new Error("REVIEW_LOGIN_UNTIL must be a date-time (ISO 8601)");
  return { email, code, until };
}

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * POST /v1/auth/review-login (ADR-0035). Store reviewers cannot read the e-mailed sign-in code, so while
 * the flag is on (and before REVIEW_LOGIN_UNTIL) the review account alone may sign in with a fixed
 * 10-digit code. The answer is a Supabase token hash that the app turns into an ordinary session; the
 * account gets no other powers: a staff account is refused, and the admin API still requires staff +
 * MFA. Wrong address and wrong code give the same 401, every success and refusal of a staff account is
 * audited, and guesses are capped per address and overall.
 */
export function reviewLogin(deps: ReviewLoginDeps): Handler {
  return handle(async (req) => {
    const cfg = deps.config;
    const now = deps.now?.() ?? new Date();
    if (!cfg || now.getTime() > cfg.until.getTime()) throw new AppError("not_found", "review sign-in is not enabled", undefined, "feature_disabled");
    const subject = createHmac("sha256", deps.rateLimitKey).update(`review:${clientAddress(req)}`).digest("base64url").slice(0, 22);
    await rateLimit(deps.db, "reviewLogin", subject);
    await rateLimit(deps.db, "reviewLoginAll", "all");
    const body = await readJson(req, ReviewLoginRequest);
    // Both comparisons always run, on equal-length digests, so timing tells nothing about which failed.
    const emailOk = timingSafeEqual(digest(body.email.toLowerCase()), digest(cfg.email));
    const codeOk = timingSafeEqual(digest(body.code), digest(cfg.code));
    if (!emailOk || !codeOk) throw new AppError("unauthenticated", "invalid code");

    const link = await deps.generateLink(cfg.email);
    const staff = await deps.db.query<{ ok: boolean }>("select public.staff_has_role($1, $2) as ok", [link.userId, ["admin", "editor", "finance", "support"]]);
    if (staff.rows[0]?.ok === true) {
      await deps.db.query("select public.audit($1,'auth.review_login',null,$2,'denied')", [link.userId, JSON.stringify({ reason: "staff" })]);
      deps.log?.("review sign-in refused: the review account has a staff role", {});
      throw new AppError("forbidden", "the review account must not be a staff account");
    }
    await deps.db.query("select public.audit($1,'auth.review_login',null,'{}'::jsonb)", [link.userId]);
    const res: ReviewLoginResponse = { tokenHash: link.tokenHash };
    return json(res);
  }, deps.log);
}

/** Supabase Auth admin API: POST /auth/v1/admin/generate_link { type: "magiclink" } (service role). */
export function createSupabaseLinkGenerator(opts: { supabaseUrl: string; serviceRoleKey: string }): ReviewLoginDeps["generateLink"] {
  return async (email) => {
    const res = await fetch(`${opts.supabaseUrl}/auth/v1/admin/generate_link`, {
      method: "POST",
      headers: { apikey: opts.serviceRoleKey, authorization: `Bearer ${opts.serviceRoleKey}`, "content-type": "application/json" },
      body: JSON.stringify({ type: "magiclink", email }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new AppError("unavailable", `auth admin generate_link failed: ${res.status}`);
    // The response is the user with the link fields merged in (older versions nest them in `properties`).
    const b = (await res.json()) as { id?: string; hashed_token?: string; user?: { id?: string }; properties?: { hashed_token?: string } };
    const userId = b.id ?? b.user?.id;
    const tokenHash = b.hashed_token ?? b.properties?.hashed_token;
    if (!userId || !tokenHash) throw new AppError("unavailable", "auth admin generate_link: unexpected response");
    return { userId, tokenHash };
  };
}
