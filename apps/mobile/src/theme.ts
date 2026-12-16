/**
 * Design tokens — D (2026-12, chosen by the operator on the UI mock canvas): the shop screens are
 * "C 誌面" (paper, ink, photo-led cards, MARUMIE MAGAZINE), listening is "B ナイト" (night ground with
 * slow red / lime / cream light, MARUMIE CAMERA). No serif, no purple, one weight (400): hierarchy
 * comes from size, colour, letter-spacing and photos. 8pt grid, 44pt/48dp minimum tap targets.
 * Small text colours are ≥ 4.5:1 on their grounds (WCAG AA).
 */
export const theme = {
  bg: "#F8F6EF",
  card: "#FFFFFF",
  elevated: "#EFEBE3",
  text: "#1A1A1A",
  sub: "#6B675F",
  muted: "#6B675F",
  accent: "#1A1A1A",
  onAccent: "#F8F6EF",
  error: "#B3261E",
  warnBg: "#F8E9E6",
  border: "#E3DED5",
  /** small English labels in the header (red on paper, 5.3:1) */
  brandRed: "#B8322F",
  /** NEW badges and the arrow disc on primary buttons (always with ink on top) */
  lime: "#DDE768",
  /** dark stage behind photos and video only (photobook viewer, bonus video) */
  stage: "#0E0E10",
  radius: 12,
  radiusLg: 14,
  /** photos and photo cards */
  radiusPhoto: 6,
  minTap: 48,
  space: (n: number) => n * 8,
  font: { display: 28, h1: 24, h2: 19, body: 15, small: 13, tiny: 11 },
} as const;

/** The listening side (player): always night, whatever the device setting. */
export const night = {
  bg: "#0E0E10",
  text: "#F8F6EF",
  /** paper at ~68% on night (8:1) */
  sub: "#ADABA6",
  line: "#2A2A2D",
  glass: "rgba(28,28,30,0.55)",
  glassLine: "rgba(248,246,239,0.16)",
  lime: "#DDE768",
  red: "#D74343",
} as const;

/**
 * Bundled faces (OFL, assets/fonts): Noto Sans JP for all text, Jost only for short English labels
 * ("NEW RELEASE", "PREVIEW"). One weight each. Same stack as the MARUMIE apps.
 */
export const FONT_JP = "NotoSansJP";
export const FONT_LATIN = "Jost";

/** Tab screens scroll under the floating mini player + tab bar; pad their content by this much. */
export const TAB_SCREEN_BOTTOM = 170;
