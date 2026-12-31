import { pageArtColor } from "@mimii/domain";

/**
 * The work's colour (ADR-0048 §2): the ground of the work page, the player and the photobook work
 * page. The server computes it from the image when the image is received and the catalog returns it
 * as `artColor` (`#RRGGBB`, already dark enough for white text; null until computed). Without it,
 * `pageArtColor` gives the work's `jacketTone` darkened by the same rule (white text ≥ 4.5:1).
 *
 * `artColor` is read loosely so screens can pass any object with a title (a queue item, a tile).
 */
export function pageColor(item: { title: string; artColor?: string | null } | { title: string }): string {
  return pageArtColor((item as { artColor?: string | null }).artColor ?? null, item.title);
}

/** A darker shade of the work's colour (behind samples while they load): `k` of each channel. */
export function shade(hex: string, k: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * k))).toString(16).padStart(2, "0");
  return `#${c((n >> 16) & 255)}${c((n >> 8) & 255)}${c(n & 255)}`.toUpperCase();
}

/** The work's colour with an alpha (the top of the fade under a full-width image). */
export function alpha(hex: string, a: number): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
