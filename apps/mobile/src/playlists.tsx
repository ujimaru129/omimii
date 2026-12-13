import AsyncStorage from "@react-native-async-storage/async-storage";
import { PLAYLIST_MAX, type PlaylistDetail, type PlaylistSummary } from "@mimii/domain";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { onSignOut, useAuth } from "./auth";
import { errorMessage } from "./hooks";

/**
 * Playlists (Phase2 P2-2, ADR-0016). Shared by the library tab and the playlist screens.
 * - `enabled` is decided by the server: 404 `feature_disabled` hides every entry point (FEATURE_PLAYLISTS).
 * - The last list and each opened playlist are kept per account on the device, so a playlist of
 *   downloaded tracks can still be played offline. Editing needs a connection (the server checks grants).
 *   The cache holds only names, order and track metadata (no media URL, no license); it is removed on
 *   sign-out together with downloads.
 */
interface Cache {
  list: PlaylistSummary[];
  details: Record<string, PlaylistDetail>;
}

interface PlaylistsApi {
  enabled: boolean | null;
  items: PlaylistSummary[];
  loading: boolean;
  error: string | null;
  /** True when `items` come from the device because the server could not be reached. */
  stale: boolean;
  reload: () => Promise<void>;
  /** Latest detail from the server, or the cached copy when offline (`stale`). */
  load: (id: string) => Promise<{ detail: PlaylistDetail; stale: boolean }>;
  /** Stores a detail the screens received from a write. */
  remember: (d: PlaylistDetail) => void;
  forget: (id: string) => void;
}

const Ctx = createContext<PlaylistsApi | null>(null);
const cacheKey = (userId: string) => `playlists.v1.${userId}`;
const offline = (e: unknown) => e instanceof ApiError && e.status === 0;

export function playlistError(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.reason === "version_conflict") return "別の端末で変更されていたため、最新の内容を読み込みました。もう一度操作してください。";
    if (e.reason === "playlist_limit") return `プレイリストは ${PLAYLIST_MAX} 個まで、1 つに 200 本まで作れます。`;
    if (e.status === 403) return "購入していない作品や、返金済みの作品は追加できません。";
    if (e.status === 404) return "プレイリストが見つかりません。削除された可能性があります。";
    if (e.status === 400) return "名前は 1〜40 文字で入力してください。";
  }
  return errorMessage(e);
}

export function PlaylistsProvider({ children }: { children: ReactNode }) {
  const { userId } = useAuth();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [items, setItems] = useState<PlaylistSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const cache = useRef<Cache>({ list: [], details: {} });
  // The account the in-memory cache belongs to. Cleared at sign-out before the disk copy is removed,
  // so a request that finishes later cannot write the previous account's playlists back (T21).
  const owner = useRef<string | null>(null);

  const persist = useCallback(() => {
    if (userId && owner.current === userId) void AsyncStorage.setItem(cacheKey(userId), JSON.stringify(cache.current)).catch(() => undefined);
  }, [userId]);

  useEffect(() => {
    cache.current = { list: [], details: {} };
    owner.current = userId ?? null;
    setItems([]);
    setEnabled(null);
    if (!userId) return;
    void AsyncStorage.getItem(cacheKey(userId)).then((raw) => {
      if (!raw || owner.current !== userId) return;
      try {
        const c = JSON.parse(raw) as Cache;
        cache.current = c;
        setItems((cur) => (cur.length ? cur : c.list));
      } catch {
        // A broken cache is dropped; the server copy replaces it on the next load.
      }
    });
  }, [userId]);

  useEffect(
    () =>
      onSignOut(async () => {
        owner.current = null;
        cache.current = { list: [], details: {} };
        if (userId) await AsyncStorage.removeItem(cacheKey(userId)).catch(() => undefined);
      }),
    [userId],
  );

  const reload = useCallback(async () => {
    if (!userId) return;
    setLoading(true);
    try {
      const r = await api.playlists();
      if (owner.current !== userId) return;
      cache.current = { list: r.items, details: Object.fromEntries(Object.entries(cache.current.details).filter(([id]) => r.items.some((p) => p.id === id))) };
      persist();
      setItems(r.items);
      setEnabled(true);
      setStale(false);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.reason === "feature_disabled") {
        setEnabled(false);
      } else if (offline(e) && cache.current.list.length) {
        setItems(cache.current.list);
        setEnabled(true);
        setStale(true);
      } else {
        setError(playlistError(e));
      }
    } finally {
      setLoading(false);
    }
  }, [userId, persist]);

  useEffect(() => {
    if (userId) void reload();
  }, [userId, reload]);

  const remember = useCallback(
    (d: PlaylistDetail) => {
      const { items: _items, ...summary } = d;
      cache.current = {
        list: [summary, ...cache.current.list.filter((p) => p.id !== d.id)],
        details: { ...cache.current.details, [d.id]: d },
      };
      persist();
      setItems((cur) => [summary, ...cur.filter((p) => p.id !== d.id)]);
    },
    [persist],
  );

  const forget = useCallback(
    (id: string) => {
      const { [id]: _gone, ...rest } = cache.current.details;
      cache.current = { list: cache.current.list.filter((p) => p.id !== id), details: rest };
      persist();
      setItems((cur) => cur.filter((p) => p.id !== id));
    },
    [persist],
  );

  const load = useCallback(
    async (id: string) => {
      try {
        const d = await api.playlist(id);
        cache.current = { ...cache.current, details: { ...cache.current.details, [id]: d } };
        persist();
        return { detail: d, stale: false };
      } catch (e) {
        const hit = cache.current.details[id];
        if (offline(e) && hit) return { detail: hit, stale: true };
        throw e;
      }
    },
    [persist],
  );

  const value = useMemo(
    () => ({ enabled, items, loading, error, stale, reload, load, remember, forget }),
    [enabled, items, loading, error, stale, reload, load, remember, forget],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePlaylists(): PlaylistsApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("PlaylistsProvider missing");
  return v;
}
