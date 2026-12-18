import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

/**
 * Keychain / Keystore access for the session, the device id and offline licenses.
 *
 * iOS: AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY, so a locked phone can still read them (the next track of
 * a queue playing in the background checks its license; the session refreshes in the background),
 * and they never move to another device through a backup. The default (WHEN_UNLOCKED) made those
 * reads fail while the screen was locked. Android ignores the option.
 *
 * Items written by older versions keep their old setting until written again: each key is written
 * once more the first time it is read in a run of the app (`secureGet`), which happens while the app
 * is open and so unlocked.
 */
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };
const rewritten = new Set<string>();

export async function secureGet(key: string): Promise<string | null> {
  const v = await SecureStore.getItemAsync(key, OPTS);
  if (v !== null && Platform.OS === "ios" && !rewritten.has(key)) {
    rewritten.add(key);
    await secureSet(key, v).catch(() => undefined);
  }
  return v;
}

export async function secureSet(key: string, value: string): Promise<void> {
  // Deleted first: an update of an existing item would keep its old accessibility on some iOS versions.
  if (Platform.OS === "ios") await SecureStore.deleteItemAsync(key, OPTS).catch(() => undefined);
  await SecureStore.setItemAsync(key, value, OPTS);
  rewritten.add(key);
}

export async function secureDelete(key: string): Promise<void> {
  await SecureStore.deleteItemAsync(key, OPTS);
}
