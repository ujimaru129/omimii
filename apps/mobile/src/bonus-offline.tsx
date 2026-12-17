import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  base64Decode, type BonusItem, type BonusLicenseResponse, type BonusListResponse, bonusKeptOffline, downloadPreflight, evaluateBonusLicense,
  evaluatePrizeLicense, type ShopPrizeListResponse,
} from "@mimii/domain";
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
 * 購入特典のオフライン再生 (ADR-0027). The voice and video bonuses of a product the user owns can be
 * kept in the app's private storage, chosen one by one, and played without a connection while the
 * product's signed license is valid (7 days, user + device + product, renewed online; the same rules
 * as audio downloads ADR-0007 and photobooks ADR-0026). A refund makes renewal fail with 403 and every
 * saved bonus of the product is deleted; a bonus blocked later is deleted when the list is next read
 * online (at least once a day); sign-out deletes everything of the account.
 * Files are stored like audio downloads (not encrypted at rest, ADR-0007 / ADR-0028): video can be
 * several GB and must be played from a file. The folder is excluded from device backups
 * (src/no-backup.ts). Nothing is offered to Photos or the Files app.
 * Native only; the web and the preview mode show no save button.
 * Voice / video prizes won in a lottery (ADR-0031 §6, B43) are kept the same way: the group is the
 * lottery (shop item) instead of the product, with its own license (K1, renewed with
 * POST /v1/shop/items/:id/prizes/license) and the prize list (GET /v1/shop/prizes) as the online list.
 * UNVERIFIED on devices (verification.md C37, C41): large video downloads, playback from the file, backups.
 */
export type BonusSaveStatus = "saving" | "done" | "failed";
/** What a saved file belongs to: a product's purchase bonuses, or the prizes won in a lottery. */
export type BonusSource = "product" | "lottery";
export interface BonusGroup {
  /** Product id, or the lottery's shop item id. */
  productId: string;
  title: string;
  source?: BonusSource;
}
export interface SavedBonus {
  bonusId: string;
  /** Product id, or the lottery's shop item id (source "lottery"). */
  productId: string;
  productTitle: string;
  /** Missing in entries saved before lottery prizes could be kept: "product". */
  source?: BonusSource;
  kind: "audio" | "video";
  title: string;
  description: string;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  status: BonusSaveStatus;
  progress: number;
  bytes: number;
  error: string | null;
  licenseExpiresAt: string | null;
  savedAt: number;
  /** Last time the product's bonus list was compared with the server (blocked → file deleted). */
  syncedAt: number;
}

export const bonusOfflineSupported = Platform.OS !== "web" && !previewMode;
const LICENSE_PUBLIC_KEY = process.env.EXPO_PUBLIC_LICENSE_PUBLIC_KEY ?? "";
const RENEW_WITHIN_MS = 3 * 86_400_000;
const SYNC_EVERY_MS = 86_400_000;

export const sourceOf = (e: { source?: BonusSource }): BonusSource => e.source ?? "product";
const indexKey = (userId: string) => `bonuses-offline.v1.${userId}`;
const licenseKey = (userId: string, id: string, source: BonusSource) => `${source === "lottery" ? "kjlic" : "bnlic"}.${userId}.${id}`;
const rootDir = (userId: string) => new Directory(Paths.document, "bonuses", userId);
const productDir = (userId: string, g: { productId: string; source?: BonusSource }) =>
  new Directory(rootDir(userId), sourceOf(g) === "lottery" ? `k-${g.productId}` : g.productId);
const fileFor = (userId: string, b: { productId: string; source?: BonusSource; bonusId: string; kind: "audio" | "video" }) =>
  new File(productDir(userId, b), `${b.bonusId}.${b.kind === "audio" ? "m4a" : "mp4"}`);
const sameGroup = (e: SavedBonus, id: string, source: BonusSource) => e.productId === id && sourceOf(e) === source;

interface BonusOfflineApi {
  supported: boolean;
  entries: SavedBonus[];
  get: (bonusId: string) => SavedBonus | undefined;
  /** Keeps one voice / video bonus or prize on this device (asks the server for the group's license first). */
  save: (group: BonusGroup, item: BonusItem) => Promise<void>;
  cancel: (bonusId: string) => void;
  remove: (bonusId: string) => Promise<void>;
  /** Every saved bonus of the product (or prize of the lottery), and its license. */
  removeProduct: (productId: string, source?: BonusSource) => Promise<void>;
  licenseState: (productId: string, source?: BonusSource) => Promise<LicenseState>;
  /** The local file while the product's license is valid; else null (stream) or why it cannot play offline. */
  localSource: (bonusId: string) => Promise<{ uri: string } | { error: string } | null>;
  /** The screen read the list online: blocked or removed bonuses leave the device, titles follow. */
  reconcile: (list: BonusListResponse) => Promise<void>;
  /** The same for lottery prizes: refunded, blocked or gone prizes leave the device. */
  reconcilePrizes: (list: ShopPrizeListResponse) => Promise<void>;
  usedBytes: number;
  lastError: string | null;
  clearError: () => void;
}

const Ctx = createContext<BonusOfflineApi | null>(null);

export function BonusOfflineProvider({ children }: { children: ReactNode }) {
  const { userId } = useAuth();
  const { prefs } = usePrefs();
  const net = useConnectivity();
  const [entries, setEntries] = useState<SavedBonus[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const tasks = useRef(new Map<string, { cancel: () => void }>());

  const persist = useCallback((next: SavedBonus[]) => {
    if (userId) void AsyncStorage.setItem(indexKey(userId), JSON.stringify(next.filter((e) => e.status === "done")));
  }, [userId]);
  const update = useCallback((bonusId: string, patch: Partial<SavedBonus> | null, insert?: SavedBonus) => {
    setEntries((prev) => {
      let next: SavedBonus[];
      if (insert) next = [...prev.filter((e) => e.bonusId !== bonusId), insert];
      else if (patch === null) next = prev.filter((e) => e.bonusId !== bonusId);
      else next = prev.map((e) => (e.bonusId === bonusId ? { ...e, ...patch } : e));
      entriesRef.current = next;
      persist(next);
      return next;
    });
  }, [persist]);
  /** Same patch for every saved bonus of a product or lottery (license expiry, title, sync time). */
  const updateProduct = useCallback((productId: string, source: BonusSource, patch: Partial<SavedBonus>) => {
    setEntries((prev) => {
      const next = prev.map((e) => (sameGroup(e, productId, source) ? { ...e, ...patch } : e));
      entriesRef.current = next;
      persist(next);
      return next;
    });
  }, [persist]);

  // Load the account's index; a file removed by the OS (or a reinstall) means it is no longer saved.
  useEffect(() => {
    setEntries([]);
    if (!userId || !bonusOfflineSupported) return;
    void AsyncStorage.getItem(indexKey(userId)).then((raw) => {
      const list = raw ? (JSON.parse(raw) as SavedBonus[]) : [];
      setEntries(list.filter((e) => fileFor(userId, e).exists));
    });
  }, [userId]);

  const deleteFile = useCallback((uid: string, e: SavedBonus) => {
    tasks.current.get(e.bonusId)?.cancel();
    const f = fileFor(uid, e);
    if (f.exists) f.delete();
    const part = new File(productDir(uid, e), `${e.bonusId}.part`);
    if (part.exists) part.delete();
  }, []);
  const dropLicense = useCallback(async (uid: string, productId: string, source: BonusSource) => {
    await SecureStore.deleteItemAsync(licenseKey(uid, productId, source)).catch(() => undefined);
  }, []);

  // Sign-out: files, licenses and the index of this account leave the device (T21).
  useEffect(() => {
    if (!userId || !bonusOfflineSupported) return;
    return onSignOut(async () => {
      for (const e of entriesRef.current) {
        deleteFile(userId, e);
        await dropLicense(userId, e.productId, sourceOf(e));
      }
      const d = rootDir(userId);
      if (d.exists) d.delete();
      await AsyncStorage.removeItem(indexKey(userId));
      setEntries([]);
    });
  }, [userId, deleteFile, dropLicense]);

  const storeLicense = useCallback(async (uid: string, productId: string, source: BonusSource, lic: BonusLicenseResponse) => {
    await SecureStore.setItemAsync(licenseKey(uid, productId, source), lic.license);
    await highWater(Date.parse(lic.serverTime));
  }, []);

  const remove = useCallback(async (bonusId: string) => {
    const e = entriesRef.current.find((x) => x.bonusId === bonusId);
    if (!userId || !e) return;
    deleteFile(userId, e);
    update(bonusId, null);
    // The last bonus of the group: its license goes too (it no longer counts this device).
    const source = sourceOf(e);
    if (!entriesRef.current.some((x) => sameGroup(x, e.productId, source))) await dropLicense(userId, e.productId, source);
  }, [userId, deleteFile, update, dropLicense]);

  const removeProduct = useCallback(async (productId: string, source: BonusSource = "product") => {
    if (!userId) return;
    for (const e of entriesRef.current.filter((x) => sameGroup(x, productId, source))) {
      deleteFile(userId, e);
      update(e.bonusId, null);
    }
    const d = productDir(userId, { productId, source });
    if (d.exists) d.delete();
    await dropLicense(userId, productId, source);
  }, [userId, deleteFile, update, dropLicense]);

  /** The group's license from the server: the product's bonuses, or the prizes won in the lottery. */
  const fetchLicense = useCallback(async (productId: string, source: BonusSource) =>
    source === "lottery" ? api.prizeLicense(productId, await deviceId()) : api.bonusLicense(productId, await deviceId()), []);

  const save = useCallback(async (group: BonusGroup, item: BonusItem) => {
    setLastError(null);
    if (!userId || !bonusOfflineSupported || tasks.current.has(item.id)) return;
    if (!bonusKeptOffline(item) || (item.kind !== "audio" && item.kind !== "video")) return;
    const kind = item.kind;
    const source = sourceOf(group);
    let aborted = false;
    tasks.current.set(item.id, { cancel: () => (aborted = true) });
    const entry: SavedBonus = {
      bonusId: item.id, productId: group.productId, productTitle: group.title, source, kind, title: item.title, description: item.description,
      durationMs: item.durationMs, width: item.width, height: item.height,
      status: "saving", progress: 0, bytes: 0, error: null, licenseExpiresAt: null, savedAt: Date.now(), syncedAt: Date.now(),
    };
    try {
      const pre = downloadPreflight({
        online: net.online, wifi: net.wifi, wifiOnly: prefs.wifiOnlyDownloads, auto: false,
        expectedBytes: item.bytes ?? 0, freeBytes: Paths.availableDiskSpace,
      });
      if (pre.kind !== "ok") throw new Error(pre.kind === "error" ? pre.message : "今は保存できません。");
      update(item.id, null, entry);
      // The license first: a refunded order or too many devices stops here, before any download.
      const lic = await fetchLicense(group.productId, source);
      // A fresh ticket (the screen's may be close to its 15 minutes).
      const fresh = source === "lottery"
        ? (await api.shopPrizes()).prizes.find((p) => p.item.id === group.productId && p.bonus.id === item.id)?.bonus
        : (await api.bonuses(group.productId)).items.find((b) => b.id === item.id);
      if (!fresh?.media || !bonusKeptOffline(fresh)) throw new Error("この特典は保存できません（配信を終了した可能性があります）。");
      if (aborted) throw new Error("cancelled");
      await ensureNoBackup("bonuses");
      const d = productDir(userId, entry);
      if (!d.exists) d.create({ intermediates: true });
      const tmp = new File(d, `${item.id}.part`);
      if (tmp.exists) tmp.delete();
      const task = File.createDownloadTask(fresh.media.stream.url, tmp, { headers: fresh.media.stream.headers });
      tasks.current.set(item.id, { cancel: () => task.cancel() });
      const sub = task.addListener("progress", ({ bytesWritten, totalBytes }) => {
        update(item.id, { progress: totalBytes > 0 ? bytesWritten / totalBytes : 0, bytes: bytesWritten });
      });
      const done = await task.downloadAsync();
      sub.remove();
      if (!done) throw new Error("cancelled");
      // The Worker answers errors with a small body: a short file is not the bonus.
      if (fresh.bytes && (done.size ?? 0) < fresh.bytes) {
        done.delete();
        throw new Error("ファイルを最後まで取得できませんでした。");
      }
      const final = fileFor(userId, entry);
      if (final.exists) final.delete();
      done.move(final);
      await storeLicense(userId, group.productId, source, lic);
      update(item.id, { status: "done", progress: 1, bytes: final.size ?? fresh.bytes ?? 0, licenseExpiresAt: lic.expiresAt });
      updateProduct(group.productId, source, { licenseExpiresAt: lic.expiresAt, productTitle: group.title });
    } catch (e) {
      deleteFile(userId, entry);
      update(item.id, null);
      if (!entriesRef.current.some((x) => sameGroup(x, group.productId, source) && x.status === "done")) await dropLicense(userId, group.productId, source);
      if (!(e instanceof Error && e.message === "cancelled")) {
        setLastError(
          e instanceof ApiError && e.status === 403
            ? source === "lottery" ? "この景品を保存する権限がありません（返金済みなど）。" : "この特典を保存する権限がありません（未購入、または返金済み）。"
          : e instanceof ApiError && e.reason === "not_ready" ? "保存できる特典がありません（配信を終了した可能性があります）。"
          : errorMessage(e),
        );
      }
    } finally {
      tasks.current.delete(item.id);
    }
  }, [userId, net.online, net.wifi, prefs.wifiOnlyDownloads, update, updateProduct, storeLicense, deleteFile, dropLicense, fetchLicense]);

  const cancel = useCallback((bonusId: string) => {
    tasks.current.get(bonusId)?.cancel();
  }, []);

  const licenseState = useCallback(async (productId: string, source: BonusSource = "product"): Promise<LicenseState> => {
    if (!userId) return { ok: false, reason: "signed_out" };
    if (!entriesRef.current.some((x) => sameGroup(x, productId, source) && x.status === "done")) return { ok: false, reason: "not_saved" };
    const lic = await SecureStore.getItemAsync(licenseKey(userId, productId, source)).catch(() => null);
    if (!lic || !LICENSE_PUBLIC_KEY) return { ok: false, reason: "malformed" };
    const ctx = { userId, deviceId: await deviceId(), nowMs: Date.now(), highWaterMs: await highWater() };
    const pk = base64Decode(LICENSE_PUBLIC_KEY);
    const d = source === "lottery" ? evaluatePrizeLicense(lic, pk, { ...ctx, itemId: productId }) : evaluateBonusLicense(lic, pk, { ...ctx, productId });
    return d.ok ? { ok: true, remainingMs: d.remainingMs } : { ok: false, reason: d.reason };
  }, [userId]);

  const localSource = useCallback(async (bonusId: string) => {
    const e = entriesRef.current.find((x) => x.bonusId === bonusId && x.status === "done");
    if (!e || !userId) return null;
    const l = await licenseState(e.productId, sourceOf(e));
    if (!l.ok) {
      return net.online ? null : { error: l.reason === "clock_rollback" ? "端末の時刻を確認してください。" : "オフライン再生の期限が切れています。オンラインで開くと更新されます。" };
    }
    const f = fileFor(userId, e);
    return f.exists ? { uri: f.uri } : null;
  }, [userId, licenseState, net.online]);

  const reconcile = useCallback(async (list: BonusListResponse) => {
    if (!userId) return;
    const saved = entriesRef.current.filter((x) => sameGroup(x, list.productId, "product") && x.status === "done");
    if (!saved.length) return;
    const byId = new Map(list.items.map((b) => [b.id, b]));
    for (const e of saved) {
      const b = byId.get(e.bonusId);
      // Blocked (rights / legal) or gone: it leaves the device as it leaves the online list.
      if (!b || !bonusKeptOffline(b)) {
        deleteFile(userId, e);
        update(e.bonusId, null);
      } else {
        update(e.bonusId, { title: b.title, description: b.description });
      }
    }
    if (!entriesRef.current.some((x) => sameGroup(x, list.productId, "product"))) await dropLicense(userId, list.productId, "product");
    else updateProduct(list.productId, "product", { productTitle: list.title, syncedAt: Date.now() });
  }, [userId, deleteFile, update, updateProduct, dropLicense]);

  const reconcilePrizes = useCallback(async (list: ShopPrizeListResponse) => {
    if (!userId) return;
    const saved = entriesRef.current.filter((x) => sourceOf(x) === "lottery" && x.status === "done");
    if (!saved.length) return;
    const byKey = new Map(list.prizes.map((p) => [`${p.item.id}/${p.bonus.id}`, p]));
    for (const e of saved) {
      const p = byKey.get(`${e.productId}/${e.bonusId}`);
      // Refunded, blocked or gone: it leaves the device as it leaves the online list.
      if (!p || !bonusKeptOffline(p.bonus)) {
        deleteFile(userId, e);
        update(e.bonusId, null);
      } else {
        update(e.bonusId, { title: p.bonus.title, description: p.bonus.description });
      }
    }
    for (const id of new Set(saved.map((e) => e.productId))) {
      if (!entriesRef.current.some((x) => sameGroup(x, id, "lottery"))) await dropLicense(userId, id, "lottery");
      else {
        const title = list.prizes.find((p) => p.item.id === id)?.item.title;
        updateProduct(id, "lottery", { ...(title ? { productTitle: title } : {}), syncedAt: Date.now() });
      }
    }
  }, [userId, deleteFile, update, updateProduct, dropLicense]);

  // While online: renew licenses that end within 3 days, and compare the list once a day.
  const maintain = useCallback(async () => {
    if (!userId || !net.online || !bonusOfflineSupported) return;
    const groups = new Map<string, { productId: string; source: BonusSource }>();
    for (const x of entriesRef.current) if (x.status === "done") groups.set(`${sourceOf(x)}/${x.productId}`, { productId: x.productId, source: sourceOf(x) });
    let prizesSynced = false;
    for (const { productId, source } of groups.values()) {
      const first = entriesRef.current.find((x) => sameGroup(x, productId, source) && x.status === "done");
      if (!first) continue;
      try {
        if (Date.now() - first.syncedAt > SYNC_EVERY_MS) {
          if (source === "product") await reconcile(await api.bonuses(productId));
          else if (!prizesSynced) {
            prizesSynced = true;
            await reconcilePrizes(await api.shopPrizes());
          }
        }
        if (!entriesRef.current.some((x) => sameGroup(x, productId, source))) continue;
        const left = first.licenseExpiresAt ? Date.parse(first.licenseExpiresAt) - Date.now() : 0;
        if (left <= RENEW_WITHIN_MS) {
          const lic = await fetchLicense(productId, source);
          await storeLicense(userId, productId, source, lic);
          updateProduct(productId, source, { licenseExpiresAt: lic.expiresAt });
        }
      } catch (err) {
        if (!(err instanceof ApiError)) continue;
        // Refunded / revoked / account closing, or nothing left to keep (every one blocked): delete (T20).
        if (err.status === 403 || err.reason === "not_ready") await removeProduct(productId, source);
        // The feature was switched off: nothing can be renewed; files play until the license ends.
        // Too many devices: keep the files (they play until the license ends) and say why.
        else if (err.reason === "device_limit") setLastError(errorMessage(err));
      }
    }
  }, [userId, net.online, reconcile, reconcilePrizes, fetchLicense, storeLicense, updateProduct, removeProduct]);

  useEffect(() => {
    void maintain();
    const sub = AppState.addEventListener("change", (s) => s === "active" && void maintain());
    return () => sub.remove();
  }, [maintain]);

  const value = useMemo<BonusOfflineApi>(() => ({
    supported: bonusOfflineSupported,
    entries,
    get: (id) => entries.find((e) => e.bonusId === id),
    save,
    cancel,
    remove,
    removeProduct,
    licenseState,
    localSource,
    reconcile,
    reconcilePrizes,
    usedBytes: entries.filter((e) => e.status === "done").reduce((s, e) => s + e.bytes, 0),
    lastError,
    clearError: () => setLastError(null),
  }), [entries, save, cancel, remove, removeProduct, licenseState, localSource, reconcile, reconcilePrizes, lastError]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBonusOffline(): BonusOfflineApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("BonusOfflineProvider missing");
  return v;
}
