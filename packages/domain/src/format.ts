/**
 * Display helpers shared by the app and the web storefront.
 * Prices in the app must come from the store SDK; formatYen is for the web (Stripe) price only.
 */
export function formatDuration(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min}分`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m ? `${h}時間${m}分` : `${h}時間`;
}

export function formatClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, "0");
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export const KIND_LABEL = { short: "シングル", story: "セット", sleep: "ロング", premium: "写真集＋ボイス", photobook: "写真集" } as const;
/** Short English labels set in Latin type on photo cards (decorative; the Japanese label is what is read out). */
export const KIND_LABEL_EN = { short: "SINGLE", story: "SET", sleep: "LONG", premium: "PHOTO + VOICE", photobook: "PHOTOBOOK" } as const;

/**
 * Short "how much is in it" text for a catalog item: listening time, or the page count for a
 * photobook-only product (it has no audio, ADR-0020).
 */
export function itemLengthLabel(p: { kind: keyof typeof KIND_LABEL; durationMs: number; photoCount?: number | undefined; pageCount?: number | undefined }): string {
  // Pages, a spread counted as 2 (photobookPagesLabel); photoCount only for an older server.
  if (p.kind === "photobook") return `${p.pageCount ?? p.photoCount ?? 0}ページ`;
  return formatDuration(p.durationMs);
}

export function formatYen(amount: number): string {
  return `¥${amount.toLocaleString("ja-JP")}`;
}
