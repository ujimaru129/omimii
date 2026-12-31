"use client";
import { chapterIndexAt, formatClock, formatDuration, type LibraryItem, type LibraryResponse, type MediaTicketResponse } from "@mimii/domain";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { pageColor } from "../art-color";
import { Art } from "../components";
import { Icon } from "../icons";
import { api, ApiError, errorText } from "./api";
import { ChapterList } from "./ChapterList";
import { AddToPlaylistDialog, PlaylistsTab, usePlaylists } from "./Playlists";
import { LibraryFiles } from "./Files";
import { LibraryPhotobooks } from "./Photobooks";
import { SceneLayers, useScenePhotos } from "./ScenePhotos";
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
  // the segment (ADR-0048 §5): 音声 / 写真集 / プレイリスト
  const [tab, setTab] = useState<"tracks" | "photobooks" | "playlists">("tracks");
  const [adding, setAdding] = useState<LibraryItem | null>(null);
  // the player stage at the top ("night window", ADR-0046 §3); closed, only the mini player bar is left
  const [stageOpen, setStageOpen] = useState(true);
  const [stageInView, setStageInView] = useState(false);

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
      <main className="wrap narrow proc lib-signed-out">
        <h1 className="screen-title">Library</h1>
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

  const tabs: { key: typeof tab; label: string }[] = [
    { key: "tracks", label: "音声" },
    { key: "photobooks", label: "写真集" },
    ...(playlists.enabled ? [{ key: "playlists" as const, label: `プレイリスト${playlists.items.length ? `（${playlists.items.length}）` : ""}` }] : []),
  ];
  const count = loading && !items.length ? "読み込み中…" : `${items.length}${cursor ? "以上" : ""} 本`;

  return (
    <>
      {/* ADR-0048 §5: 「Library」 30px, the segment, then the list */}
      <div className="wrap lib-top-wrap">
        <div className="lib-head">
          <h1 className="screen-title">Library</h1>
          <div className="segment-wrap">
            <div className="segment" role="group" aria-label="ライブラリの表示">
              {tabs.map((t) => <button key={t.key} type="button" aria-pressed={tab === t.key} onClick={() => setTab(t.key)}>{t.label}</button>)}
            </div>
          </div>
        </div>
      </div>
      {/* the playing work on its colour (ADR-0048 §5; ADR-0045: the photo of the scene for 写真集＋ボイス) and the controls */}
      {stageOpen ? <NowPlaying player={player} onClose={() => setStageOpen(false)} onInView={setStageInView} /> : null}
      <main className="wrap lib-main">
        {tab === "playlists" && playlists.enabled ? (
          <PlaylistsTab
            state={playlists}
            onPlay={(q, i) => player.playQueue(q, i)}
            currentTrackId={player.current?.trackId ?? null}
            playing={player.playing}
            onToggle={player.toggle}
          />
        ) : null}
        {tab === "photobooks" ? <LibraryPhotobooks empty={<EmptyState text="購入した写真集はまだありません。" href="/" action="作品を探す" />} /> : null}
        {/* W39: the tracks and the files are separate blocks with the large gap between them */}
        <div className="stack-lg" hidden={tab !== "tracks"}>
        <div className="stack">
        {/* W41: no sorting while there is nothing to sort */}
        <div className="lib-meta">
          <span>{count}</span>
          {items.length ? (
            <span className="lib-sort">
              {playable.length ? (
                <button type="button" className="lib-play" onClick={() => playable[0] && play(playable[0])}><Icon name="play" size={14} />すべて再生</button>
              ) : null}
              <button type="button" aria-pressed={sort === "purchased"} onClick={() => setSort("purchased")}>最近買った順</button>
              <button type="button" aria-pressed={sort === "played"} onClick={() => setSort("played")}>最近再生した順</button>
            </span>
          ) : null}
        </div>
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
        <LibraryFiles />
        </div>
      </main>
      {playlists.enabled ? <AddToPlaylistDialog item={adding} state={playlists} onClose={() => setAdding(null)} /> : null}
      <PlayerBar
        player={player}
        hidden={stageOpen && stageInView}
        onOpen={() => {
          setStageOpen(true);
          requestAnimationFrame(() => document.getElementById("now-playing")?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }));
        }}
      />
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
    index, count: queue.length,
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

/**
 * The player stage ("night window", ADR-0046 §3): the cover, or for 写真集＋ボイス the photo of the scene
 * being heard (ADR-0045), full bleed with dark gradients above and below and a slow zoom (none with
 * reduced motion). Over it: close and "photo only" glass circles, the position in the middle, ‹ › and
 * 「シーンに合わせる」 for the scene photos, and the strong-glass panel with the title, the cast, the
 * progress (ticks at the scenes, or at the chapters), the times and the controls.
 */
function NowPlaying({ player: p, onClose, onInView }: { player: Player; onClose: () => void; onInView: (v: boolean) => void }) {
  const c = p.current;
  const scene = useScenePhotos(c, p.time);
  const [photoOnly, setPhotoOnly] = useState(false);
  const [stage, setStage] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!stage) return;
    const io = new IntersectionObserver(([e]) => onInView(!!e && e.isIntersecting), { threshold: 0.35 });
    io.observe(stage);
    return () => { io.disconnect(); onInView(false); };
  }, [stage, onInView]);
  useEffect(() => setPhotoOnly(false), [c?.trackId]);
  if (!c) return null;

  const chapter = c.chapters ? c.chapters[chapterIndexAt(c.chapters, p.time * 1000)] : undefined;
  const durSec = p.duration || c.durationMs / 1000;
  const pct = durSec ? Math.min(100, (p.time / durSec) * 100) : 0;
  const marks = (scene.active ? scene.scenes.map((s) => s.startMs) : (c.chapters ?? []).map((x) => x.startMs)).filter((ms) => ms > 0 && ms < durSec * 1000);
  const where = scene.active
    ? scene.following ? "" : `写真 ${scene.shownIndex + 1} / ${scene.photos.length}`
    : p.count > 1 ? `${p.index + 1}曲目／${p.count}曲` : "再生中";
  const eyebrow = scene.active ? `写真集＋ボイス${scene.sceneNo ? ` ・ 場面 ${scene.sceneNo} / ${scene.scenes.length}` : ""}` : chapter ? chapter.label : null;

  // ADR-0048 §5: the stage takes the work's colour; 写真集＋ボイス shows the photo of the scene over it
  const ground = { "--work": pageColor(c) } as CSSProperties;
  return (
    <section id="now-playing" ref={setStage} style={ground} className={`np${scene.active ? " is-scene" : ""}${photoOnly ? " photo-only" : ""}`} aria-label={`再生中：${c.title}`}>
      {scene.active ? (
        <div className="np-media" onTouchStart={scene.swipe.onTouchStart} onTouchEnd={scene.swipe.onTouchEnd}>
          <SceneLayers layers={scene.layers} seed={c.title} />
          <div className="np-shade" aria-hidden="true" />
        </div>
      ) : null}
      <div className="np-top">
        <button type="button" className="np-round press" aria-label="プレイヤーを閉じる" onClick={onClose}><Icon name="down" size={22} /></button>
        <p className="np-where">{where}</p>
        {scene.active ? (
          <button type="button" className="np-round np-pill press" aria-pressed={photoOnly} onClick={() => setPhotoOnly((v) => !v)}>{photoOnly ? "操作を表示" : "写真だけを見る"}</button>
        ) : (
          <button type="button" className="np-round press" aria-pressed={photoOnly} aria-label={photoOnly ? "操作を表示" : "ジャケットだけを見る"} onClick={() => setPhotoOnly((v) => !v)}><Icon name="fullscreen" size={20} /></button>
        )}
      </div>
      {scene.active ? null : (
        <div key={c.trackId} className="np-cover"><Art src={c.artworkUrl} alt="" seed={c.title} /></div>
      )}
      {scene.active ? (
        <>
          <button type="button" className="np-round np-side prev press" aria-label="前の写真" disabled={!scene.canPrev} onClick={() => scene.go(-1)}><Icon name="left" size={22} /></button>
          <button type="button" className="np-round np-side next press" aria-label="次の写真" disabled={!scene.canNext} onClick={() => scene.go(1)}><Icon name="right" size={22} /></button>
          {scene.status ? <p className="np-status" role="status">{scene.status}</p> : null}
          {/* the photo's caption, read out while browsing (the scenes change it silently) */}
          <p className="visually-hidden" aria-live={scene.following ? "off" : "polite"}>{scene.shown ? scene.shown.alt : "表紙"}</p>
        </>
      ) : null}
      <div className="np-bottom">
        {scene.active && !scene.following ? (
          <button type="button" className="np-follow press" onClick={scene.follow}><Icon name="retry" size={14} />シーンに合わせる</button>
        ) : null}
        <div className="np-panel" role="group" aria-label="再生の操作" hidden={photoOnly}>
          {eyebrow ? <p className="np-eyebrow">{eyebrow}</p> : null}
          <h2 className="np-title" title={c.title}>{c.title}</h2>
          <p className={p.error ? "np-cast error" : "np-cast"} role={p.error ? "alert" : undefined}>{p.error ?? (chapter && scene.active ? `${c.cast.name}・${chapter.label}` : c.cast.name)}</p>
          <div className="np-seek">
            <div className="np-line" aria-hidden="true">
              <i style={{ width: `${pct}%` }} />
              {marks.map((ms) => <b key={ms} style={{ left: `${(ms / (durSec * 1000)) * 100}%` }} />)}
            </div>
            <input type="range" min={0} max={Math.max(1, Math.floor(durSec))} step={1} value={Math.floor(p.time)} onChange={(e) => p.seek(Number(e.target.value))} aria-label="再生位置" aria-valuetext={`${formatClock(p.time)} / ${formatClock(durSec)}`} />
          </div>
          <div className="np-times"><span>{formatClock(p.time)}</span><span>{formatClock(durSec)}</span></div>
          <div className="np-ctl">
            <button className="np-btn press" type="button" aria-label="15秒戻る" onClick={() => p.skip(-15)}><Icon name="back15" size={26} /></button>
            <button className="np-btn press" type="button" aria-label="前の曲・先頭へ" onClick={p.prev}><Icon name="prev" size={22} /></button>
            <button className="np-play press" type="button" aria-label={p.playing ? "一時停止" : "再生"} onClick={p.toggle}><Icon name={p.playing ? "pause" : "play"} size={40} /></button>
            <button className="np-btn press" type="button" aria-label="次の曲" onClick={p.next} disabled={!p.hasNext}><Icon name="next" size={22} /></button>
            <button className="np-btn press" type="button" aria-label="15秒進む" onClick={() => p.skip(15)}><Icon name="fwd15" size={26} /></button>
          </div>
          <p className="np-note">ストリーミング再生</p>
        </div>
      </div>
    </section>
  );
}

function PlayerBar({ player: p, hidden, onOpen }: { player: Player; hidden: boolean; onOpen: () => void }) {
  if (!p.current) return null;
  const c = p.current;
  const chapter = c.chapters ? c.chapters[chapterIndexAt(c.chapters, p.time * 1000)] : undefined;
  return (
    <div className="player" role="region" aria-label="プレイヤー" hidden={hidden}>
      <button type="button" className="now" onClick={onOpen} aria-label={`プレイヤーを開く：${c.title}`}>
        <Art src={c.artworkUrl} alt="" seed={c.title} />
        <span style={{ minWidth: 0 }}>
          <b>{c.title}</b>
          <span className="sub">{p.error ?? (chapter ? `${c.cast.name}・${chapter.label}` : c.cast.name)}</span>
        </span>
      </button>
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
