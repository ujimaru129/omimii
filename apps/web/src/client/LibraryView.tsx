"use client";
import { chapterIndexAt, formatClock, formatDuration, type LibraryItem, type LibraryResponse, type MediaTicketResponse } from "@mimii/domain";
import { useCallback, useEffect, useRef, useState } from "react";
import { Art } from "../components";
import { Icon } from "../icons";
import { api, ApiError, errorText } from "./api";
import { ChapterList } from "./ChapterList";
import { AddToPlaylistDialog, PlaylistsTab, usePlaylists } from "./Playlists";
import { LibraryFiles } from "./Files";
import { LibraryPhotobooks } from "./Photobooks";
import { ScenePhotos } from "./ScenePhotos";
import { useAuth } from "./auth";
import { track } from "./track";
import { EmptyState, LoginPrompt } from "./ui";

/**
 * W02 Webライブラリ: purchased tracks of the signed-in account (same as the app) and a player bar.
 * Playback asks for a short-lived ticket per track (renewed before expiry); the list never holds
 * media URLs. A browser <audio> element cannot send headers, so the path form of the ticket is used.
 */
const RENEW_BEFORE_MS = 30_000;
const SYNC_MS = 15_000;
const GRANT_NOTE: Record<LibraryItem["grant"], string | null> = { active: null, revoked: "返金済みのため再生できません", blocked: "配信を停止しています" };

export function LibraryView() {
  const { ready, signedIn } = useAuth();
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [sort, setSort] = useState<"purchased" | "played">("purchased");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const player = usePlayer();
  const playlists = usePlaylists(signedIn);
  const [tab, setTab] = useState<"tracks" | "playlists">("tracks");
  const [adding, setAdding] = useState<LibraryItem | null>(null);

  const load = useCallback(async (more: string | null) => {
    setLoading(true);
    setError(null);
    try {
      const r = await api<LibraryResponse>("GET", `/v1/library?sort=${sort}${more ? `&cursor=${encodeURIComponent(more)}` : ""}`);
      setItems((prev) => (more ? [...prev, ...r.items] : r.items));
      setCursor(r.nextCursor);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }, [sort]);

  useEffect(() => {
    if (signedIn) void load(null);
  }, [signedIn, load]);

  if (!ready) return <main className="wrap"><div className="center"><div className="spinner" aria-label="読み込み中" /></div></main>;
  if (!signedIn) {
    return (
      <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
        <h1 className="page-title">ライブラリ</h1>
        <LoginPrompt next="/library" reason="購入した作品は、ログインすると表示されます。アプリで購入した作品も同じアカウントで表示されます。" />
      </main>
    );
  }

  const playable = items.filter((i) => i.grant === "active");
  const play = (item: LibraryItem) => {
    const q = playable;
    const idx = q.findIndex((x) => x.trackId === item.trackId);
    if (idx >= 0) player.playQueue(q, idx);
  };

  return (
    <>
      <section className="hero lib-hero">
        <div className="hero-in" style={{ display: "grid", gap: 8 }}>
          <p className="eyebrow">ライブラリ</p>
          <h1>購入した作品</h1>
          <p className="sub">{loading && !items.length ? "読み込み中…" : `${items.length}本${cursor ? "以上" : ""}`}</p>
          {playlists.enabled ? (
            <nav className="lib-tabs" aria-label="ライブラリの表示">
              <button type="button" className="chip" aria-pressed={tab === "tracks"} onClick={() => setTab("tracks")}>作品</button>
              <button type="button" className="chip" aria-pressed={tab === "playlists"} onClick={() => setTab("playlists")}>プレイリスト{playlists.items.length ? `（${playlists.items.length}）` : ""}</button>
            </nav>
          ) : null}
        </div>
      </section>
      <main className="wrap" style={{ paddingTop: 8 }}>
        {/* ADR-0045: 写真集＋ボイス tracks with scenes show the photo of the moment (nothing for other tracks) */}
        <ScenePhotos item={player.current} timeSec={player.time} />
        {tab === "playlists" && playlists.enabled ? (
          <PlaylistsTab
            state={playlists}
            onPlay={(q, i) => player.playQueue(q, i)}
            currentTrackId={player.current?.trackId ?? null}
            playing={player.playing}
            onToggle={player.toggle}
          />
        ) : null}
        {/* W39: the photobooks, the files and the tracks are separate blocks with the large gap between them */}
        <div className="stack-lg" hidden={tab === "playlists" && !!playlists.enabled}>
        <LibraryPhotobooks />
        <LibraryFiles />
        <div className="stack">
        {/* W41: no sorting while there is nothing to sort */}
        {items.length ? (
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {playable.length ? (
              <button className="round" type="button" aria-label="すべて再生" onClick={() => playable[0] && play(playable[0])}><Icon name="play" size={26} /></button>
            ) : null}
            <span style={{ width: 8 }} />
            <button className="chip" type="button" aria-pressed={sort === "purchased"} onClick={() => setSort("purchased")}>購入順</button>
            <button className="chip" type="button" aria-pressed={sort === "played"} onClick={() => setSort("played")}>最近再生</button>
          </div>
        ) : null}
        {error ? <p className="note warn" role="alert">{error}</p> : null}
        {player.current?.chapters ? (
          <section className="panel" aria-labelledby="now-chapters">
            <h2 id="now-chapters" style={{ fontSize: 17, margin: "0 0 8px" }}>{`再生中：${player.current.title}`}</h2>
            <ChapterList
              chapters={player.current.chapters}
              durationMs={player.current.durationMs}
              current={chapterIndexAt(player.current.chapters, player.time * 1000)}
              onJump={(ms) => player.seek(ms / 1000)}
            />
          </section>
        ) : null}
        {!loading && !items.length && !error ? <EmptyState text="購入した作品はまだありません。" href="/" action="作品を探す" /> : null}
        {items.length ? <ul className="rows">
          {items.map((i) => {
            const note = GRANT_NOTE[i.grant];
            const current = player.current?.trackId === i.trackId;
            const resume = i.positionMs && i.positionMs < i.durationMs - 5000 ? i.positionMs : null;
            return (
              <li key={i.trackId} className={playlists.enabled ? "pl-item" : undefined}>
                <button
                  type="button"
                  className={`row${current ? " is-playing" : ""}`}
                  aria-disabled={note ? true : undefined}
                  onClick={() => (note ? undefined : current ? player.toggle() : play(i))}
                  aria-label={[i.title, i.cast.name, formatDuration(i.durationMs), resume ? `${formatClock(resume / 1000)}から` : null, note, current ? (player.playing ? "再生中" : "一時停止中") : null].filter(Boolean).join("、")}
                >
                  <Art src={i.artworkUrl} alt="" seed={i.title} />
                  <span style={{ minWidth: 0 }}>
                    <b>{i.title}</b>
                    <span className="sub">{note ?? [i.cast.name, formatDuration(i.durationMs), resume ? `${formatClock(resume / 1000)}から` : null].filter(Boolean).join("・")}</span>
                    {resume && !note ? <span className="bar" aria-hidden="true"><i style={{ width: `${(resume / i.durationMs) * 100}%` }} /></span> : null}
                  </span>
                  <span className="icon-btn" aria-hidden="true">{current && player.playing ? <Icon name="pause" /> : <Icon name="play" />}</span>
                </button>
                {playlists.enabled && i.grant === "active" ? (
                  <span className="pl-tools">
                    <button type="button" className="icon-btn" aria-haspopup="dialog" aria-label={`「${i.title}」をプレイリストに追加`} onClick={() => setAdding(i)}><Icon name="plus" size={20} /></button>
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul> : null}
        {cursor ? <div className="cta"><button className="btn ghost" type="button" disabled={loading} onClick={() => void load(cursor)}>もっと見る</button></div> : null}
        </div>
        </div>
      </main>
      {playlists.enabled ? <AddToPlaylistDialog item={adding} state={playlists} onClose={() => setAdding(null)} /> : null}
      <PlayerBar player={player} />
    </>
  );
}

// ------------------------------------------------------------------------------------- player
type Player = ReturnType<typeof usePlayer>;

function usePlayer() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [queue, setQueue] = useState<LibraryItem[]>([]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const expiresAt = useRef(0);
  const lastSync = useRef(0);
  const current = queue[index] ?? null;

  useEffect(() => {
    if (!audio.current) audio.current = new Audio();
    const a = audio.current;
    const on = () => setPlaying(!a.paused);
    const tick = () => setTime(a.currentTime);
    const meta = () => setDuration(a.duration || 0);
    a.addEventListener("play", on);
    a.addEventListener("pause", on);
    a.addEventListener("timeupdate", tick);
    a.addEventListener("loadedmetadata", meta);
    return () => {
      a.pause();
      a.removeEventListener("play", on);
      a.removeEventListener("pause", on);
      a.removeEventListener("timeupdate", tick);
      a.removeEventListener("loadedmetadata", meta);
    };
  }, []);

  useEffect(() => {
    document.body.style.setProperty("--player-h", current ? "88px" : "0px");
    return () => document.body.style.setProperty("--player-h", "0px");
  }, [current]);

  const save = useCallback((item: LibraryItem | null, sec: number) => {
    if (!item) return;
    lastSync.current = Date.now();
    void api("PUT", `/v1/progress/${item.trackId}`, { positionMs: Math.round(Math.min(item.durationMs, Math.max(0, sec * 1000))) }).catch(() => undefined);
  }, []);

  const attachSeq = useRef(0);
  const attach = useCallback(async (item: LibraryItem, startSec: number, autoplay: boolean) => {
    const a = audio.current;
    if (!a) return;
    // Only the latest request may touch the player: a slow ticket for the previous track must not
    // replace the one the listener has just switched to.
    const n = ++attachSeq.current;
    setError(null);
    try {
      const t = await api<MediaTicketResponse>("POST", "/v1/media/ticket", { trackId: item.trackId, purpose: "stream" });
      if (n !== attachSeq.current) return;
      // Remaining lifetime by the server's clock, counted on this device's clock (they may differ).
      expiresAt.current = Date.now() + (Date.parse(t.expiresAt) - (t.serverTime ? Date.parse(t.serverTime) : Date.now()));
      a.src = t.url;
      if (startSec > 0) a.addEventListener("loadedmetadata", () => { a.currentTime = startSec; }, { once: true });
      if (autoplay) await a.play();
    } catch (e) {
      if (n !== attachSeq.current) return;
      // play() refused without a tap (autoplay policy) or interrupted by the next load: not an error.
      if (e instanceof DOMException && (e.name === "NotAllowedError" || e.name === "AbortError")) return;
      setError(e instanceof ApiError && e.status === 403 ? "再生できません（返金済み・配信停止の可能性があります）。" : e instanceof ApiError ? errorText(e) : "再生を開始できませんでした。");
    }
  }, []);

  const playQueue = useCallback((items: LibraryItem[], i: number) => {
    const prev = queue[index];
    if (prev && audio.current) save(prev, audio.current.currentTime);
    setQueue(items);
    setIndex(i);
    const it = items[i];
    if (!it) return;
    const resume = it.positionMs && it.positionMs < it.durationMs - 5000 ? it.positionMs / 1000 : 0;
    setTime(resume);
    setDuration(it.durationMs / 1000);
    track({ name: "play_start", trackId: it.trackId });
    void attach(it, resume, true);
  }, [queue, index, save, attach]);

  const go = useCallback((i: number) => {
    const it = queue[i];
    if (!it) return;
    if (current && audio.current) save(current, audio.current.currentTime);
    setIndex(i);
    setTime(0);
    setDuration(it.durationMs / 1000);
    track({ name: "play_start", trackId: it.trackId });
    void attach(it, 0, true);
  }, [queue, current, save, attach]);

  // ticket renewal + periodic progress sync
  useEffect(() => {
    const id = setInterval(() => {
      const a = audio.current;
      if (!a || !current) return;
      if (!a.paused && Date.now() - lastSync.current > SYNC_MS) save(current, a.currentTime);
      if (expiresAt.current && expiresAt.current - Date.now() < RENEW_BEFORE_MS) {
        const at = a.currentTime;
        const wasPlaying = !a.paused;
        expiresAt.current = 0;
        void attach(current, at, wasPlaying);
      }
    }, 5000);
    return () => clearInterval(id);
  }, [current, save, attach]);

  useEffect(() => {
    const a = audio.current;
    if (!a) return;
    const ended = () => {
      if (current) track({ name: "play_complete", trackId: current.trackId });
      save(current, 0);
      if (index + 1 < queue.length) go(index + 1);
    };
    a.addEventListener("ended", ended);
    return () => a.removeEventListener("ended", ended);
  }, [current, index, queue.length, go, save]);

  return {
    current, playing, time, duration, error,
    hasPrev: index > 0, hasNext: index + 1 < queue.length,
    playQueue,
    toggle: () => {
      const a = audio.current;
      if (!a || !current) return;
      if (a.paused) a.play().catch(() => setError("再生を開始できませんでした。もう一度押してください。"));
      else {
        a.pause();
        save(current, a.currentTime);
      }
    },
    seek: (sec: number) => { if (audio.current) audio.current.currentTime = Math.max(0, Math.min(sec, duration || sec)); },
    skip: (d: number) => { const a = audio.current; if (a) a.currentTime = Math.max(0, Math.min(a.currentTime + d, a.duration || a.currentTime + d)); },
    prev: () => { const a = audio.current; if (a && (a.currentTime > 3 || index === 0)) a.currentTime = 0; else go(index - 1); },
    next: () => go(index + 1),
  };
}

function PlayerBar({ player: p }: { player: Player }) {
  if (!p.current) return null;
  const c = p.current;
  const chapter = c.chapters ? c.chapters[chapterIndexAt(c.chapters, p.time * 1000)] : undefined;
  return (
    <div className="player" role="region" aria-label="プレイヤー">
      <div className="now">
        <Art src={c.artworkUrl} alt="" seed={c.title} />
        <div style={{ minWidth: 0 }}>
          <b>{c.title}</b>
          <span className="sub">{p.error ?? (chapter ? `${c.cast.name}・${chapter.label}` : c.cast.name)}</span>
        </div>
      </div>
      <div className="ctl">
        <div className="btns">
          <button className="icon-btn wide" type="button" aria-label="前の曲・先頭へ" onClick={p.prev}><Icon name="prev" size={20} /></button>
          <button className="icon-btn" type="button" aria-label="15秒戻る" onClick={() => p.skip(-15)}><Icon name="back15" /></button>
          <button className="round light small" type="button" aria-label={p.playing ? "一時停止" : "再生"} onClick={p.toggle}><Icon name={p.playing ? "pause" : "play"} size={20} /></button>
          <button className="icon-btn wide" type="button" aria-label="15秒進む" onClick={() => p.skip(15)}><Icon name="fwd15" /></button>
          <button className="icon-btn wide" type="button" aria-label="次の曲" onClick={p.next} disabled={!p.hasNext}><Icon name="next" size={20} /></button>
        </div>
        <div className="seek">
          <span>{formatClock(p.time)}</span>
          <input type="range" min={0} max={Math.max(1, Math.floor(p.duration))} step={1} value={Math.floor(p.time)} onChange={(e) => p.seek(Number(e.target.value))} aria-label="再生位置" aria-valuetext={`${formatClock(p.time)} / ${formatClock(p.duration)}`} />
          <span>{formatClock(p.duration)}</span>
        </div>
      </div>
      <div className="right">
        <span className="sub">ストリーミング再生</span>
      </div>
      <div className="mini-progress" aria-hidden="true" style={{ width: `${p.duration ? Math.min(100, (p.time / p.duration) * 100) : 0}%` }} />
    </div>
  );
}
