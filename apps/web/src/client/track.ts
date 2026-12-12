"use client";
import type { AnalyticsEvent } from "@mimii/domain";

/**
 * Anonymous funnel counts (POST /api/v1/events). Sends only the event name and the product or
 * track id: no cookie, no user or device id, no URL. The server keeps daily totals only.
 * Browsers that send Global Privacy Control or Do Not Track send nothing.
 */
const queue: AnalyticsEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let hooked = false;

function optedOut(): boolean {
  const n = navigator as Navigator & { globalPrivacyControl?: boolean; doNotTrack?: string | null };
  return n.globalPrivacyControl === true || n.doNotTrack === "1";
}

function flush() {
  timer = null;
  if (!queue.length) return;
  const body = JSON.stringify({ platform: "web", events: queue.splice(0, 20) });
  const blob = new Blob([body], { type: "application/json" });
  if (!navigator.sendBeacon?.("/api/v1/events", blob)) {
    void fetch("/api/v1/events", { method: "POST", body, headers: { "content-type": "application/json" }, keepalive: true }).catch(() => undefined);
  }
  if (queue.length) timer = setTimeout(flush, 1000);
}

export function track(e: AnalyticsEvent): void {
  if (typeof window === "undefined" || optedOut()) return;
  queue.push(e);
  if (!hooked) {
    hooked = true;
    addEventListener("pagehide", flush);
  }
  timer ??= setTimeout(flush, 3000);
}
