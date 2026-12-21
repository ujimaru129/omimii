/**
 * Shared look for app and web (no platform code here).
 * Placeholder artwork until approved images exist: a sound-ripple motif whose colors and origin
 * are derived from a seed (title / name), so the same work looks the same on every surface.
 * `glow` is the hue used for page header gradients (product, cast, player).
 */
export interface ArtTint {
  bg: string;
  fg: string;
  glow: string;
  /** ripple origin, 0..1 of the width/height */
  ox: number;
  oy: number;
}

const PALETTE: Omit<ArtTint, "ox" | "oy">[] = [
  { bg: "#2B2150", fg: "#B9A0FF", glow: "#5B3FD0" },
  { bg: "#1C2A4A", fg: "#8FB8FF", glow: "#2F5FC4" },
  { bg: "#173B37", fg: "#79E0C6", glow: "#1F7F6E" },
  { bg: "#43203A", fg: "#FF9FCB", glow: "#A33A78" },
  { bg: "#3D3119", fg: "#F2C878", glow: "#9A6E1E" },
  { bg: "#3A1E24", fg: "#FF9A8A", glow: "#A3402F" },
];

export function hashSeed(seed: string): number {
  let h = 0;
  for (const ch of seed) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  return h;
}

export function artTint(seed: string): ArtTint {
  const h = hashSeed(seed);
  const base = PALETTE[h % PALETTE.length] ?? { bg: "#2B2150", fg: "#B9A0FF", glow: "#5B3FD0" };
  const corner = (h >>> 3) % 4;
  return { ...base, ox: corner % 2 ? 0.72 : 0.28, oy: corner < 2 ? 0.7 : 0.3 };
}

/**
 * Typographic jacket (B 誌面, 2026-12): until approved images exist, a work's placeholder is a quiet
 * paper-toned square with its title set in type. Four neutral tones only (no purple, no gradients);
 * the tone is derived from a seed so a work looks the same on every surface.
 */
export interface JacketTone {
  bg: string;
  /** title */
  fg: string;
  /** label, cast, duration */
  sub: string;
  /** hairline */
  rule: string;
  /** A+ (ADR-0042): the colour a work without an image glows in, on the night ground */
  glow: string;
}
export const JACKET_TONES: readonly JacketTone[] = [
  { bg: "#E5E0D7", fg: "#24211C", sub: "#5A5348", rule: "#CCC4B7", glow: "#FF6A2B" },
  { bg: "#DDE2DE", fg: "#1F2622", sub: "#505A54", rule: "#C2CAC4", glow: "#2F8F9F" },
  { bg: "#EAE2D9", fg: "#2B241E", sub: "#5F5348", rule: "#D3C7BA", glow: "#D99A45" },
  { bg: "#DEE0E4", fg: "#1E2128", sub: "#525760", rule: "#C4C8CF", glow: "#3FA88A" },
];
export function jacketTone(seed: string): JacketTone {
  return JACKET_TONES[hashSeed(seed) % JACKET_TONES.length] ?? (JACKET_TONES[0] as JacketTone);
}

/**
 * Legal pages. 利用規約 and 特定商取引法に基づく表記 are full draft texts (legal.ts, ADR-0025).
 * Privacy and contact stay outlines until the operator writes them (docs/operator-setup.md 1);
 * unfilled items must stay visibly marked, never invented.
 */
export type LegalDocId = "terms" | "privacy" | "tokushoho" | "contact";
export const LEGAL_TITLES: Record<LegalDocId, string> = {
  terms: "利用規約",
  privacy: "プライバシーポリシー",
  tokushoho: "特定商取引法に基づく表記",
  contact: "お問い合わせ",
};
export const LEGAL_OUTLINES: Record<"contact", { sections: { heading: string; items: string[] }[] }> = {
  contact: {
    sections: [{ heading: "お問い合わせの前に", items: ["購入が反映されない：アプリは「Me」タブの「購入の復元」、Web は購入完了画面の再読み込みをお試しください", "返金：アプリで購入した作品は購入したストア（App Store / Google Play）で手続きします。Web で購入した作品の不具合・誤購入は、注文番号を添えてお問い合わせください（誤購入は購入日を含めて 7 日以内）", "お問い合わせの際は、表示されている「サポートID」または注文番号をお知らせください"] }],
  },
};
export const LEGAL_PENDING_NOTE = "本文は運営者が作成・確認中です。以下は掲載予定の項目です（運営者確認待ち）。";
