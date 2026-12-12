/**
 * Design tokens (SPEC 3). Near-black canvas, plain gothic type, pill buttons, color washes taken from the
 * artwork tint (see @mimii/domain artTint), 8pt grid, 44pt/48dp minimum tap targets.
 * Shared in spirit with apps/web/app/globals.css.
 */
export const theme = {
  bg: "#0B0B10",
  card: "#18181F",
  elevated: "#24242D",
  text: "#FFFFFF",
  sub: "#A9A9B8",
  muted: "#8E8E9A", // ≥ 4.5:1 on bg, card and elevated (WCAG AA)
  accent: "#B9A0FF",
  onAccent: "#0B0B10",
  error: "#FF8F86",
  warnBg: "#3A1F24",
  border: "#2B2B36",
  radius: 8,
  radiusLg: 14,
  minTap: 48,
  space: (n: number) => n * 8,
  font: { display: 30, h1: 26, h2: 21, body: 15, small: 13, tiny: 11 },
} as const;

/** Tab screens scroll under the floating mini player + tab bar; pad their content by this much. */
export const TAB_SCREEN_BOTTOM = 170;
