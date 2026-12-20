import "react-native-url-polyfill/auto";
import { AuthClient, type SupportedStorage } from "@supabase/auth-js";
import { ReviewLoginResponse } from "@mimii/domain";
import { secureDelete, secureGet, secureSet } from "./secure";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { AppState, Platform } from "react-native";
import { config } from "./config";
import { seedPreviewAccount } from "./preview/api";
import { previewMode } from "./preview/mode";
import { emitPreview, previewState, subscribePreview } from "./preview/state";

/**
 * A01: Supabase Auth (email OTP). The session is kept in the OS keychain/keystore via
 * expo-secure-store, chunked because some platforms reject values over ~2 KB.
 * The app only ever talks to /auth/v1; every data request goes through our API with the JWT.
 * In preview mode (dev builds only) a local stand-in accepts code 123456.
 */
const CHUNK = 1800;
const secureStorage: SupportedStorage = {
  async getItem(key) {
    const n = Number(await secureGet(`${key}.n`));
    if (!n) return null;
    const parts: string[] = [];
    for (let i = 0; i < n; i++) {
      const part = await secureGet(`${key}.${i}`);
      if (part === null) return null; // partial write: treat as signed out
      parts.push(part);
    }
    return parts.join("");
  },
  async setItem(key, value) {
    const old = Number(await secureGet(`${key}.n`)) || 0;
    const n = Math.ceil(value.length / CHUNK);
    for (let i = 0; i < n; i++) await secureSet(`${key}.${i}`, value.slice(i * CHUNK, (i + 1) * CHUNK));
    await secureSet(`${key}.n`, String(n));
    for (let i = n; i < old; i++) await secureDelete(`${key}.${i}`);
  },
  async removeItem(key) {
    const n = Number(await secureGet(`${key}.n`)) || 0;
    for (let i = 0; i < n; i++) await secureDelete(`${key}.${i}`);
    await secureDelete(`${key}.n`);
  },
};

export const authConfigured = previewMode || Boolean(config.supabaseUrl && config.supabaseAnonKey);
const useSupabase = !previewMode && authConfigured;

const supabase = useSupabase
  ? new AuthClient({
      url: `${config.supabaseUrl}/auth/v1`,
      headers: { apikey: config.supabaseAnonKey, authorization: `Bearer ${config.supabaseAnonKey}` },
      storageKey: "app-auth", // brand-neutral (CLAUDE.md)
      // Secure storage is native-only; the web build is used for UI preview, which does not use Supabase.
      ...(Platform.OS === "web" ? {} : { storage: secureStorage }),
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    })
  : null;

if (supabase) {
  // Refresh tokens only while the app is in the foreground (supabase-js guidance for React Native).
  AppState.addEventListener("change", (state) => {
    if (state === "active") void supabase.startAutoRefresh();
    else void supabase.stopAutoRefresh();
  });
}

export type AuthResult = { ok: true } | { ok: false; reason: "rate_limited" | "invalid_code" | "failed" };

/** Sends a one-time code to the address (creates the account on first use). */
export async function sendCode(email: string): Promise<AuthResult> {
  if (!supabase) return { ok: true };
  const { error } = await supabase.signInWithOtp({ email, options: { shouldCreateUser: true } });
  if (!error) return { ok: true };
  return { ok: false, reason: error.status === 429 ? "rate_limited" : "failed" };
}

/** Verifies the code. Also used for re-authentication before account deletion (fresh auth time). */
export async function verifyCode(email: string, code: string): Promise<AuthResult> {
  if (!supabase) {
    if (code !== "123456") return { ok: false, reason: "invalid_code" };
    previewState.session = { userId: "00000000-0000-4000-8000-000000000001", email, authTime: Math.floor(Date.now() / 1000) };
    seedPreviewAccount();
    emitPreview();
    return { ok: true };
  }
  const { error } = await supabase.verifyOtp({ email, token: code, type: "email" });
  if (!error) return { ok: true };
  return reviewSignIn(supabase, email, code);
}

/**
 * Store review sign-in (ADR-0035). Only when the e-mailed code was refused: the server answers 404
 * unless the operator turned review sign-in on, and 401 for every address but the review account.
 * A success is a token hash that Supabase turns into an ordinary session.
 */
async function reviewSignIn(client: NonNullable<typeof supabase>, email: string, code: string): Promise<AuthResult> {
  if (!/^\d{10}$/.test(code) || !config.apiBaseUrl) return { ok: false, reason: "invalid_code" };
  let res: Response;
  try {
    res = await fetch(`${config.apiBaseUrl}/v1/auth/review-login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, code }),
    });
  } catch {
    return { ok: false, reason: "invalid_code" };
  }
  if (res.status === 429) return { ok: false, reason: "rate_limited" };
  if (!res.ok) return { ok: false, reason: "invalid_code" };
  const parsed = ReviewLoginResponse.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return { ok: false, reason: "failed" };
  const { error } = await client.verifyOtp({ token_hash: parsed.data.tokenHash, type: "magiclink" });
  return error ? { ok: false, reason: "failed" } : { ok: true };
}

/** Current access token for API calls, or null when signed out. */
export async function accessToken(): Promise<string | null> {
  if (!supabase) return null;
  const { data } = await supabase.getSession();
  return data.session?.access_token ?? null;
}

/**
 * Cleanup hooks run on sign-out so nothing from the previous account stays on the device (T21):
 * downloaded audio, offline licenses, player queue. Modules register themselves here.
 */
const signOutHooks = new Set<() => Promise<void> | void>();
export function onSignOut(fn: () => Promise<void> | void): () => void {
  signOutHooks.add(fn);
  return () => signOutHooks.delete(fn);
}

export async function signOut(): Promise<void> {
  for (const fn of signOutHooks) await fn();
  if (supabase) {
    // "local" also clears the stored session if the network is down; the server session expires on its own.
    await supabase.signOut({ scope: "local" });
  } else {
    previewState.session = null;
    previewState.grants.clear();
    previewState.photobooks.clear();
    previewState.follows.clear();
    previewState.progress.clear();
    previewState.playlists.clear();
    previewState.notifications = { ...previewState.notifications, enabled: false };
    previewState.pushTokens.clear();
    emitPreview();
  }
}

interface AuthState {
  ready: boolean;
  userId: string | null;
  email: string | null;
}
const AuthContext = createContext<AuthState>({ ready: false, userId: null, email: null });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ ready: !supabase, userId: null, email: null });
  useEffect(() => {
    if (!supabase) {
      const sync = () => setState({ ready: true, userId: previewState.session?.userId ?? null, email: previewState.session?.email ?? null });
      sync();
      return subscribePreview(sync);
    }
    let alive = true;
    void supabase.getSession().then(({ data }) => {
      if (alive) setState({ ready: true, userId: data.session?.user.id ?? null, email: data.session?.user.email ?? null });
    });
    const { data } = supabase.onAuthStateChange((_event, session) =>
      setState({ ready: true, userId: session?.user.id ?? null, email: session?.user.email ?? null }),
    );
    if (AppState.currentState === "active") void supabase.startAutoRefresh();
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);
  const value = useMemo(() => state, [state]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const { ready, userId, email } = useContext(AuthContext);
  return { ready, userId, email, signedIn: Boolean(userId) };
}
