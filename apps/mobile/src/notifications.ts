import AsyncStorage from "@react-native-async-storage/async-storage";
import { isNotificationRoute, NOTIFY_ANDROID_CHANNEL, NOTIFY_GIFT_ANDROID_CHANNEL, NOTIFY_SHOP_ANDROID_CHANNEL, type NotificationSettings } from "@mimii/domain";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { Platform } from "react-native";
import { api, ApiError } from "./api";
import { onSignOut, useAuth } from "./auth";
import { previewMode } from "./preview/mode";

/**
 * New-release push notifications on this device (Phase2 P2-3, ADR-0019).
 *
 * - The OS permission is asked only when the user turns notifications on in お知らせ設定 — never at
 *   launch. Without it nothing is registered.
 * - The Expo push token is registered for the signed-in account and removed again on sign-out, so a
 *   shared device stops getting the previous account's notifications.
 * - A tap opens only routes the server produces (`isNotificationRoute`), nothing else from the payload.
 * - Web preview has no push: permission and token are simulated so the screens can be reviewed.
 *
 * Real delivery (APNs / FCM via Expo) is UNVERIFIED until checked on devices (verification C29).
 */
const TOKEN_KEY = "push.token.v1";
const web = Platform.OS === "web";
const PREVIEW_TOKEN = "ExponentPushToken[previewdevice000000]";
let previewPermission: PushPermission = "undetermined";

export type PushPermission = "granted" | "denied" | "undetermined";

if (!web) {
  // Shown while the app is open, silently (ASMR is often playing in the user's ears).
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: false, shouldSetBadge: false }),
  });
}

async function ensureChannel() {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(NOTIFY_ANDROID_CHANNEL, {
    name: "新作のお知らせ",
    importance: Notifications.AndroidImportance.DEFAULT,
    sound: null,
    enableVibrate: false,
  });
  await Notifications.setNotificationChannelAsync(NOTIFY_SHOP_ANDROID_CHANNEL, {
    name: "グッズの発送のお知らせ",
    importance: Notifications.AndroidImportance.DEFAULT,
    sound: null,
    enableVibrate: false,
  });
  await Notifications.setNotificationChannelAsync(NOTIFY_GIFT_ANDROID_CHANNEL, {
    name: "プレゼントのお知らせ",
    importance: Notifications.AndroidImportance.DEFAULT,
    sound: null,
    enableVibrate: false,
  });
}

export async function pushPermission(): Promise<PushPermission> {
  if (web) return previewPermission;
  const p = await Notifications.getPermissionsAsync();
  if (p.granted) return "granted";
  return p.status === "undetermined" || p.canAskAgain ? "undetermined" : "denied";
}

async function storedToken(): Promise<string | null> {
  return AsyncStorage.getItem(TOKEN_KEY);
}

async function expoToken(): Promise<string> {
  if (web) return PREVIEW_TOKEN;
  const projectId = (Constants.expoConfig?.extra as { eas?: { projectId?: string } } | undefined)?.eas?.projectId;
  return (await Notifications.getExpoPushTokenAsync(projectId ? { projectId } : {})).data;
}

export type EnableResult = "registered" | "denied" | "unavailable";

/**
 * From an explicit user action only: asks the OS, then registers this device's token.
 * `denied` → the user has to allow notifications in the OS settings; `unavailable` → no token
 * (simulator, no network, or the build lacks push credentials).
 */
export async function enablePushOnThisDevice(): Promise<EnableResult> {
  if (web) {
    if (!previewMode) return "unavailable";
    previewPermission = "granted";
  } else {
    await ensureChannel();
    let p = await Notifications.getPermissionsAsync();
    if (!p.granted && p.canAskAgain) p = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: false, allowSound: false } });
    if (!p.granted) return "denied";
  }
  let token: string;
  try {
    token = await expoToken();
  } catch {
    return "unavailable";
  }
  await api.registerPushDevice(token, Platform.OS === "ios" ? "ios" : "android");
  await AsyncStorage.setItem(TOKEN_KEY, token);
  return "registered";
}

/** Removes this device's token from the account (best effort) and forgets it locally. */
export async function disablePushOnThisDevice(): Promise<void> {
  const token = await storedToken();
  await AsyncStorage.removeItem(TOKEN_KEY);
  if (!token) return;
  try {
    await api.unregisterPushDevice(token);
  } catch {
    // Signed out already, offline or feature off: the server drops dead tokens on its own.
  }
}

export async function deviceRegistered(): Promise<boolean> {
  return (await storedToken()) !== null;
}

onSignOut(disablePushOnThisDevice);

/**
 * On launch while signed in: if this device was registered and still has permission, register the
 * current token again (tokens can change; this also refreshes "last seen"). Never asks the OS.
 */
async function refreshRegistration() {
  const old = await storedToken();
  if (!old) return;
  if ((await pushPermission()) !== "granted") return;
  try {
    // Channels added in later versions (shop and gift updates) exist before the first push on that channel.
    await ensureChannel();
    const token = await expoToken();
    if (token !== old) await api.unregisterPushDevice(old).catch(() => undefined);
    await api.registerPushDevice(token, Platform.OS === "ios" ? "ios" : "android");
    await AsyncStorage.setItem(TOKEN_KEY, token);
  } catch {
    // Offline, or the feature is off: try again next launch.
  }
}

function openRoute(data: unknown) {
  const url = (data as { url?: unknown } | null | undefined)?.url;
  if (isNotificationRoute(url)) router.push(url);
}

/** Mounted once in the root layout: refresh on sign-in, open the screen a tapped notification names. */
export function useNotificationRuntime() {
  const { signedIn } = useAuth();
  useEffect(() => {
    if (signedIn) void refreshRegistration();
  }, [signedIn]);
  useEffect(() => {
    if (web) return;
    // Cold start from a tap: handled once, then cleared so it does not reopen on the next mount.
    const last = Notifications.getLastNotificationResponse();
    if (last && last.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) {
      Notifications.clearLastNotificationResponse();
      setTimeout(() => openRoute(last.notification.request.content.data), 0);
    }
    const sub = Notifications.addNotificationResponseReceivedListener((r) => {
      if (r.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER) openRoute(r.notification.request.content.data);
    });
    return () => sub.remove();
  }, []);
}

/**
 * Server settings for entry points. `available` is false while the server flag is off (404
 * `feature_disabled`) — every entry point is hidden then — and null until known.
 */
export function useNotificationSettings() {
  const { signedIn } = useAuth();
  const [available, setAvailable] = useState<boolean | null>(null);
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [error, setError] = useState<unknown>(null);
  const reload = useCallback(async () => {
    if (!signedIn) {
      setAvailable(null);
      setSettings(null);
      return;
    }
    try {
      const s = await api.notificationSettings();
      setSettings(s);
      setAvailable(true);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.reason === "feature_disabled") setAvailable(false);
      else setError(e);
    }
  }, [signedIn]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { available, settings, setSettings, error, reload };
}

/** The device's IANA time zone (quiet hours are evaluated in it). */
export function deviceTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Tokyo";
  } catch {
    return "Asia/Tokyo";
  }
}
