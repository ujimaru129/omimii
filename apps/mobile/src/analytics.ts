import type { AnalyticsEvent } from "@mimii/domain";
import { AppState, Platform } from "react-native";
import { config } from "./config";
import { previewMode } from "./preview/mode";

/**
 * Anonymous funnel counts (POST /v1/events): event name + product or track id only. No token, no
 * user or device id; the server keeps daily totals. Batched; lost events are acceptable.
 * Nothing is sent in preview mode (sample data).
 */
const queue: AnalyticsEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
const platform = Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : "web";

function flush() {
  timer = null;
  if (!queue.length) return;
  const events = queue.splice(0, 20);
  void fetch(`${config.apiBaseUrl}/v1/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ platform, events }),
  }).catch(() => undefined);
  if (queue.length) timer = setTimeout(flush, 1000);
}

AppState.addEventListener("change", (s) => {
  if (s !== "active") flush();
});

export function track(e: AnalyticsEvent): void {
  if (previewMode || !config.apiBaseUrl) return;
  queue.push(e);
  timer ??= setTimeout(flush, 5000);
}
