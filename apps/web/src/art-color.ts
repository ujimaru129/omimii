import { pageArtColor } from "@mimii/domain";

/*
 * The ground colour of a work's pages (ADR-0048 §2): product page, photobook page, player.
 *
 * The catalog API returns `artColor` (`#RRGGBB`, taken from the artwork and darkened until white text
 * has 4.5:1) once it has been computed; until then the work's jacketTone colour stands in. The store
 * puts more than plain white on this ground (white 72% for notes, white buttons with a white 18% ground),
 * so the colour is darkened a little further here when one of those would fall under 4.5:1.
 */

type Rgb = [number, number, number];
const HEX = /^#[0-9a-fA-F]{6}$/;

function parse(hex: string): Rgb {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
}
function hex(c: Rgb): string {
  return `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}
function lum(c: Rgb): number {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
/** `top` at `alpha` over `under` (browsers blend in sRGB). */
function over(top: Rgb, alpha: number, under: Rgb): Rgb {
  return under.map((u, i) => u + ((top[i] ?? u) - u) * alpha) as Rgb;
}

const WHITE: Rgb = [255, 255, 255];
const MIN = 4.5;

/** Every pairing of text and ground used on a work's coloured pages reaches 4.5:1 on `c`. */
function readable(c: Rgb): boolean {
  return contrast(WHITE, c) >= MIN
    // notes: white 72%
    && contrast(over(WHITE, 0.72, c), c) >= MIN
    // secondary button: white text on a white 18% ground
    && contrast(WHITE, over(WHITE, 0.18, c)) >= MIN;
}

/** Darkens `color` (hue kept) until `readable`. */
export function readableGround(color: string): string {
  let c = parse(color);
  for (let i = 0; i < 60 && !readable(c); i += 1) c = c.map((v) => v * 0.95) as Rgb;
  return hex(c);
}

/**
 * The page colour of a work: its `artColor`, or while there is none (or a payload without it, such as
 * gifts) the darkened jacketTone colour of `seed` (the title), as on every other surface (pageArtColor).
 */
export function pageColor(item: { title: string }, seed: string = item.title): string {
  const art = (item as { artColor?: string | null }).artColor;
  return readableGround(pageArtColor(art ?? null, seed));
}

/** `:root { --work: … }` for a page whose ground is a work's colour (the value is always `#RRGGBB`). */
export function artGroundCss(color: string): string {
  return `:root{--work:${HEX.test(color) ? color : "#3A3A3A"}}`;
}
