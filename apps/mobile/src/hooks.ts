import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "./api";

export interface AsyncState<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 0) return e.message;
    if (e.status === 401) return "ログインが必要です。";
    if (e.status === 404) return "見つかりませんでした。販売が終了した可能性があります。";
    if (e.status === 429) return "混み合っています。少し待ってから再試行してください。";
    if (e.reason === "device_limit") return "ダウンロードできる端末の上限（5 台）に達しています。使っていない端末のダウンロードを削除してから再試行してください。";
    if (e.reason === "stale_asset") return "音源が更新されました。もう一度ダウンロードしてください。";
    if (e.reason === "already_owned") return "すでに購入済みです。ライブラリから再生できます。";
    if (e.reason === "not_for_sale") return "現在この作品は販売していません。";
    // Server side or maintenance: nothing the person can fix, so no code in the sentence (the support id stays).
    if (e.status >= 500) return `ただいま利用できません。しばらくしてから再試行してください。${e.requestId ? `（${e.requestId}）` : ""}`;
    return `エラーが発生しました（${e.code}${e.requestId ? ` / ${e.requestId}` : ""}）。再試行してください。`;
  }
  return "エラーが発生しました。再試行してください。";
}

/** Loads once per `key` change (deps are the key, not `load`); stale responses are ignored. */
export function useAsync<T>(load: () => Promise<T>, key: unknown[]): AsyncState<T> {
  const loadRef = useRef(load);
  loadRef.current = load;
  const [state, setState] = useState<{ data: T | null; error: string | null; loading: boolean }>({ data: null, error: null, loading: true });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let alive = true;
    setState((s) => ({ ...s, loading: true, error: null }));
    loadRef.current().then(
      (data) => alive && setState({ data, error: null, loading: false }),
      (e: unknown) => alive && setState((s) => ({ data: s.data, error: errorMessage(e), loading: false })),
    );
    return () => {
      alive = false;
    };
  }, [...key, nonce]);
  return { ...state, reload: useCallback(() => setNonce((n) => n + 1), []) };
}

/** Cursor pagination for FlatList (H02, L01). Resets when `key` changes. */
export function usePaged<T>(load: (cursor: string | null) => Promise<{ items: T[]; nextCursor: string | null }>, key: unknown[]) {
  const [items, setItems] = useState<T[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const cursor = useRef<string | null>(null);
  const done = useRef(false);
  const gen = useRef(0);
  const busy = useRef(false);
  const loadRef = useRef(load);
  loadRef.current = load;

  const fetchPage = useCallback(async (reset: boolean) => {
    if (busy.current && !reset) return;
    if (!reset && done.current) return;
    const g = reset ? ++gen.current : gen.current;
    if (reset) {
      cursor.current = null;
      done.current = false;
    }
    busy.current = true;
    setLoading(true);
    setError(null);
    try {
      const page = await loadRef.current(cursor.current);
      if (g !== gen.current) return;
      cursor.current = page.nextCursor;
      done.current = page.nextCursor === null;
      setItems((prev) => (reset ? page.items : [...prev, ...page.items]));
    } catch (e) {
      if (g === gen.current) setError(errorMessage(e));
    } finally {
      if (g === gen.current) {
        busy.current = false;
        setLoading(false);
      }
    }
  }, key);

  useEffect(() => {
    void fetchPage(true);
  }, [fetchPage]);

  return {
    items,
    error,
    loading,
    loadMore: useCallback(() => void fetchPage(false), [fetchPage]),
    refresh: useCallback(() => void fetchPage(true), [fetchPage]),
  };
}
