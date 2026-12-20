import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  base64Decode, base64Encode, downloadPreflight, evaluatePhotobookLicense, looksLikeJpeg, openPhoto,
  type PhotobookDetail, type PhotobookLicenseResponse, type PhotoScene, photobookSaveBytes, SEAL_KEY_BYTES, SEAL_NONCE_BYTES, sealPhoto,
} from "@mimii/domain";
import { getRandomBytes } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import * as SecureStore from "expo-secure-store";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { api, ApiError } from "./api";
import { onSignOut, useAuth } from "./auth";
import { highWater, type LicenseState } from "./downloads";
import { errorMessage } from "./hooks";
import { deviceId, useConnectivity, usePrefs } from "./prefs";
import { ensureNoBackup } from "./no-backup";
import { previewMode } from "./preview/mode";

/**
 * 写真集のオフライン保存 (ADR-0026). Same model as audio downloads (ADR-0007): a signed license per
 * user + device + photobook, 7 days, renewed online; a refund makes renewal fail with 403 and the
 * files are deleted; sign-out deletes everything of the account. Unlike audio, every photo is
 * encrypted at rest (XChaCha20-Poly1305) with a per-account key kept in the keychain / keystore
 * ("this device only"), so copied app files or backups do not open elsewhere. Decrypted photos
 * exist only in memory while shown (expo-image memory cache, never the disk cache).
 * Native only; the web preview hides the save button.
 * UNVERIFIED on devices (verification.md C36): keychain behaviour, backups, decryption speed.
 */
/** `spread` (ADR-0043) is missing in copies saved before spreads existed: read as false. */
export type SavedPhoto = { id: string; position: number; width: number; height: number; alt: string; available: boolean; spread?: boolean };
export type SaveStatus = "saving" | "done" | "failed";
export interface SavedBook {
  productId: string;
  slug: string;
  title: string;
  castName: string;
  photos: SavedPhoto[];
  status: SaveStatus;
  progress: number;
  bytes: number;
  error: string | null;
  licenseExpiresAt: string | null;
  savedAt: number;
  /** Last time the photo list was compared with the server (photos withdrawn → files deleted). */
  syncedAt: number;
  /**
   * 写真集＋ボイス: scene photos of its voice tracks (ADR-0045), so the player can follow them offline.
   * Missing in copies saved before scenes existed: read as none.
   */
  scenes?: PhotoScene[];
}

export const photobookOfflineSupported = Platform.OS !== "web" && !previewMode;
const LICENSE_PUBLIC_KEY = process.env.EXPO_PUBLIC_LICENSE_PUBLIC_KEY ?? "";
const RENEW_WITHIN_MS = 3 * 86_400_000;
const SYNC_EVERY_MS = 86_400_000;
const TICKET_MARGIN_MS = 30_000;

const indexKey = (userId: string) => `photobooks-offline.v1.${userId}`;
const sealKeyName = (userId: string) => `pbkey.${userId}`;
const licenseKey = (userId: string, productId: string) => `pblic.${userId}.${productId}`;
const rootDir = (userId: string) => new Directory(Paths.document, "photobooks", userId);
const bookDir = (userId: string, productId: string) => new Directory(rootDir(userId), productId);
const photoFile = (userId: string, productId: string, photoId: string) => new File(bookDir(userId, productId), `${photoId}.v.pb`);
const secure = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

interface PhotobookOfflineApi {
  supported: boolean;
  books: SavedBook[];
  get: (productId: string) => SavedBook | undefined;
  /** Saves every available photo of the photobook (the buyer's watermarked copies) on this device. */
  save: (productId: string) => Promise<void>;
  cancel: (productId: string) => void;
  remove: (productId: string) => Promise<void>;
  licenseState: (productId: string) => Promise<LicenseState>;
  /** A decrypted photo as a data URI (memory only), or null when it is not saved / does not open. */
  photo: (productId: string, photoId: string) => Promise<string | null>;
  /** The photobook was fetched online (viewer / player): apply withdrawn photos, new titles and scenes to the saved copy. */
  reconcile: (detail: PhotobookDetail) => Promise<void>;
  usedBytes: number;
  lastError: string | null;
  clearError: () => void;
}

const Ctx = createContext<PhotobookOfflineApi | null>(null);

export function PhotobookOfflineProvider({ children }: { children: ReactNode }) {
  const { userId } = useAuth();
  const { prefs } = usePrefs();
  const net = useConnectivity();
  const [books, setBooks] = useState<SavedBook[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);
  const booksRef = useRef(books);
  booksRef.current = books;
  const cancelled = useRef(new Set<string>());
  const running = useRef(new Set<string>());
  const sealKey = useRef<{ userId: string; key: Uint8Array } | null>(null);

  const persist = useCallback((next: SavedBook[]) => {
    if (userId) void AsyncStorage.setItem(indexKey(userId), JSON.stringify(next.filter((b) => b.status === "done")));
  }, [userId]);
  const update = useCallback((productId: string, patch: Partial<SavedBook> | null, insert?: SavedBook) => {
    setBooks((prev) => {
      let next: SavedBook[];
      if (insert) next = [...prev.filter((b) => b.productId !== productId), insert];
      else if (patch === null) next = prev.filter((b) => b.productId !== productId);
      else next = prev.map((b) => (b.productId === productId ? { ...b, ...patch } : b));
      booksRef.current = next;
      persist(next);
      return next;
    });
  }, [persist]);

  useEffect(() => {
    setBooks([]);
    sealKey.current = null;
    if (!userId || !photobookOfflineSupported) return;
    void AsyncStorage.getItem(indexKey(userId)).then((raw) => {
      const list = raw ? (JSON.parse(raw) as SavedBook[]) : [];
      // A folder removed by the OS (or a reinstall) means the book is no longer saved.
      setBooks(list.filter((b) => bookDir(userId, b.productId).exists));
    });
  }, [userId]);

  /** The account's encryption key; made on first save. Lost key (reinstall, restore elsewhere) = files do not open. */
  const getKey = useCallback(async (uid: string, create: boolean): Promise<Uint8Array | null> => {
    if (sealKey.current?.userId === uid) return sealKey.current.key;
    const stored = await SecureStore.getItemAsync(sealKeyName(uid), secure).catch(() => null);
    let key = stored ? base64Decode(stored) : null;
    if (!key || key.length !== SEAL_KEY_BYTES) {
      if (!create) return null;
      key = getRandomBytes(SEAL_KEY_BYTES);
      await SecureStore.setItemAsync(sealKeyName(uid), base64Encode(key), secure);
    }
    sealKey.current = { userId: uid, key };
    return key;
  }, []);

  const deleteBook = useCallback(async (uid: string, productId: string) => {
    cancelled.current.add(productId);
    const d = bookDir(uid, productId);
    if (d.exists) d.delete();
    await SecureStore.deleteItemAsync(licenseKey(uid, productId)).catch(() => undefined);
  }, []);

  // Sign-out: files, licenses, the key and the index of this account leave the device (T21).
  useEffect(() => {
    if (!userId || !photobookOfflineSupported) return;
    return onSignOut(async () => {
      for (const b of booksRef.current) await deleteBook(userId, b.productId);
      const d = rootDir(userId);
      if (d.exists) d.delete();
      await SecureStore.deleteItemAsync(sealKeyName(userId)).catch(() => undefined);
      await AsyncStorage.removeItem(indexKey(userId));
      sealKey.current = null;
      setBooks([]);
    });
  }, [userId, deleteBook]);

  const storeLicense = useCallback(async (uid: string, productId: string, lic: PhotobookLicenseResponse) => {
    await SecureStore.setItemAsync(licenseKey(uid, productId), lic.license, secure);
    await highWater(Date.parse(lic.serverTime));
  }, []);

  const save = useCallback(async (productId: string) => {
    setLastError(null);
    if (!userId || !photobookOfflineSupported || running.current.has(productId)) return;
    const prev = booksRef.current.find((b) => b.productId === productId && b.status === "done");
    running.current.add(productId);
    cancelled.current.delete(productId);
    try {
      let detail = await api.photobook(productId);
      if (detail.status !== "ready") throw new Error("写真集を準備しています。少し待ってから、もう一度保存してください。");
      const targets = detail.photos.filter((p) => p.available);
      const pre = downloadPreflight({
        online: net.online, wifi: net.wifi, wifiOnly: prefs.wifiOnlyDownloads, auto: false,
        expectedBytes: photobookSaveBytes(targets.length), freeBytes: Paths.availableDiskSpace,
      });
      if (pre.kind !== "ok") throw new Error(pre.kind === "error" ? pre.message : "今は保存できません。");
      // The license first: a refunded or not-ready photobook, or too many devices, stops here.
      const lic = await api.photobookLicense(productId, await deviceId());
      const key = await getKey(userId, true);
      if (!key) throw new Error("暗号鍵を用意できませんでした。");
      const entry: SavedBook = {
        productId, slug: detail.slug, title: detail.title, castName: detail.cast.name,
        photos: detail.photos.map(({ id, position, width, height, alt, available, spread }) => ({ id, position, width, height, alt, available, spread })),
        scenes: detail.scenes,
        status: "saving", progress: 0, bytes: 0, error: null, licenseExpiresAt: null, savedAt: Date.now(), syncedAt: Date.now(),
      };
      update(productId, null, entry);
      await ensureNoBackup("photobooks");
      const d = bookDir(userId, productId);
      if (!d.exists) d.create({ intermediates: true });
      let bytes = 0;
      for (const [i, target] of targets.entries()) {
        if (cancelled.current.has(productId)) throw new Error("cancelled");
        const f = photoFile(userId, productId, target.id);
        if (!f.exists) {
          // Tickets last 5 minutes: fetch the photobook again for fresh ones when they run out.
          if (Date.parse(detail.expiresAt) - Date.now() < TICKET_MARGIN_MS) detail = await api.photobook(productId);
          const src = detail.photos.find((p) => p.id === target.id)?.view;
          if (!src) continue; // withdrawn while saving
          const res = await fetch(src.stream.url, { headers: src.stream.headers });
          if (!res.ok) throw new Error(`写真を取得できませんでした（${res.status}）。`);
          const plain = new Uint8Array(await res.arrayBuffer());
          if (!looksLikeJpeg(plain)) throw new Error("写真の形式が正しくありません。");
          const sealed = sealPhoto(key, getRandomBytes(SEAL_NONCE_BYTES), plain, { userId, productId, photoId: target.id, size: "view" });
          await f.write(sealed);
        }
        bytes += f.size ?? 0;
        update(productId, { progress: (i + 1) / Math.max(1, targets.length), bytes });
      }
      await storeLicense(userId, productId, lic);
      update(productId, { status: "done", progress: 1, bytes, licenseExpiresAt: lic.expiresAt });
    } catch (e) {
      const isCancel = e instanceof Error && e.message === "cancelled";
      if (prev && bookDir(userId, productId).exists) {
        // An earlier complete copy stays (only missing photos were being added).
        update(productId, null, prev);
      } else {
        await deleteBook(userId, productId);
        update(productId, null);
      }
      if (!isCancel) {
        setLastError(
          e instanceof ApiError && e.status === 403 ? "この写真集を保存する権限がありません（未購入、または返金済み）。"
          : e instanceof ApiError && e.reason === "not_ready" ? "写真集を準備しています。少し待ってから、もう一度保存してください。"
          : errorMessage(e),
        );
      }
    } finally {
      running.current.delete(productId);
      cancelled.current.delete(productId);
    }
  }, [userId, net.online, net.wifi, prefs.wifiOnlyDownloads, getKey, update, storeLicense, deleteBook]);

  const remove = useCallback(async (productId: string) => {
    if (userId) await deleteBook(userId, productId);
    update(productId, null);
  }, [userId, deleteBook, update]);

  const cancel = useCallback((productId: string) => {
    cancelled.current.add(productId);
  }, []);

  const licenseState = useCallback(async (productId: string): Promise<LicenseState> => {
    if (!userId) return { ok: false, reason: "signed_out" };
    const b = booksRef.current.find((x) => x.productId === productId);
    if (!b || b.status !== "done") return { ok: false, reason: "not_saved" };
    const lic = await SecureStore.getItemAsync(licenseKey(userId, productId), secure).catch(() => null);
    if (!lic || !LICENSE_PUBLIC_KEY) return { ok: false, reason: "malformed" };
    const d = evaluatePhotobookLicense(lic, base64Decode(LICENSE_PUBLIC_KEY), {
      userId, productId, deviceId: await deviceId(), nowMs: Date.now(), highWaterMs: await highWater(),
    });
    return d.ok ? { ok: true, remainingMs: d.remainingMs } : { ok: false, reason: d.reason };
  }, [userId]);

  const photo = useCallback(async (productId: string, photoId: string) => {
    if (!userId) return null;
    const b = booksRef.current.find((x) => x.productId === productId && x.status === "done");
    if (!b?.photos.some((p) => p.id === photoId && p.available)) return null;
    const f = photoFile(userId, productId, photoId);
    if (!f.exists) return null;
    const key = await getKey(userId, false);
    if (!key) return null;
    const plain = openPhoto(key, await f.bytes(), { userId, productId, photoId, size: "view" });
    if (!plain || !looksLikeJpeg(plain)) return null;
    return `data:image/jpeg;base64,${base64Encode(plain)}`;
  }, [userId, getKey]);

  const reconcile = useCallback(async (detail: PhotobookDetail) => {
    if (!userId) return;
    const b = booksRef.current.find((x) => x.productId === detail.productId && x.status === "done");
    if (!b) return;
    // Withdrawn photos (rights / legal) leave the device too, like they leave the online viewer.
    for (const p of detail.photos) {
      if (p.available) continue;
      const f = photoFile(userId, detail.productId, p.id);
      if (f.exists) f.delete();
    }
    const known = new Set(detail.photos.map((p) => p.id));
    for (const p of b.photos) {
      if (known.has(p.id)) continue;
      const f = photoFile(userId, detail.productId, p.id);
      if (f.exists) f.delete();
    }
    update(detail.productId, {
      title: detail.title, slug: detail.slug, castName: detail.cast.name, syncedAt: Date.now(),
      photos: detail.photos.map(({ id, position, width, height, alt, available, spread }) => ({ id, position, width, height, alt, available, spread })),
      // Scenes may change after the sale (ADR-0045): keep the saved copy in step.
      scenes: detail.scenes,
    });
  }, [userId, update]);

  // While online: renew licenses that end within 3 days, and compare the photo list once a day.
  const maintain = useCallback(async () => {
    if (!userId || !net.online || !photobookOfflineSupported) return;
    for (const b of booksRef.current.filter((x) => x.status === "done")) {
      try {
        const left = b.licenseExpiresAt ? Date.parse(b.licenseExpiresAt) - Date.now() : 0;
        if (left <= RENEW_WITHIN_MS) {
          const lic = await api.photobookLicense(b.productId, await deviceId());
          await storeLicense(userId, b.productId, lic);
          update(b.productId, { licenseExpiresAt: lic.expiresAt });
        }
        if (Date.now() - b.syncedAt > SYNC_EVERY_MS) await reconcile(await api.photobook(b.productId));
      } catch (err) {
        if (!(err instanceof ApiError)) continue;
        // Refunded / revoked / account closing: the saved copy must go (T20).
        if (err.status === 403) await remove(b.productId);
        // Too many devices: keep the copy (it opens until its license ends) and say why.
        else if (err.reason === "device_limit") setLastError(errorMessage(err));
      }
    }
  }, [userId, net.online, storeLicense, update, reconcile, remove]);

  useEffect(() => {
    void maintain();
    const sub = AppState.addEventListener("change", (s) => s === "active" && void maintain());
    return () => sub.remove();
  }, [maintain]);

  const value = useMemo<PhotobookOfflineApi>(() => ({
    supported: photobookOfflineSupported,
    books,
    get: (id) => books.find((b) => b.productId === id),
    save,
    cancel,
    remove,
    licenseState,
    photo,
    reconcile,
    usedBytes: books.filter((b) => b.status === "done").reduce((s, b) => s + b.bytes, 0),
    lastError,
    clearError: () => setLastError(null),
  }), [books, save, cancel, remove, licenseState, photo, reconcile, lastError]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePhotobookOffline(): PhotobookOfflineApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("PhotobookOfflineProvider missing");
  return v;
}
