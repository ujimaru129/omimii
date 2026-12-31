import { readFile, writeFile } from "node:fs/promises";
import sharp from "sharp";
import { attachGainMap, splitGainMapJpeg } from "./gainmap";

/**
 * Per-buyer photobook watermark (ADR-0021). The buyer's purchase code (8 characters, Crockford
 * base32, random: it says nothing about the person) plus one check character is written into two
 * opposite corners of the viewing copy as a 5×7 bitmap text of cells 0.35 % of the long edge (11 px on a
 * 3000 px page, 16 px on a 4500 px spread).
 * Every cell is shifted by under a level to a few levels, + or − by the glyph bit flipped by a
 * fixed pseudo-random pattern, so what is in the photo looks like faint grain, not like letters;
 * smooth areas get the smallest shift, textured areas more. `readMark` finds it again from the
 * layout (positions and cell size are proportional to the long edge, also for a resized copy), and
 * `revealMark` renders the cells, pattern removed, so a person can read the code.
 *
 * Limits (not claimed otherwise): cropping both corners, heavy blurring or resizing far below the
 * viewing size, pure black / white corners (no room to shift the level) and very busy textures can
 * make the mark unreadable without the original; with the unmarked original (`reference`) busy
 * textures read again. It is a deterrent and a way to trace a leak, not a guarantee.
 */

export const MARK_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const MARK_CODE = /^[0-9A-HJKMNP-TV-Z]{8}$/;
/** Long edge of the viewing copies that get marked (PHOTO_SIZES.view in @mimii/domain; 2560 before 2026-12-28). */
export const MARK_VIEW_LONG_EDGE = 3000;
/** A landscape viewing copy (a spread) is up to 4500 wide (PHOTO_VIEW_LANDSCAPE). */
export const MARK_VIEW_LANDSCAPE_LONG_EDGE = 4500;
/**
 * Cell size as a share of the long edge. 0.0035 (9 px at 2560) rather than 0.003: with 8 px cells a
 * 2560 px copy shrunk to SNS size (about 1080 px, JPEG quality 75) often did not read; 9 px does.
 * Changed together with the 2000 → 2560 viewing size, before any copy was sold (no older layout to read).
 */
export const MARK_CELL_SHARE = 0.0035;
// 2560: the earlier viewing size (no copy was sold at it, kept so a reading never depends on that).
const VIEW_EDGES = [MARK_VIEW_LONG_EDGE, MARK_VIEW_LANDSCAPE_LONG_EDGE, 2560];
/**
 * Level shift of a cell (0–255 scale, applied with random rounding), set per cell from the texture
 * around it: a smooth area (sky, studio backdrop, skin) gets the minimum, which changes about one
 * pixel in five by a single level; grain and detail hide a larger shift (up to the maximum).
 */
export const MARK_LEVELS = { min: 0.75, max: 4, perTexture: 2.4 };

const GLYPHS: Record<string, string[]> = {
  "0": [" ### ", "#   #", "#  ##", "# # #", "##  #", "#   #", " ### "],
  "1": ["  #  ", " ##  ", "  #  ", "  #  ", "  #  ", "  #  ", " ### "],
  "2": [" ### ", "#   #", "    #", "   # ", "  #  ", " #   ", "#####"],
  "3": ["#####", "   # ", "  #  ", "   # ", "    #", "#   #", " ### "],
  "4": ["   # ", "  ## ", " # # ", "#  # ", "#####", "   # ", "   # "],
  "5": ["#####", "#    ", "#### ", "    #", "    #", "#   #", " ### "],
  "6": ["  ## ", " #   ", "#    ", "#### ", "#   #", "#   #", " ### "],
  "7": ["#####", "    #", "   # ", "  #  ", " #   ", " #   ", " #   "],
  "8": [" ### ", "#   #", "#   #", " ### ", "#   #", "#   #", " ### "],
  "9": [" ### ", "#   #", "#   #", " ####", "    #", "   # ", " ##  "],
  A: [" ### ", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
  B: ["#### ", "#   #", "#   #", "#### ", "#   #", "#   #", "#### "],
  C: [" ### ", "#   #", "#    ", "#    ", "#    ", "#   #", " ### "],
  D: ["###  ", "#  # ", "#   #", "#   #", "#   #", "#  # ", "###  "],
  E: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#####"],
  F: ["#####", "#    ", "#    ", "#### ", "#    ", "#    ", "#    "],
  G: [" ### ", "#   #", "#    ", "# ###", "#   #", "#   #", " ####"],
  H: ["#   #", "#   #", "#   #", "#####", "#   #", "#   #", "#   #"],
  J: ["  ###", "   # ", "   # ", "   # ", "   # ", "#  # ", " ##  "],
  K: ["#   #", "#  # ", "# #  ", "##   ", "# #  ", "#  # ", "#   #"],
  M: ["#   #", "## ##", "# # #", "# # #", "#   #", "#   #", "#   #"],
  N: ["#   #", "#   #", "##  #", "# # #", "#  ##", "#   #", "#   #"],
  P: ["#### ", "#   #", "#   #", "#### ", "#    ", "#    ", "#    "],
  Q: [" ### ", "#   #", "#   #", "#   #", "# # #", "#  # ", " ## #"],
  R: ["#### ", "#   #", "#   #", "#### ", "# #  ", "#  # ", "#   #"],
  S: [" ####", "#    ", "#    ", " ### ", "    #", "    #", "#### "],
  T: ["#####", "  #  ", "  #  ", "  #  ", "  #  ", "  #  ", "  #  "],
  V: ["#   #", "#   #", "#   #", "#   #", "#   #", " # # ", "  #  "],
  W: ["#   #", "#   #", "#   #", "# # #", "# # #", "# # #", " # # "],
  X: ["#   #", "#   #", " # # ", "  #  ", " # # ", "#   #", "#   #"],
  Y: ["#   #", "#   #", " # # ", "  #  ", "  #  ", "  #  ", "  #  "],
  Z: ["#####", "    #", "   # ", "  #  ", " #   ", "#    ", "#####"],
};
const GW = 5;
const GH = 7;
const CHARS = 9; // 8-character code + check character
const TEXT_W = CHARS * (GW + 1) - 1; // in cells
const BITS: Record<string, boolean[]> = Object.fromEntries(
  Object.entries(GLYPHS).map(([c, rows]) => [c, rows.flatMap((r) => [...r].map((x) => x === "#"))]),
);

/** Check character: odd-weighted sum of the symbol values, mod 32 (any single misread symbol changes it). */
export function markCheckChar(code: string): string {
  let sum = 0;
  for (let i = 0; i < code.length; i++) sum += (2 * i + 1) * MARK_ALPHABET.indexOf(code.charAt(i));
  return MARK_ALPHABET.charAt(sum % 32);
}

export interface MarkLayout {
  cell: number;
  /** Top-left corners (pixels) of the two text blocks: [top-left corner, bottom-right corner]. */
  blocks: Array<{ x: number; y: number }>;
  width: number;
  height: number;
}

/** Positions and cell size, proportional to the long edge so a resized copy keeps the layout. */
export function markLayout(width: number, height: number): MarkLayout {
  const long = Math.max(width, height);
  const cell = Math.max(2, Math.round(long * MARK_CELL_SHARE)); // 9 px on a 2560 px viewing copy
  const margin = Math.round(long * 0.02) + cell;
  const w = TEXT_W * cell;
  const h = GH * cell;
  return {
    cell,
    width: w,
    height: h,
    blocks: [
      { x: margin, y: margin },
      { x: width - margin - w, y: height - margin - h },
    ],
  };
}

function cellOn(text: string, col: number, row: number): boolean {
  const ch = Math.floor(col / (GW + 1));
  const x = col % (GW + 1);
  if (x === GW) return false;
  return BITS[text.charAt(ch)]?.[row * GW + x] ?? false;
}

/**
 * Fixed ±1 pattern over the cells. Every cell is shifted, by +amplitude or −amplitude: the glyph
 * bit decides the sign and this pattern flips it, so what is in the photo looks like faint grain,
 * not like letters (the eye picks out letter shapes even at a level or two). Reading multiplies by
 * the same pattern to get the letters back.
 */
function cellKey(col: number, row: number): number {
  let h = Math.imul(col + 1, 0x9e3779b1) ^ Math.imul(row + 1, 0x85ebca77);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h ^= h >>> 12;
  return h & 1 ? 1 : -1;
}

function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const n = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += (src[y * w + Math.min(w - 1, Math.max(0, x + k))] ?? 0);
      tmp[y * w + x] = s / n;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += (tmp[Math.min(h - 1, Math.max(0, y + k)) * w + x] ?? 0);
      out[y * w + x] = s / n;
    }
  }
  return out;
}

/** Deterministic noise for the random rounding (same input → same output file). */
let seed = 1;
function random(): number {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x80000000;
}

/**
 * Writes `output` (JPEG, no metadata) = `input` with the purchase code marked in two corners.
 * An HDR input (a JPEG with a gain map, B53) gives an HDR output: the mark is written into the SDR
 * picture as for any photo, then the input's gain map is attached again (`attachGainMap`).
 */
export async function watermarkPhoto(input: string, output: string, code: string): Promise<{ width: number; height: number; hdr: boolean }> {
  if (!MARK_CODE.test(code)) throw new Error("invalid purchase code");
  const text = code + markCheckChar(code);
  const original = await readFile(input);
  const hdr = splitGainMapJpeg(original) !== null;
  const { data, info } = await sharp(original).removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
  seed = 1; // after the await: the marking below runs without interruption, even with parallel calls
  const { width, height, channels } = info;
  const L = markLayout(width, height);
  const [first, last] = L.blocks;
  // The blocks sit in opposite corners: on a tall or wide photo they may share columns or rows,
  // which is fine; they only must not overlap (with a cell of soft edge around each).
  const gap = L.cell * 2;
  const apart = first && last && (last.x >= first.x + L.width + gap || last.y >= first.y + L.height + gap);
  if (!first || !last || first.x + L.width > width || first.y + L.height > height || !apart) {
    throw new Error("photo too small for the mark");
  }
  for (const b of L.blocks) {
    // Hard edges are what the eye notices, so the mask is softened (two box blurs of about a
    // quarter cell) and applied with random rounding (no visible contour lines).
    const pad = L.cell;
    const mw = L.width + pad * 2;
    const mh = L.height + pad * 2;
    const lum = (x: number, y: number) => {
      const i = (Math.min(height - 1, Math.max(0, y)) * width + Math.min(width - 1, Math.max(0, x))) * channels;
      return 0.299 * (data[i] ?? 0) + 0.587 * (data[i + 1] ?? 0) + 0.114 * (data[i + 2] ?? 0);
    };
    // Texture at the scale of a cell (what both hides the mark from the eye and gets in the way of
    // reading it): how far each cell's mean is from the mean of its four neighbours, averaged over
    // the 3 × 3 cells around it. A smooth gradient scores about 0; grain and detail score high.
    const gw = TEXT_W + 2;
    const gh = GH + 2;
    const means = new Float32Array(gw * gh);
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        let sum = 0;
        const x0 = b.x + (gx - 1) * L.cell;
        const y0 = b.y + (gy - 1) * L.cell;
        for (let y = y0; y < y0 + L.cell; y++) for (let x = x0; x < x0 + L.cell; x++) sum += lum(x, y);
        means[gy * gw + gx] = sum / (L.cell * L.cell);
      }
    }
    const at = (gx: number, gy: number) => means[Math.min(gh - 1, Math.max(0, gy)) * gw + Math.min(gw - 1, Math.max(0, gx))] ?? 0;
    const resid = (gx: number, gy: number) => Math.abs(at(gx, gy) - (at(gx - 1, gy) + at(gx + 1, gy) + at(gx, gy - 1) + at(gx, gy + 1)) / 4);
    let mask: Float32Array = new Float32Array(mw * mh);
    for (let row = 0; row < GH; row++) {
      for (let col = 0; col < TEXT_W; col++) {
        let t = 0;
        for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) t += resid(col + dx, row + dy);
        const amp = Math.min(MARK_LEVELS.max, Math.max(MARK_LEVELS.min, MARK_LEVELS.perTexture * (t / 9)));
        const v = amp * cellKey(col, row) * (cellOn(text, col, row) ? 1 : -1);
        for (let y = pad + row * L.cell; y < pad + (row + 1) * L.cell; y++) mask.fill(v, y * mw + pad + col * L.cell, y * mw + pad + (col + 1) * L.cell);
      }
    }
    const r = Math.max(1, Math.floor(L.cell / 4));
    for (let pass = 0; pass < 2; pass++) mask = boxBlur(mask, mw, mh, r);
    for (let y = 0; y < mh; y++) {
      for (let x = 0; x < mw; x++) {
        const m = (mask[y * mw + x] ?? 0);
        if (Math.abs(m) < 0.02) continue;
        const i = ((b.y - pad + y) * width + (b.x - pad + x)) * channels;
        const shift = Math.floor(m + random());
        for (let c = 0; c < 3; c++) data[i + c] = Math.max(0, Math.min(255, (data[i + c] ?? 0) + shift));
      }
    }
  }
  // Plain libjpeg settings on purpose: mozjpeg's trellis quantisation drops exactly the kind of
  // faint, low-energy change the mark is made of.
  const marked = sharp(data, { raw: { width, height, channels } })
    .jpeg({ quality: 90, progressive: true, chromaSubsampling: "4:4:4" });
  if (hdr) await writeFile(output, attachGainMap(await marked.toBuffer(), original));
  else await marked.toFile(output);
  return { width, height, hdr };
}

interface Luma { w: number; h: number; px: Float32Array }

async function luma(file: string, size?: { w: number; h: number }): Promise<Luma> {
  let img = sharp(file).removeAlpha().toColourspace("srgb");
  if (size) img = img.resize(size.w, size.h, { fit: "fill" });
  const { data, info } = await img.raw().toBuffer({ resolveWithObject: true });
  const px = new Float32Array(info.width * info.height);
  for (let p = 0, i = 0; p < px.length; p++, i += info.channels) px[p] = 0.299 * (data[i] ?? 0) + 0.587 * (data[i + 1] ?? 0) + 0.114 * (data[i + 2] ?? 0);
  return { w: info.width, h: info.height, px };
}

/**
 * Where to look: the photo's own layout, and the layout of the marked original (long edge
 * `MARK_VIEW_LONG_EDGE` for a photobook page, or the reference's own long edge, e.g. a wallpaper)
 * scaled down or up to this size (a resized repost; cell sizes are rounded to whole pixels when
 * marking, so the scaled one is not the same as the own one).
 */
function geometries(w: number, h: number, originalLongEdges: number[] = VIEW_EDGES): MarkLayout[] {
  const out = [markLayout(w, h)];
  const long = Math.max(w, h);
  for (const base of new Set(originalLongEdges)) {
    if (long === base) continue;
    const s = long / base;
    const o = markLayout(Math.round(w / s), Math.round(h / s));
    out.push({ cell: o.cell * s, width: o.width * s, height: o.height * s, blocks: o.blocks.map((b) => ({ x: b.x * s, y: b.y * s })) });
  }
  return out;
}

/**
 * Each cell's mean minus the background, taken as the mean of the 24 other cells of the 5 × 5
 * around it (the ± pattern averages out there, a linear gradient cancels), times the cell pattern.
 */
function cellDiffs(img: Luma, L: MarkLayout, b: { x: number; y: number }): number[] | null {
  const c = L.cell;
  const R = 2;
  if (c < 1.5 || b.x - R * c < 0 || b.y - R * c < 0 || b.x + L.width + R * c > img.w || b.y + L.height + R * c > img.h) return null;
  const gw = TEXT_W + 2 * R;
  const gh = GH + 2 * R;
  const m = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const fx = b.x + (gx - R) * c;
      const fy = b.y + (gy - R) * c;
      const x0 = Math.round(fx);
      const y0 = Math.round(fy);
      const x1 = Math.max(x0 + 1, Math.round(fx + c));
      const y1 = Math.max(y0 + 1, Math.round(fy + c));
      let s = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) s += (img.px[y * img.w + x] ?? 0);
      m[gy * gw + gx] = s / ((x1 - x0) * (y1 - y0));
    }
  }
  const out: number[] = [];
  for (let col = 0; col < TEXT_W; col++) {
    for (let row = 0; row < GH; row++) {
      let s = 0;
      for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) s += (m[(row + R + dy) * gw + col + R + dx] ?? 0);
      const self = m[(row + R) * gw + col + R] ?? 0;
      const bg = (s - self) / ((2 * R + 1) ** 2 - 1);
      out.push(cellKey(col, row) * (self - bg));
    }
  }
  return out; // index col * GH + row
}

export interface MarkReading {
  code: string;
  /** Mean normalised correlation of the cells with the chosen glyphs (1 = perfect, ~0.3–0.45 = noise). */
  confidence: number;
  /** Mean level difference between text and gap cells (0–255 scale). */
  levels: number;
  corner: "top-left" | "bottom-right" | "both";
}

/** Below this a reading is treated as noise even when the check character happens to match. */
export const MARK_MIN_CONFIDENCE = 0.5;
/**
 * A smooth unmarked area can match glyph shapes well (correlation ignores size), but only with
 * differences far below a level; a real mark is at least about one level.
 */
export const MARK_MIN_LEVELS = 0.4;

const TEMPLATES: Array<[string, number[], number]> = Object.entries(BITS).map(([g, bits]) => {
  const mean = bits.filter(Boolean).length / bits.length;
  const t = bits.map((on) => (on ? 1 : 0) - mean);
  return [g, t, Math.hypot(...t)];
});

function decode(d: number[]): { text: string; confidence: number; levels: number } {
  let text = "";
  let confidence = 0;
  for (let ch = 0; ch < CHARS; ch++) {
    const v: number[] = [];
    for (let row = 0; row < GH; row++) for (let x = 0; x < GW; x++) v.push(d[(ch * (GW + 1) + x) * GH + row] ?? 0);
    const vm = v.reduce((a, c) => a + c, 0) / v.length;
    const vc = v.map((x) => x - vm);
    const vn = Math.hypot(...vc) || 1;
    let bestChar = "0";
    let bestScore = -Infinity;
    for (const [g, t, tn] of TEMPLATES) {
      let sc = 0;
      for (let i = 0; i < t.length; i++) sc += (t[i] ?? 0) * (vc[i] ?? 0);
      sc /= tn * vn;
      if (sc > bestScore) { bestScore = sc; bestChar = g; }
    }
    text += bestChar;
    confidence += bestScore / CHARS;
  }
  let on = 0;
  let nOn = 0;
  let off = 0;
  let nOff = 0;
  for (let col = 0; col < TEXT_W; col++) {
    for (let row = 0; row < GH; row++) {
      const v = d[col * GH + row] ?? 0;
      if (cellOn(text, col, row)) { on += v; nOn++; } else { off += v; nOff++; }
    }
  }
  return { text, confidence, levels: on / Math.max(1, nOn) - off / Math.max(1, nOff) };
}

/**
 * With the unmarked original (the CMS reviewers' copy), the photo itself cancels out and only the
 * mark is left: busy textures read far better.
 */
async function lumaFor(file: string, reference?: string): Promise<Luma & { originals: number[] }> {
  const img = await luma(file);
  if (!reference) return { ...img, originals: VIEW_EDGES };
  // The reference's own size is the size the mark was laid out at (a wallpaper is not a photobook page).
  const meta = await sharp(reference).metadata();
  const refLong = Math.max(meta.width ?? 0, meta.height ?? 0);
  const ref = await luma(reference, { w: img.w, h: img.h });
  const px = new Float32Array(img.px.length);
  for (let i = 0; i < px.length; i++) px[i] = (img.px[i] ?? 0) - (ref.px[i] ?? 0);
  return { ...img, px, originals: refLong > 0 ? [refLong, ...VIEW_EDGES] : VIEW_EDGES };
}

async function readings(file: string, reference?: string): Promise<Array<MarkReading & { valid: boolean }>> {
  const img = await lumaFor(file, reference);
  const out: Array<MarkReading & { valid: boolean }> = [];
  for (const L of geometries(img.w, img.h, img.originals)) {
    const ds = L.blocks.map((b) => cellDiffs(img, L, b));
    const [d0, d1] = ds;
    // Both corners carry the same code: their mean has less noise than either alone.
    const both = d0 && d1 ? d0.map((v, i) => (v + (d1[i] ?? 0)) / 2) : null;
    const candidates: Array<[number[] | null, MarkReading["corner"]]> = [[d0 ?? null, "top-left"], [d1 ?? null, "bottom-right"], [both, "both"]];
    for (const [d, corner] of candidates) {
      if (!d) continue;
      const r = decode(d);
      const code = r.text.slice(0, 8);
      out.push({
        code,
        confidence: Math.round(r.confidence * 100) / 100,
        levels: Math.round(r.levels * 100) / 100,
        corner,
        valid: markCheckChar(code) === r.text[8] && r.confidence >= MARK_MIN_CONFIDENCE && r.levels >= MARK_MIN_LEVELS,
      });
    }
  }
  return out;
}

/**
 * Reads the purchase code back from a marked photo (also a resized copy, as long as it was not
 * cropped): each character is the glyph whose shape correlates best with the cells' level shifts.
 * `reference` is the unmarked viewing copy of the same photo, when known: much more robust.
 * Returns null unless a corner gives a code with a valid check character, enough confidence and
 * a real level difference.
 */
export async function readMark(file: string, opts: { reference?: string | undefined } = {}): Promise<MarkReading | null> {
  let best: MarkReading | null = null;
  for (const r of await readings(file, opts.reference)) {
    if (!r.valid) continue;
    if (!best || r.confidence > best.confidence) best = { code: r.code, confidence: r.confidence, levels: r.levels, corner: r.corner };
  }
  return best;
}

/** Diagnostic: the best confidence found in a photo, valid check character or not (tests, tuning). */
export async function markNoiseFloor(file: string): Promise<number> {
  return Math.max(0, ...(await readings(file)).map((r) => r.confidence));
}

/**
 * For a person: the cells, multiplied back by the cell pattern and with the contrast stretched
 * (PNG). Top row: the mean of both corners (least noise); below: each corner alone. Letters show
 * clearly on a full-size copy or with the original; on a small repost they are faint, and the
 * reading from `readMark` is what counts.
 */
export async function revealMark(file: string, output: string, opts: { reference?: string | undefined } = {}): Promise<void> {
  const img = await lumaFor(file, opts.reference);
  // The geometry that reads best (own layout or the scaled viewing-copy layout).
  let best: { rows: number[][]; score: number } = { rows: [], score: -Infinity };
  for (const L of geometries(img.w, img.h, img.originals)) {
    const [d0, d1] = L.blocks.map((b) => cellDiffs(img, L, b));
    const both = d0 && d1 ? d0.map((v, i) => (v + (d1[i] ?? 0)) / 2) : (d0 ?? d1 ?? null);
    const rows = [both ?? [], d0 ?? [], d1 ?? []];
    const score = both ? decode(both).confidence : -1;
    if (score > best.score) best = { rows, score };
  }
  const z = 8; // pixels per cell in the output
  const gap = 2; // cells of grey around each row
  const tw = (TEXT_W + gap * 2) * z;
  const th = (GH + gap * 2) * z;
  const out = Buffer.alloc(tw * th * best.rows.length, 128);
  best.rows.forEach((d, k) => {
    if (!d.length) return;
    const rms = Math.sqrt(d.reduce((a, v) => a + v * v, 0) / d.length) || 1;
    const scale = 50 / rms;
    for (let col = 0; col < TEXT_W; col++) {
      for (let row = 0; row < GH; row++) {
        const v = Math.max(0, Math.min(255, Math.round(128 + (d[col * GH + row] ?? 0) * scale)));
        for (let y = 0; y < z; y++) out.fill(v, (k * th + (row + gap) * z + y) * tw + (col + gap) * z, (k * th + (row + gap) * z + y) * tw + (col + gap + 1) * z);
      }
    }
  });
  await sharp(out, { raw: { width: tw, height: th * best.rows.length, channels: 1 } }).png().toFile(output);
}
