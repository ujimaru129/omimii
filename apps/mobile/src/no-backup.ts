import { Directory, Paths } from "expo-file-system";
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

/**
 * Keeps the offline files out of device backups (ADR-0028). Without this, a computer backup of an
 * iPhone (Finder / iTunes) holds the app's Documents folder, and common tools can read the downloaded
 * audio and saved bonuses out of it without jailbreaking — the main way to copy them off a normal
 * device. (Saved photobooks are encrypted with a this-device-only key, but are excluded too.)
 *
 * - iOS: the local module `modules/no-backup` sets NSURLIsExcludedFromBackupKey on each top folder.
 * - Android: nothing to do here. expo-secure-store's Auto Backup rules (app.config.ts, default on)
 *   include only shared preferences, so files under filesDir are in neither the cloud backup nor
 *   device-to-device transfer.
 * The cost: after moving to a new device from a backup, offline items are downloaded again.
 * UNVERIFIED on devices (verification.md C38).
 */
type NoBackupModule = { excludeFromBackup(uri: string): Promise<boolean> };
const native = Platform.OS === "ios" ? requireOptionalNativeModule<NoBackupModule>("NoBackup") : null;

/** Top folders of the offline files under Paths.document (one per kind, then per account). */
export const OFFLINE_ROOTS = ["downloads", "photobooks", "bonuses"] as const;
export type OfflineRoot = (typeof OFFLINE_ROOTS)[number];

export type BackupExclusion = "excluded" | "not_needed" | "unavailable" | "failed";
const done = new Map<OfflineRoot, BackupExclusion>();

/**
 * Creates the folder if needed and makes sure it is excluded from backups. Called before every save
 * (cheap after the first time in a session) and once at start-up for folders made by older builds.
 * Never blocks saving: a failure is reported, not thrown.
 */
export async function ensureNoBackup(root: OfflineRoot): Promise<BackupExclusion> {
  const known = done.get(root);
  if (known === "excluded" || known === "not_needed") return known;
  let result: BackupExclusion;
  if (Platform.OS !== "ios") {
    result = Platform.OS === "android" ? "not_needed" : "unavailable";
  } else if (!native) {
    // An app binary built before the module was added (or Expo Go): nothing can be set.
    result = "unavailable";
  } else {
    try {
      const dir = new Directory(Paths.document, root);
      if (!dir.exists) dir.create({ intermediates: true });
      result = (await native.excludeFromBackup(dir.uri)) ? "excluded" : "failed";
    } catch {
      result = "failed";
    }
  }
  if (result === "failed" || result === "unavailable") console.warn(`offline folder "${root}" is not excluded from backups (${result})`);
  done.set(root, result);
  return result;
}

/** At start-up: folders made by builds before ADR-0028 get the key too. */
export async function ensureNoBackupAll(): Promise<void> {
  if (Platform.OS !== "ios") return;
  for (const root of OFFLINE_ROOTS) {
    if (new Directory(Paths.document, root).exists) await ensureNoBackup(root);
  }
}
