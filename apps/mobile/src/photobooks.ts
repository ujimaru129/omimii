import type { PhotobookSummary } from "@mimii/domain";
import { useCallback, useState } from "react";
import { api, ApiError } from "./api";
import { errorMessage } from "./hooks";

/**
 * PREMIUM photobooks (Phase2 P2-5, ADR-0018). `enabled` is decided by the server: 404
 * `feature_disabled` (FEATURE_PHOTOBOOK_VIEWER off) hides every entry point. Online only: the list
 * and the photos are never stored on the device. Callers reload on focus.
 */
export function usePhotobooks(signedIn: boolean) {
  const [items, setItems] = useState<PhotobookSummary[]>([]);
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const reload = useCallback(async () => {
    if (!signedIn) { setItems([]); setEnabled(false); return; }
    setLoading(true);
    try {
      const r = await api.photobooks();
      setItems(r.items);
      setEnabled(true);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) { setEnabled(false); setItems([]); }
      else setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, [signedIn]);
  return { items, enabled, error, loading, reload };
}
