"use client";
import { pageForPhoto, pagePositionLabel, type PhotobookDetail, type PhotobookPage, photobookPages, type PhotobookPhoto, type PhotobookSummary, photobookPageCount, photoPositionLabel, type PhotoSource, spreadHalfFraction } from "@mimii/domain";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, errorText } from "./api";
import { useAuth } from "./auth";
import { Ja } from "./Ja";
import { usePreparingPoll } from "./poll";
import { DOUBLE_TAP_MS, useViewerZoom } from "./viewer-zoom";
import { LoginPrompt, NoImage } from "./ui";

/** Tickets are renewed this long before they expire (the list is fetched again). */
const RENEW_BEFORE_MS = 30_000;
/** Thumbnails are fetched only near the current photo (a photobook can have 120). */
const THUMB_WINDOW = 6;
/** Full-size copies kept around the current photo; the rest are revoked (a book can hold ~100MB). */
const VIEW_WINDOW = 2;
/** A photo whose ticket the media server refused is not retried sooner than this (no request loops). */
const FAILED_RETRY_MS = 60_000;

/**
 * W02 ライブラリ「写真集」: the account's PREMIUM photobooks (FEATURE_PHOTOBOOK_VIEWER, ADR-0018).
 * Renders nothing while the feature is off (the API answers 404 feature_disabled).
 */
export function LibraryPhotobooks({ empty = null }: { empty?: ReactNode } = {}) {
  const { signedIn } = useAuth();
  const [items, setItems] = useState<PhotobookSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    api<{ items: PhotobookSummary[] }>("GET", "/v1/photobooks")
      .then((r) => live && setItems(r.items))
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 404) setItems([]);
        else setError(errorText(e));
      });
    return () => { live = false; };
  }, [signedIn]);
  if (error) return <p className="note warn" role="alert">{`写真集を読み込めませんでした：${error}`}</p>;
  if (!items) return null;
  if (!items.length) return <>{empty}</>;
  return (
    <section className="section" aria-labelledby="lib-photobooks">
      {/* the segment above already says 写真集 (ADR-0048 §5) */}
      <h2 id="lib-photobooks" className="visually-hidden">写真集</h2>
      <ul className="photobooks">
        {items.map((b) => (
          <li key={b.productId}>
            <a href={`/library/photobooks/${b.productId}`}>
              {b.coverUrl ? <img src={b.coverUrl} alt="" loading="lazy" /> : <NoImage kind="photo" className="ph" />}
              <b><Ja>{b.title}</Ja></b>
              <span className="sub">{`${b.cast.name}・${b.pageCount}ページ`}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Private images are fetched with the ticket in the Authorization header (kept out of URLs, history
 * and referrers) and shown as blob: URLs. Only copies near the current photo are kept; the others
 * are revoked (`prune`), and everything is revoked on unmount, including loads that finish later.
 * Saving or screenshots cannot be prevented by a browser; this only avoids handing out reusable links.
 */
export function useTicketedImages(refresh: () => Promise<PhotobookDetail | null>) {
  const cache = useRef(new Map<string, string>());
  const pending = useRef(new Map<string, Promise<string>>());
  const failedAt = useRef(new Map<string, number>());
  const alive = useRef(true);
  const [, bump] = useState(0);
  useEffect(() => {
    alive.current = true;
    const c = cache.current;
    return () => {
      alive.current = false;
      for (const u of c.values()) URL.revokeObjectURL(u);
      c.clear();
    };
  }, []);

  const load = useCallback((cacheKey: string, pick: (d: PhotobookDetail) => PhotoSource | null, src: PhotoSource, expiresAt: string) => {
    const hit = cache.current.get(cacheKey);
    if (hit) return Promise.resolve(hit);
    const inflight = pending.current.get(cacheKey);
    if (inflight) return inflight;
    const failed = failedAt.current.get(cacheKey);
    if (failed !== undefined && Date.now() - failed < FAILED_RETRY_MS) return Promise.reject(new Error("recently refused"));
    const p = (async () => {
      let s: PhotoSource | null = src;
      if (Date.parse(expiresAt) - Date.now() < RENEW_BEFORE_MS) {
        const d = await refresh();
        s = d ? pick(d) : null;
      }
      for (let attempt = 0; s && attempt < 2; attempt += 1) {
        const res = await fetch(s.stream.url, { headers: s.stream.headers, cache: "no-store" });
        if (res.ok) {
          const u = URL.createObjectURL(await res.blob());
          if (!alive.current) {
            URL.revokeObjectURL(u);
            throw new Error("unmounted");
          }
          failedAt.current.delete(cacheKey);
          cache.current.set(cacheKey, u);
          bump((n) => n + 1);
          return u;
        }
        if (res.status !== 401 && res.status !== 403) throw new Error(`image ${res.status}`);
        // Expired ticket, or access ended (refund): ask the API again; it answers 403 if access ended.
        const d = await refresh();
        s = d ? pick(d) : null;
      }
      throw new Error("no access");
    })()
      .catch((e: unknown) => {
        failedAt.current.set(cacheKey, Date.now());
        throw e;
      })
      .finally(() => pending.current.delete(cacheKey));
    pending.current.set(cacheKey, p);
    return p;
  }, [refresh]);

  /** Revokes every cached copy whose key is not in `keep`. */
  const prune = useCallback((keep: Set<string>) => {
    let removed = false;
    for (const [k, u] of cache.current) {
      if (keep.has(k)) continue;
      URL.revokeObjectURL(u);
      cache.current.delete(k);
      removed = true;
    }
    if (removed) bump((n) => n + 1);
  }, []);
  const get = useCallback((k: string) => cache.current.get(k) ?? null, []);
  // Stable identity: the preload effect depends on it, and a new object per render re-ran it forever.
  return useMemo(() => ({ get, load, prune }), [get, load, prune]);
}

function useMedia(query: string): boolean {
  const [hit, setHit] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setHit(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return hit;
}
/** An upright (portrait) window: spreads are shown one half per page (ADR-0043). */
const UPRIGHT = "(max-aspect-ratio: 1/1)";
/** A phone turned sideways: too short for the page around the photo, so the viewer fills the screen. */
const SHORT_WIDE = "(orientation: landscape) and (max-height: 520px)";
/** A horizontal move this long (px), and longer than the vertical one, turns the page. */
const SWIPE_PX = 40;

export function PhotobookViewer({ id }: { id: string }) {
  const { ready, signedIn } = useAuth();
  const [book, setBook] = useState<PhotobookDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [imgError, setImgError] = useState(false);
  const bookRef = useRef<PhotobookDetail | null>(null);

  const refresh = useCallback(async () => {
    try {
      const d = await api<PhotobookDetail>("GET", `/v1/photobooks/${encodeURIComponent(id)}`);
      bookRef.current = d;
      setBook(d);
      setError(null);
      return d;
    } catch (e) {
      setError(e instanceof ApiError && e.status === 403 ? "この写真集を表示する権限がありません（未購入、または返金済み）。" : e instanceof ApiError && e.status === 404 ? "写真集は現在表示できません。" : errorText(e));
      return null;
    }
  }, [id]);
  useEffect(() => { if (signedIn) void refresh(); }, [signedIn, refresh]);
  // The buyer's watermarked copies are made after the purchase (ADR-0021): ask again until ready.
  usePreparingPoll(book?.status === "preparing", book, refresh);
  const images = useTicketedImages(refresh);

  const photos = useMemo(() => book?.photos ?? [], [book]);
  const total = photos.length;
  // ADR-0043: on an upright window a spread is two pages (left half, right half); on a wide one it is whole.
  const upright = useMedia(UPRIGHT);
  const pages = useMemo(() => photobookPages(photos, upright), [photos, upright]);
  // Keep the reader on the same photo when the window turns (pages are re-counted).
  const shownPage = useRef<PhotobookPage | null>(null);
  const prevPages = useRef(pages);
  if (prevPages.current !== pages) {
    const was = shownPage.current;
    prevPages.current = pages;
    if (was) {
      const next = pageForPhoto(pages, was.photo, was.half ?? (upright ? "left" : null));
      if (next !== pageIndex) setPageIndex(next);
    }
  }
  const pageCount = pages.length;
  const page: PhotobookPage | undefined = pages[Math.min(pageIndex, Math.max(pageCount - 1, 0))];
  shownPage.current = page ?? null;
  const index = page?.photo ?? 0;
  const half = page?.half ?? null;
  const current: PhotobookPhoto | undefined = photos[index];
  const go = useCallback((d: number) => { setImgError(false); setPageIndex((i) => Math.min(Math.max(i + d, 0), Math.max(pageCount - 1, 0))); }, [pageCount]);

  // Full screen: the 全画面 button, or a phone turned sideways (closing it there keeps it closed until
  // the phone turns again). Where the browser allows it (not iPhone Safari) its own UI is hidden too.
  const shortWide = useMedia(SHORT_WIDE);
  const [immersive, setImmersive] = useState(false);
  const [autoOff, setAutoOff] = useState(false);
  useEffect(() => { if (!shortWide) setAutoOff(false); }, [shortWide]);
  const full = immersive || (shortWide && !autoOff);
  const openFull = useCallback(() => {
    setImmersive(true);
    const el = document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) void el.requestFullscreen().catch(() => undefined);
  }, []);
  const closeFull = useCallback(() => {
    setImmersive(false);
    if (shortWide) setAutoOff(true);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, [shortWide]);
  useEffect(() => {
    const onChange = () => { if (!document.fullscreenElement) setImmersive(false); };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  useEffect(() => {
    if (!full) return;
    const root = document.documentElement;
    root.classList.add("viewer-lock");
    return () => root.classList.remove("viewer-lock");
  }, [full]);

  // Swipe: left = next, right = previous (the page turns left to right, B52). A swipe is not also a tap.
  const touch = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  // Zoom up to filling this screen (same rule as the app); a single click waits a moment so a double click can zoom.
  const stageRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLElement | null>(null);
  const navTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (navTimer.current) clearTimeout(navTimer.current); }, []);
  const zoom = useViewerZoom(stageRef, pageRef, `${pageIndex}:${full ? "f" : "n"}`);

  // Current image first, then its neighbours (so next/previous feel instant), then nearby thumbnails.
  useEffect(() => {
    const b = bookRef.current;
    if (!b) return;
    const want = (ph: PhotobookPhoto | undefined, size: "view" | "thumb") => {
      const s = ph?.[size];
      if (!ph || !s) return Promise.resolve();
      return images.load(`${ph.id}:${size}`, (d) => d.photos.find((x) => x.id === ph.id)?.[size] ?? null, s, b.expiresAt).then(() => undefined);
    };
    let live = true;
    const near = b.photos.slice(Math.max(0, index - VIEW_WINDOW), index + VIEW_WINDOW + 1).map((p) => `${p.id}:view`);
    const thumbs = b.photos.slice(Math.max(0, index - THUMB_WINDOW), index + THUMB_WINDOW + 1).map((p) => `${p.id}:thumb`);
    images.prune(new Set([...near, ...thumbs]));
    void want(b.photos[index], "view").catch(() => live && setImgError(true))
      .then(() => Promise.all([want(b.photos[index + 1], "view"), want(b.photos[index - 1], "view")]))
      .then(() => Promise.all(b.photos.slice(Math.max(0, index - THUMB_WINDOW), index + THUMB_WINDOW + 1).map((p) => want(p, "thumb"))))
      .catch(() => undefined);
    return () => { live = false; };
  }, [book, index, images]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowRight") { e.preventDefault(); go(1); }
      else if (e.key === "ArrowLeft") { e.preventDefault(); go(-1); }
      else if (e.key === "Home") { e.preventDefault(); setPageIndex(0); }
      else if (e.key === "End") { e.preventDefault(); setPageIndex(Math.max(pageCount - 1, 0)); }
      else if (e.key === "Escape" && full) { e.preventDefault(); closeFull(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, pageCount, full, closeFull]);

  if (!ready) return <main className="wrap"><div className="center"><div className="spinner" aria-label="読み込み中" /></div></main>;
  if (!signedIn) {
    return (
      <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
        <h1 className="page-title">写真集</h1>
        <LoginPrompt next={`/library/photobooks/${id}`} reason="購入した写真集は、ログインすると表示されます。" />
      </main>
    );
  }
  if (error && !book) {
    return (
      <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
        <p className="note warn" role="alert">{error}</p>
        <div className="cta"><a className="btn ghost" href="/library">ライブラリに戻る</a></div>
      </main>
    );
  }
  if (!book) return <main className="wrap"><div className="center"><div className="spinner" aria-label="読み込み中" /></div></main>;

  const viewUrl = current ? images.get(`${current.id}:view`) : null;
  const position = total && page ? pagePositionLabel(page, photos) : "写真はありません";
  const halfFrac = current ? spreadHalfFraction(current.width, current.height) : 0.5;
  const halfAlt = current && half ? `${current.alt}（見開きの${half === "left" ? "左" : "右"}）` : current?.alt ?? "";
  return (
    <main className="wrap viewer-page" style={{ maxWidth: 1080 }}>
      <h1 className="visually-hidden">{book.title}</h1>
      {error ? <p className="note warn" role="alert">{error}</p> : null}
      <section className={full ? "viewer full" : "viewer"} aria-label="写真集ビューア" aria-roledescription="スライド">
        {/* ADR-0048 §5: black, ✕ at the top left, 「12 / 48」 in the middle */}
        <div className="viewer-top">
          <a href="/library" className="viewer-close" aria-label="閉じる（ライブラリに戻る）"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" fill="none" /></svg></a>
          <p className="pos" aria-hidden="true">{position}</p>
          <span />
        </div>
        {/* W50: a tap on the left / right part of the photo goes back / forward (the buttons and arrow keys do the same) */}
        <div className="viewer-stage" ref={stageRef} {...zoom.handlers} style={{ touchAction: zoom.zoomed ? "none" : "pan-y", cursor: zoom.zoomed ? "grab" : undefined }} onTouchStart={(e) => {
          const t = e.touches[0];
          touch.current = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null;
        }} onTouchEnd={(e) => {
          const start = touch.current;
          const t = e.changedTouches[0];
          touch.current = null;
          if (!start || !t || total < 2 || zoom.zoomed || zoom.pinched()) return;
          const dx = t.clientX - start.x;
          if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) <= Math.abs(t.clientY - start.y)) return;
          swiped.current = true;
          go(dx < 0 ? 1 : -1);
        }} onClick={(e) => {
          if (swiped.current) { swiped.current = false; return; }
          if ((e.target as HTMLElement).closest("button, a") || zoom.pinched()) return;
          const tap = zoom.onClickTap(e.clientX, e.clientY);
          if (navTimer.current) { clearTimeout(navTimer.current); navTimer.current = null; }
          if (tap !== "single" || total < 2) return;
          const r = e.currentTarget.getBoundingClientRect();
          const x = (e.clientX - r.left) / r.width;
          const d = x < 0.4 ? -1 : x > 0.6 ? 1 : 0;
          if (d) navTimer.current = setTimeout(() => { navTimer.current = null; go(d); }, DOUBLE_TAP_MS);
        }}>
          {!current ? <p className="gone">写真はありません。</p> : !current.available ? (
            <p className="gone">{current.alt}</p>
          ) : book.status === "preparing" ? (
            <p className="gone" role="status"><span className="spinner" aria-hidden="true" style={{ margin: "0 auto 12px", display: "block" }} />写真集を準備しています。購入後に初めて開くときだけ、数十秒かかることがあります。</p>
          ) : book.status === "failed" ? (
            <p className="gone" role="alert">写真集の準備に失敗しました。数分おいてから、もう一度開いてください。<br /><button type="button" className="btn ghost small" onClick={() => void refresh()}>もう一度読み込む</button></p>
          ) : imgError ? (
            <p className="gone" role="alert">写真を読み込めませんでした。通信状態を確認して、もう一度お試しください。<br /><button type="button" className="btn ghost small" onClick={() => { setImgError(false); void refresh(); }}>再読み込み</button></p>
          ) : viewUrl && half ? (
            // One half of a spread: the whole image, scaled so the half fills the frame. A spread wider
            // than 4:3 has its halves cut to 2:3 pages, losing the outer edges (ADR-0043 §2a).
            <div className="viewer-half" ref={(el) => { pageRef.current = el; }} style={{ "--ar": `${current.width * halfFrac} / ${current.height}`, "--arn": (current.width * halfFrac) / current.height, ...zoom.style } as React.CSSProperties}>
              <img src={viewUrl} alt={halfAlt} className={half} draggable={false} style={{ width: `${100 / halfFrac}%`, left: half === "right" ? `${-50 / halfFrac}%` : `${100 - 50 / halfFrac}%` }} />
            </div>
          ) : viewUrl ? (
            <img src={viewUrl} alt={current.alt} width={current.width} height={current.height} draggable={false} ref={(el) => { pageRef.current = el; }} style={zoom.style} />
          ) : <div className="spinner" aria-label="写真を読み込み中" />}
          {full
            ? <button type="button" className="viewer-fs" onClick={closeFull} aria-label="全画面を閉じる"><span aria-hidden="true">✕</span></button>
            : <button type="button" className="viewer-fs" onClick={openFull} aria-label="全画面で見る"><span aria-hidden="true">⤢</span></button>}
        </div>
        {/* W50: on phones one row of round ‹ / › buttons with the count between them (the words stay for screen readers) */}
        <div className="viewer-bar">
          <button type="button" className="btn ghost" onClick={() => go(-1)} disabled={pageIndex === 0} aria-label="前の写真"><span aria-hidden="true">‹</span><span className="vb-word" aria-hidden="true">前の写真</span></button>
          <span className="pos" aria-live="polite" aria-atomic="true">{position}</span>
          <button type="button" className="btn ghost" onClick={() => go(1)} disabled={pageIndex >= pageCount - 1} aria-label="次の写真"><span className="vb-word" aria-hidden="true">次の写真</span><span aria-hidden="true">›</span></button>
        </div>
        {current?.available ? <p className="viewer-cap">{current.alt}</p> : null}
        {half ? <p className="viewer-cap">見開きの写真です。画面を横長にすると、見開きで見られます。</p> : null}
        <ol className="viewer-thumbs" aria-label="写真の一覧">
          {photos.map((ph, i) => {
            const t = images.get(`${ph.id}:thumb`);
            return (
              <li key={ph.id}>
                <button type="button" aria-current={i === index ? "true" : undefined} aria-label={`${photoPositionLabel(i, photos)}：${ph.alt}`} onClick={() => { setImgError(false); setPageIndex(pageForPhoto(pages, i)); }}>
                  <span className="th">{t ? <img src={t} alt="" draggable={false} /> : <span aria-hidden="true">{i + 1}</span>}</span>
                </button>
              </li>
            );
          })}
        </ol>
        <p className="viewer-title viewer-links"><a href={`/products/${book.slug}`}>{book.title}</a>{` ・ `}<a href={`/casts/${book.cast.slug}`}>{book.cast.name}</a>{` ・ ${photobookPageCount(photos)}ページ`}</p>
        <p className="sub"><span className="key-hint">← → キーでも移動できます。</span><span className="swipe-hint">左右にスワイプしてもめくれます。</span>2 回タップ（ダブルクリック）か 2 本指で広げると、画面いっぱいまで拡大できます。写真はオンラインで表示します。無断転載・複製・AI 学習への利用は禁止されています。</p>
      </section>
    </main>
  );
}
