"use client";
import { type LibraryItem, type PhotobookDetail, type PhotobookPhoto, type SceneBookResponse, sceneAt } from "@mimii/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Art } from "../components";
import { api, ApiError } from "./api";
import { useTicketedImages } from "./Photobooks";
import { usePreparingPoll } from "./poll";

/** How long the old photo stays under the new one while it fades in (the CSS animation is 400ms). */
const FADE_MS = 450;
/** A horizontal move this long (px), and longer than the vertical one, turns the photo (as in the viewer). */
const SWIPE_PX = 40;

/**
 * Finds the 写真集＋ボイス work (ADR-0045) whose scenes cover the playing track: the server names it
 * (/v1/photobooks/scene-book), so only that book is opened. Answers are kept for the page's lifetime.
 * With the photobook viewer off (404) nothing is shown.
 */
function useSceneBook(item: LibraryItem | null) {
  const trackId = item?.trackId ?? null;
  const which = useRef(new Map<string, string | null>());
  const details = useRef(new Map<string, PhotobookDetail | null>());
  const [book, setBook] = useState<PhotobookDetail | null>(null);
  const bookId = useRef<string | null>(null);

  const open = useCallback(async (productId: string): Promise<PhotobookDetail | null> => {
    try {
      const d = await api<PhotobookDetail>("GET", `/v1/photobooks/${encodeURIComponent(productId)}`);
      details.current.set(productId, d);
      return d;
    } catch (e) {
      // 403: no longer owned (refund). Other failures: not cached, asked again with the next track.
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) details.current.set(productId, null);
      return null;
    }
  }, []);

  useEffect(() => {
    setBook((b) => (b && trackId && b.scenes.some((s) => s.trackId === trackId) ? b : null));
    if (!trackId) return;
    let live = true;
    void (async () => {
      let id = which.current.get(trackId);
      if (id === undefined) {
        try {
          id = (await api<SceneBookResponse>("GET", `/v1/photobooks/scene-book?trackId=${encodeURIComponent(trackId)}`)).productId;
          which.current.set(trackId, id);
        } catch (e) {
          // 404: the viewer is off. Other failures are asked again with the next track.
          id = null;
          if (e instanceof ApiError && e.status === 404) which.current.set(trackId, null);
        }
      }
      const d = id ? (details.current.has(id) ? details.current.get(id) ?? null : await open(id)) : null;
      if (!live) return;
      const hit = d && d.scenes.some((s) => s.trackId === trackId) ? d : null;
      bookId.current = hit?.productId ?? null;
      setBook(hit);
    })();
    return () => { live = false; };
  }, [trackId, open]);

  /** New tickets (or the copies once they are ready): asks the API for the current book again. */
  const refresh = useCallback(async () => {
    const id = bookId.current;
    if (!id) return null;
    const d = await open(id);
    if (bookId.current === id) setBook(d);
    return d;
  }, [open]);
  return { book, refresh };
}

type Layer = { n: number; key: string; url: string | null; alt: string; cover: boolean };
let layerSeq = 0;

/**
 * W02 ライブラリ: the photo of the current scene while a 写真集＋ボイス track plays (ADR-0045). The photo
 * changes with a 400ms crossfade (none with reduced motion). The buyer can also browse the work's photos
 * with ‹ › or a swipe; from then on the scenes are not followed until 「シーンに合わせる」. Before the first
 * scene the work's cover is shown. Tracks without scenes show nothing here.
 */
export function ScenePhotos({ item, timeSec }: { item: LibraryItem | null; timeSec: number }) {
  const { book, refresh } = useSceneBook(item);
  const trackId = item?.trackId ?? null;
  const scenes = useMemo(() => (book && trackId ? book.scenes.filter((s) => s.trackId === trackId).sort((a, b) => a.startMs - b.startMs) : []), [book, trackId]);
  const photos = useMemo(() => (book?.photos ?? []).filter((p) => p.available), [book]);
  const [manual, setManual] = useState<number | null>(null);
  useEffect(() => setManual(null), [trackId]);
  usePreparingPoll(book?.status === "preparing", book, refresh);
  const images = useTicketedImages(refresh);

  const posMs = timeSec * 1000;
  const autoId = sceneAt(scenes, posMs);
  const nextId = scenes.find((s) => s.startMs > posMs)?.photoId ?? null;
  const autoIndex = autoId ? photos.findIndex((p) => p.id === autoId) : -1;
  const shownIndex = manual ?? autoIndex;
  const shown: PhotobookPhoto | null = shownIndex >= 0 ? photos[shownIndex] ?? null : null;

  // The shown photo first, then the next scene's (so the change is instant) and the neighbours when browsing.
  useEffect(() => {
    if (!book) return;
    const want = [shown, nextId ? photos.find((p) => p.id === nextId) : undefined, ...(manual != null ? [photos[manual - 1], photos[manual + 1]] : [])]
      .filter((p): p is PhotobookPhoto => !!p?.view);
    images.prune(new Set(want.map((p) => `${p.id}:view`)));
    void (async () => {
      for (const p of want) {
        await images.load(`${p.id}:view`, (d) => d.photos.find((x) => x.id === p.id)?.view ?? null, p.view as NonNullable<PhotobookPhoto["view"]>, book.expiresAt)
          .then(() => setBroken((b) => (b.has(p.id) ? new Set([...b].filter((x) => x !== p.id)) : b)))
          .catch(() => { if (p.id === shown?.id) setBroken((b) => new Set(b).add(p.id)); });
      }
    })();
  }, [book, shown, nextId, manual, photos, images]);

  // Crossfade: the new layer fades in over the old one, which is removed once covered. While the new
  // photo is still loading the old one stays (no flash of black); a photo that cannot be loaded, or is
  // not ready yet (the buyer's copies are being made), shows the cover.
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const url = shown ? images.get(`${shown.id}:view`) : null;
  const cover = !shown || !shown.view || broken.has(shown.id);
  const key = cover ? "cover" : url ? shown.id : null;
  const layerUrl = cover ? item?.artworkUrl ?? null : url;
  const layerAlt = cover ? "表紙" : shown.alt;
  const [layers, setLayers] = useState<Layer[]>([]);
  useEffect(() => {
    if (key == null) return;
    setLayers((ls) => {
      const top = ls.at(-1);
      if (top && top.key === key && top.url === layerUrl) return ls;
      return [...ls.slice(-1), { n: ++layerSeq, key, url: layerUrl, alt: layerAlt, cover: key === "cover" }];
    });
  }, [key, layerUrl, layerAlt]);
  useEffect(() => {
    if (layers.length < 2) return;
    const t = setTimeout(() => setLayers((ls) => ls.slice(-1)), FADE_MS);
    return () => clearTimeout(t);
  }, [layers]);

  const touch = useRef<{ x: number; y: number } | null>(null);
  if (!item || !book || scenes.length === 0) return null;

  const go = (d: -1 | 1) => setManual(Math.min(Math.max(shownIndex + d, 0), photos.length - 1));
  const canPrev = shownIndex > 0;
  const canNext = shownIndex < photos.length - 1;
  const following = manual == null;
  const status = book.status === "preparing" ? "写真を準備しています…" : book.status === "failed" ? "写真を読み込めませんでした。少しおいてから再生し直してください。" : null;

  return (
    <section className="scene" aria-label={`再生中の写真：${item.title}`}>
      <div
        className="scene-stage"
        onTouchStart={(e) => {
          const t = e.touches[0];
          touch.current = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null;
        }}
        onTouchEnd={(e) => {
          const start = touch.current;
          const t = e.changedTouches[0];
          touch.current = null;
          if (!start || !t) return;
          const dx = t.clientX - start.x;
          if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) <= Math.abs(t.clientY - start.y)) return;
          if (dx < 0 ? canNext : canPrev) go(dx < 0 ? 1 : -1);
        }}
      >
        {layers.map((l) => (
          <div key={l.n} className={`scene-layer${l.cover ? " is-cover" : ""}`}>
            {l.url ? <div className="scene-amb" aria-hidden="true" style={{ backgroundImage: `url("${l.url}")` }} /> : null}
            {l.cover ? <Art src={l.url} alt={l.alt} seed={item.title} className="scene-img" /> : <img className="scene-img" src={l.url ?? ""} alt={l.alt} draggable={false} />}
          </div>
        ))}
        <button type="button" className="scene-nav prev" aria-label="前の写真" disabled={!canPrev} onClick={() => go(-1)}><span aria-hidden="true">‹</span></button>
        <button type="button" className="scene-nav next" aria-label="次の写真" disabled={!canNext} onClick={() => go(1)}><span aria-hidden="true">›</span></button>
        {following ? null : <button type="button" className="scene-follow" onClick={() => setManual(null)}>シーンに合わせる</button>}
      </div>
      <p className="scene-meta" aria-live={following ? "off" : "polite"}>
        <span className="scene-cap">{status ?? (shown ? shown.alt : "表紙")}</span>
        {shown ? <span className="scene-pos">{`${shownIndex + 1} / ${photos.length}`}</span> : null}
      </p>
    </section>
  );
}
