/**
 * Design tokens — A+ 夜×すりガラス (ADR-0042, 2026-12-19): one night ground for every screen whatever
 * the device setting, frosted glass where something is framed (cards, tables, chips, round buttons,
 * the floating mini player and tab bar, the player panel), square artwork, and a smaller type scale.
 * No serif, no purple. 8pt grid (UI rule 3), 44pt minimum tap targets (UI rule 6).
 * Text colours are ≥ 4.5:1 on the ground (sub 7:1, muted 6:1).
 */
export const theme = {
  /** the ground: one near-black colour, never a pale one */
  bg: "#0C0C0E",
  /** a solid panel where glass cannot be used (and the fallback of glass) */
  surface: "#17171A",
  /** inputs and non-glass chips */
  surface2: "#1C1C20",
  /** a pressed row */
  hover: "#232327",
  line: "#26262B",
  text: "#F2F2F2",
  /** text on glass that should read a touch softer than `text` (chip labels, descriptions) */
  soft: "#BDBDC4",
  sub: "#9A9AA2",
  muted: "#8D8D95",
  accent: "#FF6A2B",
  onAccent: "#140602",
  error: "#FF5C6C",
  caution: "#F5C84C",
  done: "#7FD6B0",
  /** the second, blue-green glow on the home ground */
  teal: "#2F7F8F",
  /** behind photos and video only (photobook viewer, bonus video) */
  stage: "#000000",

  // Names kept for the screens written against the earlier tokens.
  card: "#17171A",
  elevated: "#1C1C20",
  border: "#26262B",
  warnBg: "rgba(255,92,108,0.12)",

  radius: 12,
  /** glass cards and tables */
  radiusLg: 20,
  /** artwork on cards (ADR-0042 3): large 18, card 12, list 8, player frame 32 */
  radiusPhoto: 12,
  radiusArt: { large: 18, card: 12, small: 8, player: 32 },
  minTap: 44,
  space: (n: number) => n * 8,
  /** px (ADR-0042 4) */
  font: { display: 21, h1: 20, h2: 17, card: 14, body: 14, small: 12, tiny: 11, micro: 10 },
} as const;

/** Glass recipes (ADR-0042 2). `solid` is what each turns into without blur / with reduce transparency. */
export const glass = {
  bg: "rgba(255,255,255,0.07)",
  line: "rgba(255,255,255,0.13)",
  /** 1px brighter top edge */
  top: "rgba(255,255,255,0.14)",
  /** row separators inside a glass table */
  rule: "rgba(255,255,255,0.08)",
  solid: "#17171A",
} as const;
export const glassStrong = {
  bg: "rgba(22,22,26,0.55)",
  line: "rgba(255,255,255,0.14)",
  top: "rgba(255,255,255,0.12)",
  solid: "rgba(22,22,26,0.94)",
} as const;

/**
 * Bundled faces (OFL, @expo-google-fonts): Noto Sans JP 400 / 500 / 700 for all Japanese text and
 * Inter for numbers (prices, times, counts) with tabular figures. React Native picks a face by family
 * name, so the weight is chosen with the family, never with fontWeight.
 */
export const FONT_JP = "NotoSansJP_400Regular";
export const FONT_JP_MEDIUM = "NotoSansJP_500Medium";
export const FONT_JP_BOLD = "NotoSansJP_700Bold";
export const FONT_NUM = "Inter_400Regular";
export const FONT_NUM_MEDIUM = "Inter_500Medium";
export const FONT_NUM_SEMIBOLD = "Inter_600SemiBold";
export const FONT_NUM_BOLD = "Inter_700Bold";

/** Floating tab bar: 66 high, 18 above the bottom edge (plus the home indicator). */
export const TAB_BAR_H = 66;
export const TAB_BAR_GAP = 18;
/** Floating mini player: 56 high, 8 above the tab bar. */
export const MINI_PLAYER_H = 56;

/** Tab screens scroll under the floating mini player + tab bar; pad their content by this much. */
export const TAB_SCREEN_BOTTOM = TAB_BAR_H + TAB_BAR_GAP + MINI_PLAYER_H + 8 + 24;
