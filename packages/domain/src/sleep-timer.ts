/**
 * Sleep timer (SPEC 4 / L02): 15/30/45/60/90 minutes or end-of-track, with a 5 s fade-out at the
 * end. Pure functions so the behaviour is unit-testable; the player only applies the volume.
 * Uses a monotonic clock supplied by the caller (not wall-clock time) so clock changes do not
 * shorten or extend the timer.
 */
export const SLEEP_TIMER_MINUTES = [15, 30, 45, 60, 90] as const;
export type SleepTimerChoice = { kind: "minutes"; minutes: (typeof SLEEP_TIMER_MINUTES)[number] } | { kind: "endOfTrack" };

export const FADE_MS = 5000;

export interface SleepTimerState {
  choice: SleepTimerChoice;
  /** monotonic ms when the timer was armed */
  armedAtMs: number;
}

export interface SleepTimerTick {
  /** 0..1 multiplier to apply on top of the user's volume */
  volume: number;
  /** true once playback must be paused */
  stop: boolean;
  /** remaining ms until stop (null when it depends on track end and is unknown) */
  remainingMs: number | null;
}

function fadeVolume(remainingMs: number): number {
  if (remainingMs >= FADE_MS) return 1;
  if (remainingMs <= 0) return 0;
  return remainingMs / FADE_MS;
}

export function tickSleepTimer(
  state: SleepTimerState,
  nowMs: number,
  track: { positionMs: number; durationMs: number },
): SleepTimerTick {
  let remainingMs: number | null;
  if (state.choice.kind === "minutes") {
    remainingMs = state.armedAtMs + state.choice.minutes * 60_000 - nowMs;
  } else {
    remainingMs = track.durationMs > 0 ? track.durationMs - track.positionMs : null;
  }
  if (remainingMs === null) return { volume: 1, stop: false, remainingMs: null };
  const clamped = Math.max(0, remainingMs);
  return { volume: fadeVolume(clamped), stop: clamped <= 0, remainingMs: clamped };
}
