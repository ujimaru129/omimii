import "react-native-url-polyfill/auto";
import { AuthClient, type Session, type SupportedStorage } from "@supabase/auth-js";
import * as SecureStore from "expo-secure-store";
import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";
import { config } from "./config";

/**
 * A01: Supabase Auth (email OTP). The session is kept in the OS keychain/keystore via
 * expo-secure-store, chunked because some platforms reject values over ~2 KB.
 * The app only ever talks to /auth/v1; every data request goes through our API with the JWT.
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

export const authConfigured = Boolean(config.supabaseUrl && config.supabaseAnonKey);

export const auth = new AuthClient({
  url: `${config.supabaseUrl || "http://auth.invalid"}/auth/v1`,
  headers: { apikey: config.supabaseAnonKey, authorization: `Bearer ${config.supabaseAnonKey}` },
  storageKey: "omimii-auth",
  storage: secureStorage,
  autoRefreshToken: true,
  persistSession: true,
  detectSessionInUrl: false,
});

// Refresh tokens only while the app is in the foreground (supabase-js guidance for React Native).
AppState.addEventListener("change", (state) => {
  if (!authConfigured) return;
  if (state === "active") void auth.startAutoRefresh();
  else void auth.stopAutoRefresh();
});

/** Current access token for API calls, or null when signed out. */
export async function accessToken(): Promise<string | null> {
  if (!authConfigured) return null;
  const { data } = await auth.getSession();
  return data.session?.access_token ?? null;
}

/**
 * Cleanup hooks run on sign-out so nothing from the previous account stays on the device (T21):
 * downloaded audio, offline licenses, cached library. Modules register themselves here.
 */
const signOutHooks = new Set<() => Promise<void> | void>();
export function onSignOut(fn: () => Promise<void> | void): () => void {
  signOutHooks.add(fn);
  return () => signOutHooks.delete(fn);
}

export async function signOut(): Promise<void> {
  for (const fn of signOutHooks) await fn();
  // "local" also clears the stored session if the network is down; the server session expires on its own.
  await auth.signOut({ scope: "local" });
}

interface AuthState {
  ready: boolean;
  session: Session | null;
}
const AuthContext = createContext<AuthState>({ ready: false, session: null });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ ready: !authConfigured, session: null });
  useEffect(() => {
    if (!authConfigured) return;
    let alive = true;
    void auth.getSession().then(({ data }) => alive && setState({ ready: true, session: data.session }));
    const { data } = auth.onAuthStateChange((_event, session) => setState({ ready: true, session }));
    if (AppState.currentState === "active") void auth.startAutoRefresh();
    return () => {
      alive = false;
      data.subscription.unsubscribe();
    };
  }, []);
  const value = useMemo(() => state, [state]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const { ready, session } = useContext(AuthContext);
  return { ready, session, signedIn: Boolean(session), email: session?.user.email ?? null };
}
