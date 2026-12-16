/**
 * Design tokens — B 誌面 (2026-12, decided with the operator over the UI comparison canvas).
 * Paper canvas, ink text, one accent (ink), hairline rules, no gradients, no purple.
 * Type: the system gothic only (no serif anywhere) and a single weight (400): hierarchy comes from
 * size, color and space, never from bold. 8pt grid, 44pt/48dp minimum tap targets.
 * Small text colors are ≥ 4.5:1 on bg, card and elevated (WCAG AA).
 */
export const theme = {
  bg: "#F6F4EF",
  card: "#FFFFFF",
  elevated: "#EEEBE4",
  text: "#1F1D24",
  sub: "#67625E",
  muted: "#6F6A64",
  accent: "#1F1D24",
  onAccent: "#FFFFFF",
  error: "#B3261E",
  warnBg: "#F8E9E6",
  border: "#DDD8CF",
  /** dark stage behind photos and video only (photobook viewer, bonus video) */
  stage: "#111014",
  radius: 12,
  radiusLg: 14,
  minTap: 48,
  space: (n: number) => n * 8,
  font: { display: 28, h1: 24, h2: 19, body: 15, small: 13, tiny: 11 },
} as const;

/** Tab screens scroll under the floating mini player + tab bar; pad their content by this much. */
export const TAB_SCREEN_BOTTOM = 170;
