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

export const KIND_LABEL = { short: "単品", story: "セット", sleep: "睡眠", premium: "写真集＋ボイス" } as const;

export function formatYen(amount: number): string {
  return `¥${amount.toLocaleString("ja-JP")}`;
}
