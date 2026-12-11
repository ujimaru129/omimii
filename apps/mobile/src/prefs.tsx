import AsyncStorage from "@react-native-async-storage/async-storage";
import { randomUUID } from "expo-crypto";
import { useNetworkState } from "expo-network";
import * as SecureStore from "expo-secure-store";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Platform } from "react-native";

/** User settings (non-secret, AsyncStorage). */
export interface Prefs {
  /** L03: download only on Wi-Fi (default on, to protect mobile data) */
  wifiOnlyDownloads: boolean;
  /** L02: skip interval in seconds */
  skipSeconds: 15;
}
const DEFAULTS: Prefs = { wifiOnlyDownloads: true, skipSeconds: 15 };
const KEY = "prefs.v1";

const PrefsContext = createContext<{ prefs: Prefs; setPref: <K extends keyof Prefs>(k: K, v: Prefs[K]) => void }>({
  prefs: DEFAULTS,
  setPref: () => undefined,
});

export function PrefsProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULTS);
  useEffect(() => {
    void AsyncStorage.getItem(KEY).then((raw) => {
      if (!raw) return;
      try {
        setPrefs({ ...DEFAULTS, ...(JSON.parse(raw) as Partial<Prefs>) });
      } catch {
        // ignore corrupt prefs
      }
    });
  }, []);
  const setPref = useCallback(<K extends keyof Prefs>(k: K, v: Prefs[K]) => {
    setPrefs((p) => {
      const next = { ...p, [k]: v };
      void AsyncStorage.setItem(KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  const value = useMemo(() => ({ prefs, setPref }), [prefs, setPref]);
  return <PrefsContext.Provider value={value}>{children}</PrefsContext.Provider>;
}

export const usePrefs = () => useContext(PrefsContext);

/** Connectivity for offline display (L01/L03) and the Wi-Fi-only rule. */
export function useConnectivity() {
  const s = useNetworkState();
  const online = s.isConnected !== false && s.isInternetReachable !== false;
  return { online, wifi: s.type === "WIFI" || s.type === "ETHERNET" || Platform.OS === "web", known: s.isConnected !== undefined };
}

/**
 * Per-install device id for offline licenses (bound to user + device + asset version). Stored in
 * secure storage so it survives app updates but not reinstalls.
 */
let deviceIdPromise: Promise<string> | null = null;
export function deviceId(): Promise<string> {
  deviceIdPromise ??= (async () => {
    if (Platform.OS === "web") return "web-preview-device";
    const existing = await SecureStore.getItemAsync("device-id");
    if (existing) return existing;
    const id = randomUUID();
    await SecureStore.setItemAsync("device-id", id);
    return id;
  })();
  return deviceIdPromise;
}
