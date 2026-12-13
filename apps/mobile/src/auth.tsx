import "react-native-url-polyfill/auto";
import { AuthClient, type SupportedStorage } from "@supabase/auth-js";
import * as SecureStore from "expo-secure-store";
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
    const n = Number(await SecureStore.getItemAsync(`${key}.n`));
    if (!n) return null;
    const parts: string[] = [];
    for (let i = 0; i < n; i++) {
      const part = await SecureStore.getItemAsync(`${key}.${i}`);
      if (part === null) return null; // partial write: treat as signed out
      parts.push(part);
    }
    return parts.join("");
  },
  async setItem(key, value) {
    const old = Number(await SecureStore.getItemAsync(`${key}.n`)) || 0;
    const n = Math.ceil(value.length / CHUNK);
    for (let i = 0; i < n; i++) await SecureStore.setItemAsync(`${key}.${i}`, value.slice(i * CHUNK, (i + 1) * CHUNK));
    await SecureStore.setItemAsync(`${key}.n`, String(n));
    for (let i = n; i < old; i++) await SecureStore.deleteItemAsync(`${key}.${i}`);
  },
  async removeItem(key) {
    const n = Number(await SecureStore.getItemAsync(`${key}.n`)) || 0;
    for (let i = 0; i < n; i++) await SecureStore.deleteItemAsync(`${key}.${i}`);
    await SecureStore.deleteItemAsync(`${key}.n`);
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
  return error ? { ok: false, reason: "invalid_code" } : { ok: true };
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
