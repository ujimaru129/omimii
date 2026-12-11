"use client";
import { AuthClient } from "@supabase/auth-js";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";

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

export async function sendCode(email: string): Promise<AuthResult> {
  const a = auth();
  if (!a) return { ok: false, reason: "not_configured" };
  const { error } = await a.signInWithOtp({ email, options: { shouldCreateUser: true } });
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

/** Only same-site relative paths are accepted as a post-login destination (no open redirect). */
export function safeNext(next: string | null | undefined): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : "/";
}
