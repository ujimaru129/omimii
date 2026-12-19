import AsyncStorage from "@react-native-async-storage/async-storage";
import { base64Decode, type Chapter, downloadPreflight, evaluateOfflineLicense } from "@mimii/domain";
import { Directory, File, Paths } from "expo-file-system";
import { secureDelete, secureGet, secureSet } from "./secure";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform } from "react-native";
import { api, ApiError } from "./api";
import { onSignOut, useAuth } from "./auth";
import { errorMessage } from "./hooks";
import { deviceId, useConnectivity, usePrefs } from "./prefs";
import { ensureNoBackup } from "./no-backup";
import { previewDeliveryUrl } from "./preview/data";
import { previewMode } from "./preview/mode";

/**
 * L03 downloads (ADR-0007). Files live in the app's private document directory, per account.
 * Each file is paired with a signed offline license (7 days, user + device + asset version) that
 * is renewed online; a refund makes renewal fail and the file is deleted (T20). Sign-out deletes
 * every file of the account (T21). Not encrypted at rest (SPEC 6 "可能なら"; decided against for now,
 * ADR-0028 / B13); the folder is excluded from device backups instead (src/no-backup.ts).
 * UNVERIFIED on devices: background behaviour, storage pressure, iCloud backup exclusion.
 */
export type DownloadStatus = "downloading" | "done" | "failed";
export interface DownloadMeta {
  trackId: string;
  title: string;
  castName: string;
  durationMs: number;
  assetVersion: number;
  /** Kept with the file so the player can jump between chapters offline (ADR-0015). */
  chapters?: Chapter[] | null;
  /** Jacket for the downloads list (shown from the image cache; a placeholder when offline). */
  artworkUrl?: string | null;
}
export interface DownloadEntry extends DownloadMeta {
  status: DownloadStatus;
  progress: number;
  bytes: number;
  error: string | null;
  licenseExpiresAt: string | null;
  createdAt: number;
}

const LICENSE_PUBLIC_KEY = process.env.EXPO_PUBLIC_LICENSE_PUBLIC_KEY ?? "";
const RENEW_WITHIN_MS = 3 * 86_400_000;
const native = Platform.OS !== "web" && !previewMode;

const indexKey = (userId: string) => `downloads.v1.${userId}`;
const licenseKey = (trackId: string) => `lic.${trackId}`;
const dir = (userId: string) => new Directory(Paths.document, "downloads", userId);
const fileFor = (userId: string, e: { trackId: string; assetVersion: number }) => new File(dir(userId), `${e.trackId}-v${e.assetVersion}.m4a`);

/** Highest trusted time seen (device clock or server time), shared by every offline license (ADR-0007). */
export async function highWater(update?: number): Promise<number> {
  const current = Number((await secureGet("lic.highwater").catch(() => null)) ?? 0);
  const next = Math.max(current, update ?? 0, Date.now());
  if (next > current && Platform.OS !== "web") await secureSet("lic.highwater", String(next));
  return next;
}

export type LicenseState = { ok: true; remainingMs: number } | { ok: false; reason: string };

interface DownloadsApi {
  entries: DownloadEntry[];
  get: (trackId: string) => DownloadEntry | undefined;
  /** Downloads the CURRENT audio version (the server decides; `meta.assetVersion` is only a hint). */
  start: (meta: DownloadMeta) => Promise<void>;
  cancel: (trackId: string) => void;
  remove: (trackId: string) => Promise<void>;
  removeAll: () => Promise<void>;
  /** Local playable source for a downloaded track whose license is valid, else null (stream instead). */
  localSource: (trackId: string) => Promise<{ uri: string } | { error: string } | null>;
  licenseState: (trackId: string) => Promise<LicenseState>;
  usedBytes: number;
  freeBytes: number | null;
  lastError: string | null;
  clearError: () => void;
}

const Ctx = createContext<DownloadsApi | null>(null);

export function DownloadsProvider({ children }: { children: ReactNode }) {
  const { userId } = useAuth();
  const { prefs } = usePrefs();
  const net = useConnectivity();
  const [entries, setEntries] = useState<DownloadEntry[]>([]);
  const [lastError, setLastError] = useState<string | null>(null);
  const tasks = useRef(new Map<string, { cancel: () => void }>());
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const persist = useCallback(
    (next: DownloadEntry[]) => {
      if (userId) void AsyncStorage.setItem(indexKey(userId), JSON.stringify(next.filter((e) => e.status === "done")));
    },
    [userId],
  );
  const update = useCallback(
    (trackId: string, patch: Partial<DownloadEntry> | null, insert?: DownloadEntry) => {
      setEntries((prev) => {
        let next: DownloadEntry[];
        if (insert) next = [...prev.filter((e) => e.trackId !== trackId), insert];
        else if (patch === null) next = prev.filter((e) => e.trackId !== trackId);
        else next = prev.map((e) => (e.trackId === trackId ? { ...e, ...patch } : e));
        persist(next);
        return next;
      });
    },
    [persist],
  );

  // Load the account's index; drop entries whose file disappeared (OS cleanup, reinstall).
  useEffect(() => {
    setEntries([]);
    if (!userId) return;
    void AsyncStorage.getItem(indexKey(userId)).then(async (raw) => {
      let list: DownloadEntry[];
      try {
        const parsed: unknown = raw ? JSON.parse(raw) : [];
        list = Array.isArray(parsed) ? (parsed as DownloadEntry[]) : [];
      } catch {
        list = []; // an unreadable index: the files are listed again when downloaded
      }
      const kept = native ? list.filter((e) => fileFor(userId, e).exists) : list;
      setEntries(kept);
      // While the app is open (unlocked): bring licenses saved by older versions to the keychain
      // setting that a locked phone can read (secure.ts).
      if (native) for (const e of kept) await secureGet(licenseKey(e.trackId)).catch(() => null);
    });
  }, [userId]);

  const deleteFiles = useCallback(async (uid: string, list: DownloadEntry[]) => {
    for (const e of list) {
      tasks.current.get(e.trackId)?.cancel();
      if (native) {
        const f = fileFor(uid, e);
        if (f.exists) f.delete();
      }
      await secureDelete(licenseKey(e.trackId)).catch(() => undefined);
    }
  }, []);

  // T21: everything of this account leaves the device on sign-out.
  useEffect(() => {
    if (!userId) return;
    return onSignOut(async () => {
      await deleteFiles(userId, entriesRef.current);
      if (native) {
        const d = dir(userId);
        if (d.exists) d.delete();
      }
      await AsyncStorage.removeItem(indexKey(userId));
      setEntries([]);
    });
  }, [userId, deleteFiles]);

  const storeLicense = useCallback(async (trackId: string, lic: { license: string; expiresAt: string; serverTime: string }) => {
    if (Platform.OS !== "web") await secureSet(licenseKey(trackId), lic.license);
    await highWater(Date.parse(lic.serverTime));
  }, []);

  /**
   * `auto` = replacing a download because a newer audio version exists (renewal said stale_asset).
   * The previous file stays playable until its license expires, and is only replaced once the new
   * version is fully downloaded; constraints (offline, Wi-Fi only) silently postpone it.
   */
  const start = useCallback(
    async (meta: DownloadMeta, opts: { auto?: boolean } = {}) => {
      const auto = opts.auto === true;
      if (!auto) setLastError(null);
      if (!userId) return;
      if (tasks.current.has(meta.trackId)) return;
      const pre = downloadPreflight({
        online: net.online, wifi: net.wifi, wifiOnly: prefs.wifiOnlyDownloads, auto,
        durationMs: meta.durationMs, freeBytes: native ? Paths.availableDiskSpace : null,
      });
      if (pre.kind === "postpone") return;
      if (pre.kind === "error") return setLastError(pre.message);
      const expected = pre.expectedBytes;
      const prev = entriesRef.current.find((e) => e.trackId === meta.trackId && e.status === "done");
      const entry: DownloadEntry = { ...meta, status: "downloading", progress: 0, bytes: 0, error: null, licenseExpiresAt: null, createdAt: Date.now() };
      update(meta.trackId, null, entry);
      // On failure or cancel, an earlier complete download comes back instead of being lost.
      const restorePrev = () => {
        if (prev) update(meta.trackId, null, prev);
        return prev != null;
      };
      // Cancellable from the start (the real download task replaces this once it exists).
      let aborted = false;
      tasks.current.set(meta.trackId, { cancel: () => (aborted = true) });
      try {
        // The ticket names the version the server serves now; the license is bound to that version.
        const ticket = await api.mediaTicket(meta.trackId, "download");
        const version = ticket.assetVersion;
        update(meta.trackId, { assetVersion: version });
        const lic = await api.mediaLicense(meta.trackId, await deviceId(), version);
        if (aborted) throw new Error("cancelled");
        if (!native) {
          // Preview / web: simulate progress so the UI states can be reviewed. No file is written.
          let cancelled = false;
          tasks.current.set(meta.trackId, { cancel: () => (cancelled = true) });
          for (let p = 0.1; p <= 1.0001; p += 0.1) {
            await new Promise((r) => setTimeout(r, 180));
            if (cancelled) throw new Error("cancelled");
            update(meta.trackId, { progress: p, bytes: Math.round(expected * p) });
          }
          await storeLicense(meta.trackId, lic);
          update(meta.trackId, { status: "done", progress: 1, bytes: expected, licenseExpiresAt: lic.expiresAt });
          return;
        }
        await ensureNoBackup("downloads");
        const d = dir(userId);
        if (!d.exists) d.create({ intermediates: true });
        const tmp = new File(d, `${meta.trackId}.part`);
        if (tmp.exists) tmp.delete();
        const task = File.createDownloadTask(ticket.stream.url, tmp, { headers: ticket.stream.headers });
        tasks.current.set(meta.trackId, { cancel: () => task.cancel() });
        const sub = task.addListener("progress", ({ bytesWritten, totalBytes }) => {
          update(meta.trackId, { progress: totalBytes > 0 ? bytesWritten / totalBytes : 0, bytes: bytesWritten });
        });
        const done = await task.downloadAsync();
        sub.remove();
        if (!done) throw new Error("cancelled");
        const final = fileFor(userId, { trackId: meta.trackId, assetVersion: version });
        if (final.exists) final.delete();
        done.move(final);
        // Only now does the new license replace the old one, and the old version's file go away.
        await storeLicense(meta.trackId, lic);
        if (prev && prev.assetVersion !== version) {
          const old = fileFor(userId, prev);
          if (old.exists) old.delete();
        }
        update(meta.trackId, { status: "done", progress: 1, bytes: final.size ?? expected, licenseExpiresAt: lic.expiresAt });
      } catch (e) {
        if (e instanceof Error && e.message === "cancelled") {
          restorePrev();
          return;
        }
        if (restorePrev()) {
          if (!auto) setLastError(`${errorMessage(e)}（以前にダウンロードした版は、期限まで再生できます）`);
        } else {
          update(meta.trackId, { status: "failed", error: errorMessage(e) });
        }
      } finally {
        tasks.current.delete(meta.trackId);
      }
    },
    [userId, net.online, net.wifi, prefs.wifiOnlyDownloads, update, storeLicense],
  );

  const remove = useCallback(
    async (trackId: string) => {
      const e = entriesRef.current.find((x) => x.trackId === trackId);
      if (userId && e) await deleteFiles(userId, [e]);
      update(trackId, null);
    },
    [userId, deleteFiles, update],
  );

  const cancel = useCallback((trackId: string) => {
    tasks.current.get(trackId)?.cancel();
    tasks.current.delete(trackId);
    update(trackId, null);
  }, [update]);

  const licenseState = useCallback(async (trackId: string): Promise<LicenseState> => {
    if (!userId) return { ok: false, reason: "signed_out" };
    const e = entriesRef.current.find((x) => x.trackId === trackId);
    if (!e || e.status !== "done") return { ok: false, reason: "not_downloaded" };
    if (!native) {
      const left = e.licenseExpiresAt ? Date.parse(e.licenseExpiresAt) - Date.now() : 0;
      return left > 0 ? { ok: true, remainingMs: left } : { ok: false, reason: "expired" };
    }
    const lic = await secureGet(licenseKey(trackId));
    if (!lic || !LICENSE_PUBLIC_KEY) return { ok: false, reason: "malformed" };
    const d = evaluateOfflineLicense(lic, base64Decode(LICENSE_PUBLIC_KEY), {
      userId, deviceId: await deviceId(), nowMs: Date.now(), highWaterMs: await highWater(), trackId,
    });
    return d.ok ? { ok: true, remainingMs: d.remainingMs } : { ok: false, reason: d.reason };
  }, [userId]);

  const localSource = useCallback(async (trackId: string) => {
    const e = entriesRef.current.find((x) => x.trackId === trackId && x.status === "done");
    if (!e || !userId) return null;
    const l = await licenseState(trackId);
    if (!l.ok) {
      return net.online ? null : { error: l.reason === "clock_rollback" ? "端末の時刻を確認してください。" : "オフライン再生の期限が切れています。オンラインで開くと更新されます。" };
    }
    if (!native) {
      const url = await previewDeliveryUrl(trackId);
      return url ? { uri: url } : null;
    }
    return { uri: fileFor(userId, e).uri };
  }, [userId, licenseState, net.online]);

  // Renew licenses that expire soon while online; a refunded track fails renewal and is deleted (T20).
  const renew = useCallback(async () => {
    if (!userId || !net.online) return;
    for (const e of entriesRef.current.filter((x) => x.status === "done")) {
      const left = e.licenseExpiresAt ? Date.parse(e.licenseExpiresAt) - Date.now() : 0;
      if (left > RENEW_WITHIN_MS) continue;
      try {
        const lic = await api.mediaLicense(e.trackId, await deviceId(), e.assetVersion);
        await storeLicense(e.trackId, lic);
        update(e.trackId, { licenseExpiresAt: lic.expiresAt });
      } catch (err) {
        if (!(err instanceof ApiError)) continue;
        // Refunded or playback stopped: the file must not stay playable (T20).
        if (err.status === 403) await remove(e.trackId);
        // A corrected audio version was published: fetch it; the old file plays until it expires.
        else if (err.reason === "stale_asset") void start(e, { auto: true });
        // Too many devices: keep the file (it plays until its license expires) and say why.
        else if (err.reason === "device_limit") setLastError(errorMessage(err));
      }
    }
  }, [userId, net.online, storeLicense, update, remove, start]);

  useEffect(() => {
    void renew();
    const sub = AppState.addEventListener("change", (s) => s === "active" && void renew());
    return () => sub.remove();
  }, [renew]);

  const value = useMemo<DownloadsApi>(() => ({
    entries,
    get: (id) => entries.find((e) => e.trackId === id),
    start,
    cancel,
    remove,
    removeAll: async () => {
      for (const e of entriesRef.current) await remove(e.trackId);
    },
    localSource,
    licenseState,
    usedBytes: entries.filter((e) => e.status === "done").reduce((s, e) => s + e.bytes, 0),
    freeBytes: native ? Paths.availableDiskSpace : null,
    lastError,
    clearError: () => setLastError(null),
  }), [entries, start, cancel, remove, localSource, licenseState, lastError]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDownloads(): DownloadsApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("DownloadsProvider missing");
  return v;
}
