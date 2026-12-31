import { describe, expect, it } from "vitest";
import {
  ART_COLOR_PATTERN, ArtColor, artColorFromPixels, artColorRegion, averageColor, contrastRatio, darkenForWhiteText, JACKET_TONES, pageArtColor,
  parseHexColor, relativeLuminance, toHexColor,
} from "../src/index";

/** HSV hue in degrees (undefined for greys and near-greys, whose hue 8-bit rounding can move). */
function hue(hex: string): number | undefined {
  const [r, g, b] = parseHexColor(hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0 || d / max < 0.15) return undefined;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

const fill = (w: number, h: number, at: (x: number, y: number) => [number, number, number]) => {
  const data = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(at(x, y), (y * w + x) * 3);
  return data;
};

describe("artwork colour maths (ADR-0048 §2)", () => {
  it("WCAG luminance and contrast", () => {
    expect(relativeLuminance("#FFFFFF")).toBeCloseTo(1, 6);
    expect(relativeLuminance("#000000")).toBe(0);
    expect(contrastRatio("#FFFFFF", "#000000")).toBeCloseTo(21, 6);
    expect(contrastRatio("#777777", "#FFFFFF")).toBeCloseTo(4.48, 2); // the well-known just-below-AA grey
    expect(contrastRatio("#FFFFFF", "#767676")).toBeGreaterThanOrEqual(4.5);
    expect(toHexColor([1.4, 254.6, 16])).toBe("#01FF10");
    expect(() => parseHexColor("#12345")).toThrow();
  });

  it("darkens bright colours until white text reaches 4.5:1, keeping the hue", () => {
    for (const c of ["#FF0000", "#FFD400", "#46A3FF", "#7CF2C0", "#F7F6F3", "#E5E0D7", "#FF6A2B", "#C8A2C8"]) {
      const out = darkenForWhiteText(c);
      expect(out).toMatch(ART_COLOR_PATTERN);
      expect(contrastRatio(out, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
      // not darker than needed: one step lighter would fail (within rounding)
      expect(contrastRatio(out, "#FFFFFF")).toBeLessThan(4.8);
      const h0 = hue(c);
      const h1 = hue(out);
      if (h0 !== undefined && h1 !== undefined) expect(Math.min(Math.abs(h0 - h1), 360 - Math.abs(h0 - h1))).toBeLessThan(4);
    }
  });

  it("already dark colours are unchanged (only normalised)", () => {
    for (const c of ["#1A1A1A", "#2B2150", "#000000", "#767676", "#0a3d62"]) {
      expect(darkenForWhiteText(c)).toBe(c.toUpperCase());
    }
  });

  it("greys stay grey; white becomes the lightest grey that passes", () => {
    const w = darkenForWhiteText("#FFFFFF");
    const [r, g, b] = parseHexColor(w);
    expect(r).toBe(g);
    expect(g).toBe(b);
    expect(contrastRatio(w, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(w).toBe("#767676");
    expect(darkenForWhiteText("#808080")).toBe("#767676");
    expect(darkenForWhiteText([300, -4, 0.4])).toBe(darkenForWhiteText("#FF0000"));
  });

  it("averages the bottom quarter of the centre crop", () => {
    // Square crop of a 200 x 100 image: x 50..149; its bottom quarter: y 75..99.
    expect(artColorRegion(200, 100, 1)).toEqual({ left: 50, top: 75, width: 100, height: 25 });
    // 2:3 crop of a 300 x 300 image: x 50..249, full height; bottom quarter of 300 = 75 rows.
    expect(artColorRegion(300, 300, 2 / 3)).toEqual({ left: 50, top: 225, width: 200, height: 75 });
    // A tall image cropped to a square: the bottom of the centred square, not of the image.
    expect(artColorRegion(100, 300, 1)).toEqual({ left: 0, top: 175, width: 100, height: 25 });
    expect(artColorRegion(1, 1, 1)).toEqual({ left: 0, top: 0, width: 1, height: 1 });

    // Top half red, bottom half black: the colour comes from the bottom (black, unchanged).
    const img = fill(40, 40, (_x, y) => (y < 20 ? [255, 0, 0] : [0, 0, 0]));
    expect(artColorFromPixels(img, 40, 40, 3, "square")).toBe("#000000");
    // Outside the crop (left / right bands of a wide image) does not count.
    const wide = fill(120, 40, (x) => (x < 40 || x >= 80 ? [255, 255, 255] : [20, 40, 120]));
    expect(artColorFromPixels(wide, 120, 40, 3, "square")).toBe("#142878");
    // Averaging is in linear light: half black + half white is not #808080.
    const mix = fill(2, 1, (x) => (x === 0 ? [0, 0, 0] : [255, 255, 255]));
    expect(toHexColor(averageColor(mix, 2, 1, 3)!)).toBe("#BCBCBC");
    // Transparent pixels are skipped; nothing visible → null.
    const rgba = new Uint8Array([10, 20, 30, 255, 250, 250, 250, 0]);
    expect(toHexColor(averageColor(rgba, 2, 1, 4)!)).toBe("#0A141E");
    expect(averageColor(new Uint8Array([1, 2, 3, 0]), 1, 1, 4)).toBeNull();
  });

  it("a bright cover gives a dark colour of the same hue that passes", () => {
    const sky = fill(20, 30, () => [120, 190, 255]);
    const c = artColorFromPixels(sky, 20, 30, 3, "cover")!;
    expect(ArtColor.parse(c)).toBe(c);
    expect(contrastRatio(c, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(Math.abs(hue(c)! - hue("#78BEFF")!)).toBeLessThan(4);
  });

  it("without an artwork colour the page uses the work's jacketTone darkened the same way", () => {
    expect(pageArtColor("#123456", "x")).toBe("#123456");
    const fallback = pageArtColor(null, "some title");
    expect(JACKET_TONES.map((t) => darkenForWhiteText(t.bg))).toContain(fallback);
    expect(pageArtColor("not a colour", "some title")).toBe(fallback);
    expect(contrastRatio(fallback, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });
});
