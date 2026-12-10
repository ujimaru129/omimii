import { type SleepTimerChoice, tickSleepTimer } from "@mimii/domain";
import { type AudioSource, setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

/**
 * Phase0 audio PoC (QA Phase0 / T15–T18). Everything here is UNVERIFIED on devices until the
 * checklist in docs/phase0/verification.md is executed with a development build.
 */
export interface PocSource {
  id: string;
  title: string;
  /** Either a direct PoC URL or a trackId that is resolved through /v1/media/ticket. */
  directUrl?: string;
  trackId?: string;
}

const RENEW_BEFORE_MS = 30_000;
/** Header mode keeps the ticket out of URLs (and therefore out of request logs). PoC toggles it. */
export const pocOptions = { headerTicket: true };
const PROGRESS_SYNC_MS = 15_000;
const now = () => performance.now(); // monotonic: wall-clock changes must not affect the timer

export function usePocPlayer(log: (line: string) => void) {
  const player = useAudioPlayer(null, { updateInterval: 500 });
  const status = useAudioPlayerStatus(player);
  const [source, setSource] = useState<PocSource | null>(null);
  const [timer, setTimer] = useState<{ choice: SleepTimerChoice; armedAtMs: number } | null>(null);
  const expiresAt = useRef<number | null>(null);
  const lastSync = useRef(0);
  const userVolume = useRef(1);

  useEffect(() => {
    // Background playback + exclusive focus (required for lock screen controls).
    // Interruptions (calls) pause via audio focus; headphone unplug pauses natively in expo-audio.
    setAudioModeAsync({ playsInSilentMode: true, shouldPlayInBackground: true, interruptionMode: "doNotMix" })
      .then(() => log("audio mode set"))
      .catch((e: unknown) => log(`audio mode error ${String(e)}`));
  }, [log]);

  const resolveSource = useCallback(async (s: PocSource): Promise<AudioSource> => {
    if (s.directUrl) {
      expiresAt.current = null;
      return { uri: s.directUrl, name: s.title };
    }
    if (!s.trackId) throw new Error("no source");
    const t = await api.mediaTicket(s.trackId);
    expiresAt.current = new Date(t.expiresAt).getTime();
    log(`ticket ok (${pocOptions.headerTicket ? "header" : "url"} mode), expires ${t.expiresAt}`);
    return pocOptions.headerTicket ? { uri: t.stream.url, headers: t.stream.headers, name: s.title } : { uri: t.url, name: s.title };
  }, [log]);

  const load = useCallback(async (s: PocSource, resumeSec = 0) => {
    player.replace(await resolveSource(s));
    if (resumeSec > 0) await player.seekTo(resumeSec);
    player.play();
    player.setActiveForLockScreen(true, { title: s.title, artist: "PoC test tone" }, {
      showSeekBackward: true, showSeekForward: true, seekBackwardIntervalSeconds: 15, seekForwardIntervalSeconds: 15,
    });
    setSource(s);
    log(`loaded ${s.title} at ${resumeSec}s`);
  }, [player, resolveSource, log]);

  // Renew the short-lived ticket before it expires and continue from the same position (T15).
  const renew = useCallback(async (reason: string) => {
    if (!source?.trackId) return;
    const pos = player.currentTime;
    const wasPlaying = player.playing;
    const t0 = now();
    player.replace(await resolveSource(source));
    await player.seekTo(pos);
    if (wasPlaying) player.play();
    log(`ticket renewed (${reason}) at ${pos.toFixed(1)}s in ${(now() - t0).toFixed(0)}ms`);
  }, [player, resolveSource, source, log]);

  useEffect(() => {
    const id = setInterval(() => {
      // ticket renewal
      if (expiresAt.current && Date.now() > expiresAt.current - RENEW_BEFORE_MS) {
        expiresAt.current = null;
        renew("expiry").catch((e: unknown) => log(`renew failed ${String(e)}`));
      }
      // sleep timer with 5 s fade (T18)
      if (timer) {
        const tick = tickSleepTimer(timer, now(), { positionMs: player.currentTime * 1000, durationMs: player.duration * 1000 });
        player.volume = userVolume.current * tick.volume;
        if (tick.stop) {
          player.pause();
          player.volume = userVolume.current;
          setTimer(null);
          log("sleep timer stopped playback");
        }
      }
      // progress sync every 15 s while playing
      if (source?.trackId && player.playing && now() - lastSync.current > PROGRESS_SYNC_MS) {
        lastSync.current = now();
        api.saveProgress(source.trackId, Math.floor(player.currentTime * 1000)).catch(() => undefined);
      }
    }, 250);
    return () => clearInterval(id);
  }, [player, renew, timer, source, log]);

  // Sync progress on pause.
  useEffect(() => {
    if (!status.playing && source?.trackId && status.currentTime > 0) {
      api.saveProgress(source.trackId, Math.floor(status.currentTime * 1000)).catch(() => undefined);
    }
  }, [status.playing, status.currentTime, source]);

  return {
    status,
    source,
    timer,
    load,
    renew,
    play: () => player.play(),
    pause: () => player.pause(),
    skip: (sec: number) => player.seekTo(Math.max(0, Math.min(player.duration, player.currentTime + sec))),
    seekFraction: (f: number) => player.seekTo(player.duration * f),
    armTimer: (choice: SleepTimerChoice | null) => setTimer(choice ? { choice, armedAtMs: now() } : null),
  };
}
