/**
 * Design tokens — A 白 (ADR-0048, 2026-12-31; replaces the night ground and glass of ADR-0042 / ADR-0046
 * in the app). Paper ground on Home and the tab screens, ink text, one face (Noto Sans JP), no accent
 * colour (a mark that is needed is ink). The work page, the player and the photobook work page take the
 * colour of the work's image instead (`pageColor`, src/art-color.ts) with white text (`onArt`).
 * 8pt grid (UI rule 3), 44pt minimum tap targets (UI rule 6). Every text colour is ≥ 4.5:1 on its ground
 * (sub #6B6B6B on paper is 5.0:1).
 */
export const theme = {
  /** paper: the ground of Home and the tab screens */
  bg: "#F7F6F3",
  /** a white board (the chosen side of a segment, the log-out button, sheets, cards) */
  surface: "#FFFFFF",
  /** fill: search field, segment ground, secondary buttons */
  surface2: "#E9E7E2",
  fill: "#E9E7E2",
  /** a pressed row */
  hover: "#EFEDE8",
  line: "#E4E2DD",
  /** ink: text and the primary button */
  text: "#1A1A1A",
  /** body text that reads a touch softer than ink (descriptions, profiles): 12:1 */
  soft: "#333333",
  /** supporting text: 5.0:1 on paper */
  sub: "#6B6B6B",
  muted: "#6B6B6B",
  /** No accent colour (ADR-0048 §1): a mark that is needed is ink. */
  accent: "#1A1A1A",
  onAccent: "#FFFFFF",
  error: "#B3261E",
  danger: "#B3261E",
  /** caution text / marks on paper (≥ 4.5:1) */
  caution: "#7A5600",
  done: "#2F6B4F",
  /** behind photos and video only (photobook viewer, bonus video) */
  stage: "#000000",

  // Names kept for the screens written against the earlier tokens.
  card: "#FFFFFF",
  elevated: "#FFFFFF",
  border: "#E4E2DD",
  warnBg: "rgba(179,38,30,0.08)",

  radius: 10,
  /** cards / white boards */
  radiusLg: 12,
  /** the 写真集＋ボイス control panel (ADR-0048 §3) */
  radiusPanel: 18,
  /** artwork on shelves and rows (ADR-0048 見本): 4; photobook covers 2; the player 8; full-width none */
  radiusPhoto: 4,
  radiusArt: { large: 8, card: 4, small: 4, player: 8 },
  minTap: 44,
  space: (n: number) => n * 8,
  /** px (ADR-0048 §1): tab screen title 30, work title 22, featured title 19, section 17, body 13–15, sub 12, small 11 */
  font: { title: 30, display: 22, h1: 20, featured: 19, h2: 17, card: 13, body: 15, small: 12, tiny: 11, micro: 10 },
} as const;

/** Text on the work's colour (ADR-0048 §2): white, supporting text 72–86%, rules 16%. */
export const onArt = {
  text: "#FFFFFF",
  soft: "rgba(255,255,255,0.86)",
  sub: "rgba(255,255,255,0.72)",
  rule: "rgba(255,255,255,0.16)",
  /** the secondary pill on the work's colour */
  fill: "rgba(255,255,255,0.18)",
  /** a round button on the work's colour (the player's Like-sized buttons) */
  disc: "rgba(255,255,255,0.14)",
} as const;

/**
 * Glass (ADR-0048 §3): only these places, each with its own fill and blur. `solid` is what it becomes
 * without blur (Android, and "reduce transparency" on): the same colour, opaque.
 */
export const GLASS = {
  /** the mini player over paper */
  mini: { fill: "rgba(255,255,255,0.72)", solid: "#FFFFFF", blur: 20, tint: "light", shadow: "0px 1px 0px rgba(0,0,0,0.06), 0px 6px 20px rgba(0,0,0,0.08)" },
  /** round buttons over a photo or the work's colour (back, close, Like) */
  photo: { fill: "rgba(0,0,0,0.28)", solid: "#3B3733", blur: 12, tint: "dark", shadow: "" },
  /** the same over a bright photo */
  photoBright: { fill: "rgba(0,0,0,0.5)", solid: "#2B2824", blur: 12, tint: "dark", shadow: "" },
  /** the 写真集＋ボイス control panel */
  panel: { fill: "rgba(30,26,22,0.66)", solid: "#1E1A16", blur: 24, tint: "dark", shadow: "" },
} as const;
export type GlassKind = keyof typeof GLASS;

/** Kept for older call sites: the line between rows. */
export const glass = { line: theme.line, rule: theme.line } as const;

/** White and ink: the light disc / pill and what is written on it. */
export const LIGHT = "#FFFFFF";
export const ON_LIGHT = "#1A1A1A";

/**
 * Bundled faces (OFL, @expo-google-fonts): Noto Sans JP 400 / 500 / 700 only (ADR-0048 §1: one face,
 * English tab names included). React Native picks a face by family name, so the weight is chosen with
 * the family, never with fontWeight. The FONT_NUM names stay for numbers (with tabular figures).
 */
export const FONT_JP = "NotoSansJP_400Regular";
export const FONT_JP_MEDIUM = "NotoSansJP_500Medium";
export const FONT_JP_BOLD = "NotoSansJP_700Bold";
export const FONT_NUM = FONT_JP;
export const FONT_NUM_MEDIUM = FONT_JP_MEDIUM;
export const FONT_NUM_SEMIBOLD = FONT_JP_BOLD;
export const FONT_NUM_BOLD = FONT_JP_BOLD;

/** Tab bar (ADR-0048 §5): paper with a rule on top, text labels; this high above the home indicator. */
export const TAB_BAR_H = 50;
/** Mini player: 56 high, 12 from the sides and above the tab bar. */
export const MINI_PLAYER_H = 56;
export const MINI_PLAYER_GAP = 12;

/** Tab screens scroll under the mini player + tab bar; pad their content by this much (plus the home indicator). */
export const TAB_SCREEN_BOTTOM = TAB_BAR_H + MINI_PLAYER_H + MINI_PLAYER_GAP * 2 + 40;
