"use client";
import { BONUS_KIND_LABEL, type BonusItem, type BonusListResponse, bonusFileName, formatClock } from "@mimii/domain";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../icons";
import { api, ApiError, errorText } from "./api";
import { useAuth } from "./auth";
import { usePreparingPoll } from "./poll";
import { LoginPrompt } from "./ui";

/** Fetches the list again (fresh tickets); used by players and wallpapers when a ticket expired. */
export type Refresh = () => Promise<{ items: BonusItem[] } | null>;

/** Tickets are renewed this long before they expire (the list is fetched again). */
const RENEW_BEFORE_MS = 30_000;

const fmtLen = (ms: number | null) => (ms == null ? "" : `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`);

/**
 * Buyer's bonuses for one product (ADR-0022, FEATURE_BONUS_CONTENT). Access is decided by the API
 * (a paid order of this product). Wallpapers are the buyer's own copy with the purchase code marked
 * in: fetched with the ticket in a header and offered for saving. Voice and video play here only
 * (a browser <audio>/<video> cannot send headers, so the path form of the ticket is used, as in
 * the player); nothing stops a determined person from recording them, so this is no copy protection.
 */
export function BonusViewer({ id }: { id: string }) {
  const { ready, signedIn } = useAuth();
  const [data, setData] = useState<BonusListResponse | null>(null);
  const [error, setError] = useState<{ text: string; denied: boolean } | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const refresh = useCallback(async (): Promise<BonusListResponse | null> => {
    try {
      const d = await api<BonusListResponse>("GET", `/v1/products/${id}/bonuses`);
      if (live.current) { setData(d); setError(null); }
      return d;
    } catch (e) {
      if (!live.current) return null;
      const denied = e instanceof ApiError && (e.status === 403 || e.status === 404);
      setError({ text: denied ? "この特典は作品を購入した方だけが見られます。" : errorText(e), denied });
      setData(null);
      return null;
    }
  }, [id]);

  useEffect(() => { if (ready && signedIn) void refresh(); }, [ready, signedIn, refresh]);
  // Wallpaper copies are made right after the purchase: look again in a few seconds.
  usePreparingPoll(data?.status === "preparing", data, refresh);
  // Renew the tickets before they expire, so a paused player or a later save still works.
  useEffect(() => {
    if (!data) return;
    const t = setTimeout(() => void refresh(), Math.max(60_000, Date.parse(data.expiresAt) - Date.now() - RENEW_BEFORE_MS));
    return () => clearTimeout(t);
  }, [data, refresh]);

  if (!ready) return <main className="wrap"><p className="sub">読み込み中…</p></main>;
  if (!signedIn) {
    return (
      <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
        <h1 className="page-title">購入特典</h1>
        <LoginPrompt next={`/library/bonuses/${id}`} reason="購入特典は、作品を購入したアカウントでログインすると見られます。" />
      </main>
    );
  }
  if (error) {
    return (
      <main className="wrap">
        <h1>購入特典</h1>
        <p className={error.denied ? "sub" : "note warn"} role="alert">{error.text}</p>
        <div className="cta"><a className="btn ghost" href="/library">ライブラリへ</a></div>
      </main>
    );
  }
  if (!data) return <main className="wrap"><p className="sub" aria-live="polite">読み込み中…</p></main>;
  return (
    <main className="wrap" style={{ paddingTop: 16 }}>
      {/* W46: the way back to the library, in the same place as on the photobook page */}
      <div className="page-head">
        <a href="/library" className="back-link">‹ ライブラリ</a>
        <p className="sub"><a href={`/products/${data.slug}`}>{data.title}</a></p>
        <h1>購入特典</h1>
      </div>
      {data.status === "preparing" ? <p className="note" aria-live="polite">あなた専用の壁紙を用意しています。数秒で表示されます。</p> : null}
      {data.status === "failed" ? <p className="note warn" role="alert">壁紙の準備に失敗しました。時間をおいて開き直してください。続く場合はお問い合わせください。</p> : null}
      {data.items.length === 0 ? <p className="empty">この作品の特典はまだありません。</p> : (
        <ul className="bonus-list">
          {data.items.map((b) => <li key={b.id}><Bonus b={b} refresh={refresh} /></li>)}
        </ul>
      )}
      <p className="sub">
        壁紙は購入者ご本人の端末で使うためのものです。保存した画像にはご購入を識別する情報が含まれます。再配布・転載・AI 学習への利用は禁止されています。ボイスと動画はこのページでの再生のみです。
      </p>
    </main>
  );
}

export function Bonus({ b, refresh }: { b: BonusItem; refresh: Refresh }) {
  const head = (
    <div className="bonus-head">
      <span className="chip">{BONUS_KIND_LABEL[b.kind]}</span>
      <h2>{b.title}</h2>
      {b.durationMs ? <span className="sub">{fmtLen(b.durationMs)}</span> : null}
    </div>
  );
  if (!b.available) return <article className="bonus off">{head}<p className="sub">この特典は配信を終了しました。</p></article>;
  return (
    <article className="bonus">
      {head}
      {b.kind === "wallpaper" ? <Wallpaper b={b} refresh={refresh} /> : <Player b={b} refresh={refresh} />}
      {b.kind === "wallpaper" ? null : <p className="sub">{b.description}</p>}
    </article>
  );
}

/** The marked copy, fetched with the ticket in a header and shown as a blob: URL; revoked on unmount. */
function Wallpaper({ b, refresh }: { b: BonusItem; refresh: Refresh }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // A refused ticket (expired, or access ended) fetches the list again and retries, at most twice.
  const [attempt, setAttempt] = useState(0);
  // A renewed ticket (the list fetched again) needs no new download: load once per item / attempt.
  const hasMedia = b.media !== null;
  useEffect(() => {
    if (!b.media) return;
    let alive = true;
    let made: string | null = null;
    const src = b.media.stream;
    (async () => {
      const res = await fetch(src.url, { headers: src.headers, cache: "no-store" });
      if ((res.status === 401 || res.status === 403) && attempt < 2) {
        await refresh();
        if (alive) setAttempt((n) => n + 1);
        return;
      }
      if (!res.ok) throw new Error(`image ${res.status}`);
      made = URL.createObjectURL(await res.blob());
      if (alive) setUrl(made); else URL.revokeObjectURL(made);
    })().catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [b.id, hasMedia, attempt]);
  if (!b.media) return <div className="bonus-wall pending" aria-label="壁紙を準備中" role="img" />;
  if (failed) return <p className="note warn">壁紙を読み込めませんでした。ページを開き直してください。</p>;
  return (
    <div className="bonus-wall">
      {url ? <img src={url} alt={b.description} width={b.width ?? undefined} height={b.height ?? undefined} /> : <div className="pending" aria-label="読み込み中" role="img" />}
      <a className={`btn${url ? "" : " disabled"}`} href={url ?? undefined} download={bonusFileName(b.id)} aria-disabled={url ? undefined : true}>
        壁紙を保存
      </a>
      <p className="sub">{b.width && b.height ? `${b.width}×${b.height}px・` : ""}スマートフォンでは保存後に「写真」から壁紙に設定できます。</p>
    </div>
  );
}

/**
 * Voice / video. When the ticket expires mid-play (the media server answers 403), the list is
 * fetched again and playback resumes at the same point.
 * W45: the same look as the library's player bar (night bar, round play button, red position bar)
 * instead of the browser's grey controls. A video goes full screen with its bar (the wrapper), or
 * with the system player on iPhone (no element full screen there).
 */
function Player({ b, refresh }: { b: BonusItem; refresh: Refresh }) {
  const el = useRef<HTMLMediaElement | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const [src, setSrc] = useState(b.media?.url ?? null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState((b.durationMs ?? 0) / 1000);
  const [failed, setFailed] = useState(false);
  const resumeAt = useRef<number | null>(null);
  const retried = useRef(0);
  const onError = async () => {
    if (retried.current >= 2) return;
    retried.current += 1;
    const at = el.current?.currentTime ?? 0;
    const wasPlaying = el.current ? !el.current.paused : false;
    const d = await refresh();
    const next = d?.items.find((x) => x.id === b.id)?.media?.url ?? null;
    if (next && next !== src) {
      resumeAt.current = at;
      setSrc(next);
      if (wasPlaying) requestAnimationFrame(() => void el.current?.play().catch(() => undefined));
    }
  };
  const onLoaded = () => {
    const m = el.current;
    if (m && Number.isFinite(m.duration) && m.duration > 0) setDuration(m.duration);
    if (m && resumeAt.current != null) {
      m.currentTime = resumeAt.current;
      resumeAt.current = null;
    }
    retried.current = 0;
  };
  const toggle = () => {
    const m = el.current;
    if (!m) return;
    setFailed(false);
    if (m.paused) {
      m.play().catch((e: unknown) => {
        // interrupted by a new source (ticket renewal) is not a failure
        if (!(e instanceof DOMException && e.name === "AbortError")) setFailed(true);
      });
    } else m.pause();
  };
  const seek = (sec: number) => { if (el.current) el.current.currentTime = Math.max(0, Math.min(sec, duration || sec)); };
  const fullscreen = () => {
    const v = el.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    const w = box.current;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else if (w?.requestFullscreen) void w.requestFullscreen().catch(() => v?.webkitEnterFullscreen?.());
    else v?.webkitEnterFullscreen?.();
  };
  if (!src) return null;
  const common = {
    src, preload: "metadata" as const, controlsList: "nodownload noplaybackrate", disableRemotePlayback: true,
    onError: () => void onError(), onLoadedMetadata: onLoaded, onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onPlay: () => setPlaying(true), onPause: () => setPlaying(false), onEnded: () => setPlaying(false),
    onTimeUpdate: (e: React.SyntheticEvent<HTMLMediaElement>) => setTime(e.currentTarget.currentTime),
  };
  const video = b.kind === "video";
  const bar = (
    <div className="media-bar" role="group" aria-label={`${b.title}の再生`}>
      <button className="round light" type="button" aria-label={playing ? "一時停止" : "再生"} onClick={toggle}>
        <Icon name={playing ? "pause" : "play"} size={20} />
      </button>
      <span className="t">{formatClock(time)}</span>
      <input
        type="range" min={0} max={Math.max(1, Math.floor(duration))} step={1} value={Math.floor(time)}
        onChange={(e) => seek(Number(e.target.value))} aria-label="再生位置" aria-valuetext={`${formatClock(time)} / ${formatClock(duration)}`}
      />
      <span className="t">{formatClock(duration)}</span>
      {video ? <button className="icon-btn" type="button" aria-label="全画面で見る" onClick={fullscreen}><Icon name="fullscreen" /></button> : null}
    </div>
  );
  return (
    <div className="bonus-media" ref={box}>
      {video ? (
        <video
          ref={(v) => { el.current = v; }} {...common} playsInline className="bonus-video" onClick={toggle}
          poster={b.thumb?.url} width={b.width ?? undefined} height={b.height ?? undefined} aria-label={b.title}
        />
      ) : (
        <audio ref={(a) => { el.current = a; }} {...common} className="bonus-audio" aria-label={b.title} />
      )}
      {bar}
      {failed ? <p className="sub" role="alert">再生を開始できませんでした。もう一度押してください。</p> : null}
    </div>
  );
}
