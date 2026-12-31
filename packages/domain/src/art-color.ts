import { z } from "zod";
import { jacketTone } from "./design";

/**
 * Artwork colour (ADR-0048 §2): one colour per work, taken from its image and used as the ground of
 * the product page, the player and the photobook page. The average colour of the lower part of the
 * visible image (a square crop for audio artwork, a 2:3 crop for a photobook cover), darkened with
 * its hue kept until white text on it has a contrast of at least 4.5:1 (WCAG 2.x).
 *
 * Pure maths only: reading the image (sharp) is in jobs/transcode (art-color.ts), which stores the
 * result in tracks.art_color / photos.art_color; the catalog API returns it as `artColor`.
 */

/** `#RRGGBB`, upper case. What the API returns as `artColor` (null when not computed yet). */
export const ART_COLOR_PATTERN = /^#[0-9A-F]{6}$/;
export const ArtColor = z.string().regex(ART_COLOR_PATTERN);
export type ArtColor = z.infer<typeof ArtColor>;

/** White text on the artwork colour needs at least this contrast (WCAG AA, normal text). */
export const ART_COLOR_MIN_CONTRAST = 4.5;
/** The part of the visible image the colour is taken from: its bottom quarter. */
export const ART_COLOR_BOTTOM_FRACTION = 0.25;
/** Visible shape of each image: audio artwork is square, a photobook cover is 2:3 (width / height). */
export const ART_ASPECT = { square: 1, cover: 2 / 3 } as const;
export type ArtAspect = keyof typeof ART_ASPECT;

export type Rgb = readonly [number, number, number];

export function parseHexColor(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m?.[1]) throw new Error(`not a #RRGGBB colour: ${hex}`);
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

export function toHexColor(rgb: Rgb): string {
  return `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

/** sRGB channel (0..255) to linear light (0..1). */
function linear(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** Linear light (0..1) back to an sRGB channel (0..255, not rounded). */
function encode(l: number): number {
  const c = l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, c * 255));
}

/** WCAG relative luminance (0 black .. 1 white). */
export function relativeLuminance(color: string | Rgb): number {
  const [r, g, b] = typeof color === "string" ? parseHexColor(color) : color;
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** WCAG contrast ratio between two colours (1..21). */
export function contrastRatio(a: string | Rgb, b: string | Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const WHITE: Rgb = [255, 255, 255];

/**
 * Darkens a colour, keeping its hue (and HSV saturation: all three channels are scaled by the same
 * factor; a nearly grey colour can shift hue slightly when rounded to 8 bits), until white text on it reaches `minContrast`. A colour that already reaches it is returned
 * unchanged (normalised to `#RRGGBB`).
 */
export function darkenForWhiteText(color: string | Rgb, minContrast = ART_COLOR_MIN_CONTRAST): string {
  const rgb = typeof color === "string" ? parseHexColor(color) : color.map((v) => Math.max(0, Math.min(255, Math.round(v)))) as unknown as Rgb;
  if (contrastRatio(rgb, WHITE) >= minContrast) return toHexColor(rgb);
  const scaled = (k: number): Rgb => [Math.round(rgb[0] * k), Math.round(rgb[1] * k), Math.round(rgb[2] * k)];
  // Largest factor that still reaches the contrast (luminance only falls as k falls).
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (contrastRatio(scaled(mid), WHITE) >= minContrast) lo = mid;
    else hi = mid;
  }
  // Rounding to 8 bits can land just under the line: step down until it passes (black always does).
  let k = lo;
  while (k > 0 && contrastRatio(scaled(k), WHITE) < minContrast) k = Math.max(0, k - 1 / 512);
  return toHexColor(scaled(k));
}

/**
 * Average colour of raw sRGB pixels (`channels` 3 or 4, row-major), averaged in linear light.
 * Fully transparent pixels are skipped; null when there is none.
 */
export function averageColor(
  data: ArrayLike<number>, width: number, height: number, channels: number,
  region: { left: number; top: number; width: number; height: number } = { left: 0, top: 0, width, height },
): Rgb | null {
  if (channels < 3 || channels > 4) throw new Error(`unsupported channel count ${channels}`);
  let r = 0;
  let g = 0;
  let b = 0;
  let n = 0;
  const x1 = Math.min(width, region.left + region.width);
  const y1 = Math.min(height, region.top + region.height);
  for (let y = Math.max(0, region.top); y < y1; y++) {
    for (let x = Math.max(0, region.left); x < x1; x++) {
      const i = (y * width + x) * channels;
      if (channels === 4 && (data[i + 3] ?? 0) === 0) continue;
      r += linear(data[i] ?? 0);
      g += linear(data[i + 1] ?? 0);
      b += linear(data[i + 2] ?? 0);
      n++;
    }
  }
  if (n === 0) return null;
  return [encode(r / n), encode(g / n), encode(b / n)];
}

/**
 * The region the colour is taken from: the image centre-cropped to `aspect` (width / height), then
 * its bottom `fraction`. Always at least one pixel high and wide.
 */
export function artColorRegion(width: number, height: number, aspect: number, fraction = ART_COLOR_BOTTOM_FRACTION) {
  let cw = width;
  let ch = height;
  if (width / height > aspect) cw = Math.max(1, Math.round(height * aspect));
  else ch = Math.max(1, Math.round(width / aspect));
  const left = Math.floor((width - cw) / 2);
  const top = Math.floor((height - ch) / 2);
  const h = Math.max(1, Math.round(ch * fraction));
  return { left, top: top + ch - h, width: cw, height: h };
}

/** The artwork colour of decoded sRGB pixels: bottom quarter of the visible crop, darkened for white text. */
export function artColorFromPixels(data: ArrayLike<number>, width: number, height: number, channels: number, aspect: ArtAspect): string | null {
  if (width <= 0 || height <= 0) return null;
  const avg = averageColor(data, width, height, channels, artColorRegion(width, height, ART_ASPECT[aspect]));
  return avg ? darkenForWhiteText(avg) : null;
}

/**
 * The page ground for a work: its `artColor`, or while there is none, its jacketTone colour darkened by
 * the same rule (ADR-0048 §2), so a work looks the same on every surface.
 */
export function pageArtColor(artColor: string | null | undefined, seed: string): string {
  if (artColor && ART_COLOR_PATTERN.test(artColor)) return artColor;
  return darkenForWhiteText(jacketTone(seed).bg);
}
