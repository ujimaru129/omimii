import { type Chapter, type SleepTimerChoice, tickSleepTimer } from "@mimii/domain";
import { type AudioSource, setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";
import { track } from "./analytics";
import { api, ApiError } from "./api";
import { onSignOut } from "./auth";
import { useDownloads } from "./downloads";
import { errorMessage } from "./hooks";
import { previewMode } from "./preview/mode";

/**
 * Player (L02 + mini player). Source order: valid offline download → streamed ticket (header mode,
 * renewed 30 s before expiry at the same position). Position is saved every 15 s and on pause/stop.
 * Background playback, lock screen, interruptions and headphone unplug rely on expo-audio and are
 * UNVERIFIED on devices (Phase0 checklist D1–D11); the API here stays the same if the engine changes.
 */
export interface QueueItem {
  trackId: string;
  title: string;
  castName: string;
  artworkUrl: string | null;
  /** The work's colour (ADR-0048 §2), the player's ground; null/absent = derived from the title. */
  artColor?: string | null;
  durationMs: number;
  /** Long-form breakdown / jump points (ADR-0015). */
  chapters?: Chapter[] | null;
}
export type RepeatMode = "off" | "all" | "one";

interface PlayerApi {
  queue: QueueItem[];
  index: number;
  current: QueueItem | null;
  playing: boolean;
  loading: boolean;
  positionSec: number;
  durationSec: number;
  offline: boolean;
  error: string | null;
  repeat: RepeatMode;
  sleep: { choice: SleepTimerChoice; remainingMs: number | null } | null;
  playQueue: (items: QueueItem[], startIndex: number, startMs?: number) => void;
  toggle: () => void;
  seekTo: (sec: number) => void;
  skip: (deltaSec: number) => void;
  next: () => void;
  prev: () => void;
  stop: () => void;
  setRepeat: (r: RepeatMode) => void;
  setSleep: (c: SleepTimerChoice | null) => void;
}

const RENEW_BEFORE_MS = 30_000;
const PROGRESS_SYNC_MS = 15_000;
const now = () => performance.now(); // monotonic clock for the sleep timer

const Ctx = createContext<PlayerApi | null>(null);

export function PlayerProvider({ children }: { children: ReactNode }) {
  const downloads = useDownloads();
  const player = useAudioPlayer(null, { updateInterval: 500 });
  const status = useAudioPlayerStatus(player);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [index, setIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [offline, setOffline] = useState(false);
  const [repeat, setRepeat] = useState<RepeatMode>("off");
  const [sleepState, setSleepState] = useState<{ choice: SleepTimerChoice; armedAtMs: number } | null>(null);
  const [sleepRemaining, setSleepRemaining] = useState<number | null>(null);
  const expiresAt = useRef<number | null>(null);
  const lastSync = useRef(0);
  const loadSeq = useRef(0);
  /** Resume position applied once the new source has loaded (a seek right after replace() is dropped). */
  const pendingSeek = useRef<number | null>(null);
  const seekTries = useRef(0);
  const current = queue[index] ?? null;

  useEffect(() => {
    // Background playback + exclusive audio focus (lock screen controls need it).
    setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: "doNotMix" }).catch(() => undefined);
  }, []);

  const saveProgress = useCallback((item: QueueItem | null, sec: number) => {
    if (!item) return;
    lastSync.current = Date.now();
    // Best effort: offline or expired sessions just skip; the next sync catches up.
    void api.saveProgress(item.trackId, Math.min(item.durationMs, Math.max(0, Math.round(sec * 1000)))).catch(() => undefined);
  }, []);

  const resolve = useCallback(async (item: QueueItem): Promise<AudioSource & object> => {
    const local = await downloads.localSource(item.trackId);
    if (local && "error" in local) throw new Error(local.error);
    if (local) {
      expiresAt.current = null;
      setOffline(true);
      return { uri: local.uri, name: item.title };
    }
    setOffline(false);
    const t = await api.mediaTicket(item.trackId);
    expiresAt.current = Date.parse(t.expiresAt);
    // Header mode keeps the ticket out of URLs/logs. The browser preview cannot send headers.
    return previewMode || Platform.OS === "web" ? { uri: t.url, name: item.title } : { uri: t.stream.url, headers: t.stream.headers, name: item.title };
  }, [downloads]);

  const load = useCallback(async (items: QueueItem[], i: number, startMs = 0, autoplay = true) => {
    const item = items[i];
    if (!item) return;
    const seq = ++loadSeq.current;
    setError(null);
    setLoading(true);
    try {
      const source = await resolve(item);
      if (seq !== loadSeq.current) return;
      const startSec = startMs > item.durationMs - 10_000 ? 0 : startMs / 1000; // finished → from the top
      pendingSeek.current = startSec > 0 ? startSec : null;
      seekTries.current = 0;
      player.replace(source);
      if (autoplay) player.play();
      if (Platform.OS !== "web") {
        // The lock screen only takes a real URL for the artwork. Images bundled
        // with the app (the sample app's pictures) come back as a resource name
        // in a release build ("assets_sample_photo05"), which the native side
        // rejects; those go without artwork. A failure here must never stop the
        // sound, so it is caught on its own.
        const art = item.artworkUrl && /^(https?|file):\/\//i.test(item.artworkUrl) ? item.artworkUrl : null;
        try {
          player.setActiveForLockScreen(true, { title: item.title, artist: item.castName, ...(art ? { artworkUrl: art } : {}) }, {
            showSeekBackward: true, showSeekForward: true, seekBackwardIntervalSeconds: 15, seekForwardIntervalSeconds: 15,
          });
        } catch {
          // Playback goes on without the lock-screen controls.
        }
      }
    } catch (e) {
      if (seq !== loadSeq.current) return;
      player.pause();
      setError(
        e instanceof ApiError && e.status === 403
          ? "再生できません。返金済み、または配信が停止されている可能性があります。"
          : e instanceof ApiError
            ? errorMessage(e)
            : e instanceof Error && !(e instanceof TypeError)
              ? e.message
              : "再生を開始できませんでした。通信状況を確認して再試行してください。",
      );
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [player, resolve]);

  // Apply the resume position once the new source reports a duration; retry on the next status
  // updates until the position sticks (engines drop seeks issued before the media is ready).
  useEffect(() => {
    const p = pendingSeek.current;
    if (p == null || !status.isLoaded || !(status.duration > 0)) return;
    if (Math.abs(status.currentTime - p) < 2 || seekTries.current >= 8) {
      pendingSeek.current = null;
      seekTries.current = 0;
      return;
    }
    seekTries.current += 1;
    void player.seekTo(Math.min(p, status.duration - 1));
  }, [status.isLoaded, status.duration, status.currentTime, player]);

  const playQueue = useCallback((items: QueueItem[], startIndex: number, startMs = 0) => {
    saveProgress(queue[index] ?? null, status.currentTime);
    setQueue(items);
    setIndex(startIndex);
    const item = items[startIndex];
    if (item) track({ name: "play_start", trackId: item.trackId });
    void load(items, startIndex, startMs);
  }, [load, saveProgress, queue, index, status.currentTime]);

  const goTo = useCallback((i: number) => {
    saveProgress(current, status.currentTime);
    setIndex(i);
    const item = queue[i];
    if (item) track({ name: "play_start", trackId: item.trackId });
    void load(queue, i);
  }, [current, load, queue, saveProgress, status.currentTime]);

  const stop = useCallback(() => {
    saveProgress(current, status.currentTime);
    loadSeq.current++;
    player.pause();
    if (Platform.OS !== "web") player.clearLockScreenControls();
    setQueue([]);
    setIndex(0);
    setSleepState(null);
    setError(null);
  }, [current, player, saveProgress, status.currentTime]);

  // Ticket renewal before expiry, at the same position (T15).
  useEffect(() => {
    if (!current || expiresAt.current === null || !status.playing) return;
    if (Date.now() > expiresAt.current - RENEW_BEFORE_MS) {
      expiresAt.current = null;
      void load(queue, index, status.currentTime * 1000);
    }
  }, [status.currentTime, status.playing, current, load, queue, index]);

  // Periodic progress sync while playing.
  useEffect(() => {
    if (status.playing && Date.now() - lastSync.current > PROGRESS_SYNC_MS) saveProgress(current, status.currentTime);
  }, [status.currentTime, status.playing, current, saveProgress]);

  // Sleep timer with a 5 s fade (T18). Uses a monotonic clock.
  useEffect(() => {
    if (!sleepState) {
      setSleepRemaining(null);
      return;
    }
    const tick = tickSleepTimer(sleepState, now(), { positionMs: status.currentTime * 1000, durationMs: (status.duration || 0) * 1000 });
    setSleepRemaining(tick.remainingMs);
    player.volume = tick.volume;
    if (tick.stop) {
      player.pause();
      saveProgress(current, status.currentTime);
      setSleepState(null);
      player.volume = 1;
    }
  }, [status.currentTime, status.duration, sleepState, player, current, saveProgress]);

  // End of track: repeat / next / stop.
  useEffect(() => {
    if (!status.didJustFinish || !current) return;
    track({ name: "play_complete", trackId: current.trackId });
    saveProgress(current, current.durationMs / 1000);
    if (sleepState?.choice.kind === "endOfTrack") {
      setSleepState(null);
      return;
    }
    if (repeat === "one") {
      void player.seekTo(0).then(() => player.play());
    } else if (index + 1 < queue.length) {
      goTo(index + 1);
    } else if (repeat === "all" && queue.length > 0) {
      goTo(0);
    }
    // Runs on the finish edge only; the other values are read at that moment.
  }, [status.didJustFinish]);

  useEffect(() => onSignOut(() => stop()), [stop]);

  const value = useMemo<PlayerApi>(() => ({
    queue,
    index,
    current,
    playing: status.playing,
    loading: loading || (status.isBuffering && !status.playing && Boolean(current)),
    positionSec: status.currentTime,
    durationSec: status.duration || (current ? current.durationMs / 1000 : 0),
    offline,
    error,
    repeat,
    sleep: sleepState ? { choice: sleepState.choice, remainingMs: sleepRemaining } : null,
    playQueue,
    toggle: () => {
      if (!current) return;
      if (error) return void load(queue, index, status.currentTime * 1000);
      if (status.playing) {
        player.pause();
        saveProgress(current, status.currentTime);
      } else {
        player.play();
      }
    },
    seekTo: (sec) => void player.seekTo(Math.max(0, sec)),
    skip: (d) => void player.seekTo(Math.min(Math.max(0, status.currentTime + d), status.duration || Infinity)),
    next: () => {
      if (index + 1 < queue.length) goTo(index + 1);
      else if (repeat === "all" && queue.length) goTo(0);
    },
    prev: () => {
      if (status.currentTime > 3 || index === 0) void player.seekTo(0);
      else goTo(index - 1);
    },
    stop,
    setRepeat,
    setSleep: (c) => {
      player.volume = 1;
      setSleepState(c ? { choice: c, armedAtMs: now() } : null);
    },
  }), [queue, index, current, status.playing, status.isBuffering, status.currentTime, status.duration, loading, offline, error, repeat, sleepState, sleepRemaining, playQueue, player, load, saveProgress, goTo, stop]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePlayer(): PlayerApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("PlayerProvider missing");
  return v;
}
