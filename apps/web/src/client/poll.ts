"use client";
import { PHOTOBOOK_PREPARING_POLL_MS } from "@mimii/domain";
import { useEffect, useRef } from "react";

/** About 10 minutes of asking: the copies are normally ready within a minute. Reloading starts again. */
export const PREPARING_MAX_POLLS = 40;

/**
 * Asks again while the buyer's copies are being made: every 4 s at first, slower after a while (at
 * most 30 s), and not at all after PREPARING_MAX_POLLS (an open tab must not call the API forever).
 * `data` is the last response: each new one schedules the next look.
 */
export function usePreparingPoll(active: boolean, data: unknown, refresh: () => unknown): void {
  const tries = useRef(0);
  useEffect(() => {
    if (!active) {
      tries.current = 0;
      return;
    }
    if (tries.current >= PREPARING_MAX_POLLS) return;
    const delay = Math.min(30_000, PHOTOBOOK_PREPARING_POLL_MS * Math.max(1, Math.floor(tries.current / 5)));
    const t = setTimeout(() => {
      tries.current += 1;
      void refresh();
    }, delay);
    return () => clearTimeout(t);
  }, [active, data, refresh]);
}
