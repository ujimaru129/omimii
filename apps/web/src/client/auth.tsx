"use client";
import { AuthClient } from "@supabase/auth-js";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { safeRedirectPath } from "@mimii/domain";

/**
 * Web sign-in (same Supabase account as the app, email OTP). Only the public anon key is used in
 * the browser; every data request goes through our API with the user's JWT.
 * The session lives in localStorage (Supabase default for browsers).
 */
const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
export const webAuthConfigured = Boolean(url && anon);

let client: InstanceType<typeof AuthClient> | null = null;
function auth(): InstanceType<typeof AuthClient> | null {
  if (!webAuthConfigured || typeof window === "undefined") return null;
  client ??= new AuthClient({
    url: `${url}/auth/v1`,
    headers: { apikey: anon, authorization: `Bearer ${anon}` },
    storageKey: "web-auth",
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  });
  return client;
}

export type AuthResult = { ok: true } | { ok: false; reason: "rate_limited" | "invalid_code" | "failed" | "not_configured" };

export async function sendCode(email: string, opts: { create?: boolean } = {}): Promise<AuthResult> {
  const a = auth();
  if (!a) return { ok: false, reason: "not_configured" };
  const { error } = await a.signInWithOtp({ email, options: { shouldCreateUser: opts.create ?? true } });
  if (!error) return { ok: true };
  return { ok: false, reason: error.status === 429 ? "rate_limited" : "failed" };
}

export async function verifyCode(email: string, code: string): Promise<AuthResult> {
  const a = auth();
  if (!a) return { ok: false, reason: "not_configured" };
  const { error } = await a.verifyOtp({ email, token: code, type: "email" });
  return error ? { ok: false, reason: "invalid_code" } : { ok: true };
}

export async function signOut(): Promise<void> {
  await auth()?.signOut({ scope: "local" });
}

export async function accessToken(): Promise<string | null> {
  const a = auth();
  if (!a) return null;
  const { data } = await a.getSession();
  return data.session?.access_token ?? null;
}

type AuthState = { ready: boolean; userId: string | null; email: string | null };
const Ctx = createContext<AuthState>({ ready: false, userId: null, email: null });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ ready: false, userId: null, email: null });
  useEffect(() => {
    const a = auth();
    if (!a) {
      setState({ ready: true, userId: null, email: null });
      return;
    }
    let alive = true;
    void a.getSession().then(({ data }) => alive && setState({ ready: true, userId: data.session?.user.id ?? null, email: data.session?.user.email ?? null }));
    const { data } = a.onAuthStateChange((_e, s) => setState({ ready: true, userId: s?.user.id ?? null, email: s?.user.email ?? null }));
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);
  const value = useMemo(() => state, [state]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const s = useContext(Ctx);
  return { ...s, signedIn: Boolean(s.userId) };
}

/** Only same-site paths are accepted as a post-login destination (no open redirect). */
export const safeNext = safeRedirectPath;

// ------------------------------------------------------------------------------------- staff MFA
/**
 * CMS requires an aal2 session (TOTP). The server checks the `aal` claim on every admin request;
 * these helpers only drive the enrol/verify UI.
 */
export interface MfaStatus {
  level: "aal1" | "aal2" | null;
  verifiedFactorId: string | null;
}

export async function mfaStatus(): Promise<MfaStatus> {
  const a = auth();
  if (!a) return { level: null, verifiedFactorId: null };
  const [{ data: aal }, { data: factors }] = await Promise.all([a.mfa.getAuthenticatorAssuranceLevel(), a.mfa.listFactors()]);
  return {
    level: (aal?.currentLevel as MfaStatus["level"]) ?? null,
    verifiedFactorId: factors?.totp.find((f) => f.status === "verified")?.id ?? null,
  };
}

/**
 * auth-js returns the TOTP QR as `data:image/svg+xml;utf-8,<svg…>` (raw, unencoded markup with a
 * non-standard `;utf-8` parameter that Chromium refuses to render), while the HTTP API returns raw
 * SVG. Accept either and return a data URL every browser can display.
 */
export function qrDataUrl(qr: string): string {
  const raw = qr.replace(/^data:image\/svg\+xml(;[^,]*)?,/, "");
  if (raw.startsWith("data:")) return raw;
  const markup = /%3Csvg/i.test(raw.slice(0, 16)) ? decodeURIComponent(raw) : raw;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
}

export async function mfaEnroll(): Promise<{ factorId: string; qrSvg: string; secret: string } | null> {
  const a = auth();
  if (!a) return null;
  // A setup that was never finished (page closed before the code was entered) is removed first, so
  // each visit does not leave another unverified factor on the account.
  const { data: factors } = await a.mfa.listFactors();
  for (const f of factors?.all ?? []) {
    if (f.factor_type === "totp" && f.status === "unverified") await a.mfa.unenroll({ factorId: f.id });
  }
  const { data, error } = await a.mfa.enroll({ factorType: "totp", friendlyName: `cms-${Date.now()}` });
  if (error || !data || data.type !== "totp") return null;
  return { factorId: data.id, qrSvg: qrDataUrl(data.totp.qr_code), secret: data.totp.secret };
}

export async function mfaVerify(factorId: string, code: string): Promise<boolean> {
  const a = auth();
  if (!a) return false;
  const { error } = await a.mfa.challengeAndVerify({ factorId, code });
  return !error;
}
