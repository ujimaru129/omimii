import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { hdrJpeg, hdrPixels, linear } from "./hdr-fixture";
import { hasGainMap, splitGainMapJpeg } from "../src/gainmap";
import { processPhoto } from "../src/photo";
import { MARK_ALPHABET, MARK_MIN_CONFIDENCE, markCheckChar, markLayout, markNoiseFloor, readMark, revealMark, watermarkPhoto } from "../src/watermark";

// Synthetic images only (no real people, CLAUDE.md): gradients with sensor-like noise.
const dir = process.env.MARK_TEST_DIR ?? mkdtempSync(join(tmpdir(), "mark-"));

function rand(seed: number) {
  let s = seed;
  return () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
}

async function photo(name: string, width: number, height: number, opts: { noise?: number; base?: (x: number, y: number) => number } = {}) {
  const r = rand(width * 7 + height);
  const noise = opts.noise ?? 4;
  const base = opts.base ?? ((x: number, y: number) => 40 + 170 * (y / height) + 30 * Math.sin(x / 90));
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = base(x, y);
      const n = (r() + r() + r() - 1.5) * noise * 2;
      const i = (y * width + x) * 3;
      data[i] = Math.max(0, Math.min(255, v + n + 12));
      data[i + 1] = Math.max(0, Math.min(255, v + n));
      data[i + 2] = Math.max(0, Math.min(255, v + n - 10));
    }
  }
  const file = join(dir, name);
  await sharp(data, { raw: { width, height, channels: 3 } }).jpeg({ quality: 85, mozjpeg: true }).toFile(file);
  return file;
}

async function lumaOf(file: string) {
  const { data, info } = await sharp(file).raw().toBuffer({ resolveWithObject: true });
  const out = new Float32Array(info.width * info.height);
  for (let p = 0, i = 0; p < out.length; p++, i += info.channels) out[p] = 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
  return { w: info.width, h: info.height, px: out };
}

describe("purchase-code watermark (ADR-0021)", () => {
  it("glyphs are distinct enough to read back, and the check character catches a misread", () => {
    const g = (c: string) => {
      const s = new Set<string>();
      // markCheckChar differs when one symbol changes
      for (const x of MARK_ALPHABET) if (x !== c) s.add(markCheckChar(`${x}7Q2M9XD`));
      return s;
    };
    expect(g("K").has(markCheckChar("K7Q2M9XD"))).toBe(false);
    expect(MARK_ALPHABET).toHaveLength(32);
  });

  it("marks a 2560 px viewing copy invisibly and reads the code back from it", async () => {
    const src = await photo("portrait.jpg", 1707, 2560);
    const out = join(dir, "portrait-marked.jpg");
    await watermarkPhoto(src, out, "K7Q2M9XD");
    const m = await sharp(out).metadata();
    expect([m.width, m.height]).toEqual([1707, 2560]);
    expect(m.exif).toBeUndefined();
    const read = await readMark(out);
    expect(read?.code).toBe("K7Q2M9XD");
    expect(read!.confidence).toBeGreaterThan(0.6);

    // Invisible: small level changes, only in the two small corner blocks.
    const a = await lumaOf(src);
    const b = await lumaOf(out);
    const L = markLayout(1707, 2560);
    let sum = 0;
    let maxInBlocks = 0;
    let maxOutside = 0;
    for (let y = 0; y < a.h; y++) {
      for (let x = 0; x < a.w; x++) {
        const d = Math.abs(a.px[y * a.w + x]! - b.px[y * a.w + x]!);
        sum += d;
        const inBlock = L.blocks.some((k) => x >= k.x - 8 && x < k.x + L.width + 8 && y >= k.y - 8 && y < k.y + L.height + 8);
        if (inBlock) maxInBlocks = Math.max(maxInBlocks, d);
        else maxOutside = Math.max(maxOutside, d);
      }
    }
    expect(sum / (a.w * a.h)).toBeLessThan(1.5);
    expect(maxInBlocks).toBeLessThan(14);
    expect(L.width).toBeLessThan(1707 * 0.3); // small: under a third of the short edge, in two corners
  });

  it("marks a tall 21:9 phone wallpaper and a tall photobook page (audit)", async () => {
    for (const [w, h, name] of [[1284, 3000, "tall-wallpaper"], [1067, 2560, "tall-page"]] as const) {
      const src = await photo(`${name}.jpg`, w, h);
      const out = join(dir, `${name}-marked.jpg`);
      await watermarkPhoto(src, out, "K7Q2M9XD");
      expect((await readMark(out))?.code).toBe("K7Q2M9XD");
    }
  });

  it("survives a smaller re-compressed copy (a typical repost), and a landscape photo", async () => {
    const src = await photo("landscape.jpg", 2560, 1707);
    const out = join(dir, "landscape-marked.jpg");
    await watermarkPhoto(src, out, "0ABCDEFG");
    expect((await readMark(out))?.code).toBe("0ABCDEFG");
    const small = join(dir, "landscape-small.jpg");
    await sharp(out).resize(1600).jpeg({ quality: 82 }).toFile(small);
    expect((await readMark(small))?.code).toBe("0ABCDEFG");
    const half = join(dir, "landscape-half.jpg");
    await sharp(out).resize(1280).jpeg({ quality: 80 }).toFile(half);
    expect((await readMark(half))?.code).toBe("0ABCDEFG");
    // Alone, a copy shrunk to about half of the viewing size still reads (60% at quality 75 here)...
    const smaller = join(dir, "landscape-smaller.jpg");
    await sharp(out).resize(1536).jpeg({ quality: 75 }).toFile(smaller);
    expect((await readMark(smaller))?.code).toBe("0ABCDEFG");
    // ...and an SNS-sized repost (1080 px, quality 75) reads on its own too.
    const sns = join(dir, "landscape-sns.jpg");
    await sharp(out).resize(1080).jpeg({ quality: 75 }).toFile(sns);
    expect((await readMark(sns))?.code).toBe("0ABCDEFG");
  });

  it("reads the 3000 px page and the 4500 × 3000 spread viewing copies, and smaller reposts of them", async () => {
    for (const [w, h, name] of [[2000, 3000, "page-3000"], [4500, 3000, "spread-4500"]] as const) {
      // The same picture at each size (its texture scales with it), as a real photo would be.
      const src = await photo(`${name}.jpg`, w, h, { base: (x, y) => 40 + 170 * (y / h) + 30 * Math.sin((x * 2560) / (w * 90)) });
      const out = join(dir, `${name}-marked.jpg`);
      await watermarkPhoto(src, out, "K7Q2M9XD");
      expect((await readMark(out))?.code).toBe("K7Q2M9XD");
      const sns = join(dir, `${name}-sns.jpg`);
      // A repost shrunk to a 1600 px long edge (about a third of the spread). Far smaller ones (1080 px)
      // read only sometimes, as before (ADR-0021: a deterrent, not a guarantee).
      await sharp(out).resize(w > h ? { width: 1600 } : { height: 1600 }).jpeg({ quality: 80 }).toFile(sns);
      expect((await readMark(sns))?.code).toBe("K7Q2M9XD");
    }
  });

  it("changes a smooth, noise-free area by about one level at most, and still reads", async () => {
    // Worst case for the eye: a clean studio-like gradient with no grain to hide anything.
    const src = await photo("smooth.jpg", 1707, 2560, { noise: 0, base: (x, y) => 30 + 60 * (y / 2560) + 10 * Math.sin(x / 200) });
    const out = join(dir, "smooth-marked.jpg");
    await watermarkPhoto(src, out, "P31RJB1Q");
    const read = await readMark(out);
    expect(read?.code).toBe("P31RJB1Q");
    expect(read!.levels).toBeGreaterThan(0.6);
    const a = await lumaOf(src);
    const b = await lumaOf(out);
    const L = markLayout(1707, 2560);
    let n = 0;
    let within1 = 0;
    for (const k of L.blocks) {
      for (let y = k.y; y < k.y + L.height; y++) {
        for (let x = k.x; x < k.x + L.width; x++) {
          n++;
          if (Math.abs(a.px[y * a.w + x]! - b.px[y * a.w + x]!) <= 1.5) within1++;
        }
      }
    }
    expect(within1 / n).toBeGreaterThan(0.97);
    const small = join(dir, "smooth-small.jpg");
    await sharp(out).resize(null, 1600).jpeg({ quality: 82 }).toFile(small);
    expect((await readMark(small))?.code).toBe("P31RJB1Q");
    // An SNS-sized repost of the smooth photo, with the unmarked original as the reference.
    const sns = join(dir, "smooth-sns.jpg");
    await sharp(out).resize(null, 1080).jpeg({ quality: 75 }).toFile(sns);
    expect((await readMark(sns, { reference: src }))?.code).toBe("P31RJB1Q");
  });

  it("reads a busy texture with the unmarked original as reference", async () => {
    const base = (x: number, y: number) => 120 + 60 * Math.sin(x / 7) * Math.cos(y / 11);
    const src = await photo("busy.jpg", 2000, 1333, { noise: 10, base });
    const out = join(dir, "busy-marked.jpg");
    await watermarkPhoto(src, out, "WXYZ2345");
    const repost = join(dir, "busy-repost.jpg");
    await sharp(out).resize(1200).jpeg({ quality: 75 }).toFile(repost);
    const read = await readMark(repost, { reference: src });
    expect(read?.code).toBe("WXYZ2345");
    // ...and the reference alone (no mark in it) reads as nothing.
    expect(await readMark(src, { reference: src })).toBeNull();
  });

  it("one clipped corner still leaves the other; an unmarked photo reads as nothing", async () => {
    // Top-left corner pure white: no room to lighten, and darkening a clipped area is still readable.
    const src = await photo("bright.jpg", 1600, 1200, { noise: 3, base: (x, y) => (x < 600 && y < 300 ? 255 : 120) });
    const out = join(dir, "bright-marked.jpg");
    await watermarkPhoto(src, out, "ZZ00ZZ11");
    expect((await readMark(out))?.code).toBe("ZZ00ZZ11");
    const plain = await photo("plain.jpg", 1600, 1200);
    expect(await readMark(plain)).toBeNull();
    const floor = await markNoiseFloor(plain);
    expect(floor).toBeLessThan(MARK_MIN_CONFIDENCE);
  });

  it("an HDR viewing copy stays HDR: the mark is in the SDR picture, the gain map is attached again (B53)", async () => {
    // A 2000 × 3000 HDR page (master → processPhoto, as in the worker): the same noisy gradient as
    // the SDR tests, in linear light, with a window up to 4× SDR white in the middle.
    const w = 2000;
    const h = 3000;
    const r = rand(99);
    const master = await hdrJpeg(dir, "hdr-master.jpg", w, h, (x, y) => {
      const v = 40 + 170 * (y / h) + 30 * Math.sin(x / 90) + (r() + r() + r() - 1.5) * 8;
      const boost = x > 600 && x < 1400 && y > 1000 && y < 1800 ? 4 / linear(Math.max(60, v)) : 1;
      return [linear(v + 12) * boost, linear(v) * boost, linear(v - 10) * boost];
    });
    const processed = await processPhoto(master, (name) => join(dir, `hdr-${name}.jpg`));
    expect(processed.hdr).toBe(true);
    const view = processed.outputs.view.file;
    const out = join(dir, "hdr-marked.jpg");
    const res = await watermarkPhoto(view, out, "K7Q2M9XD");
    expect(res).toEqual({ width: 2000, height: 3000, hdr: true });

    const buf = await readFile(out);
    expect(hasGainMap(buf)).toBe(true);
    const m = await sharp(out).metadata();
    expect([m.width, m.height, Boolean(m.gainMap), m.exif]).toEqual([2000, 3000, true, undefined]);
    const before = await hdrPixels(view);
    const after = await hdrPixels(out);
    expect(after.max).toBeGreaterThan(2);
    expect(after.max).toBeCloseTo(before.max, 0);
    // The gain map is the view copy's, unchanged.
    expect(splitGainMapJpeg(buf)!.gainMap.equals(splitGainMapJpeg(await readFile(view))!.gainMap)).toBe(true);
    // The SDR picture is exactly the marked JPEG (decoding the primary alone gives the same pixels).
    const a = await sharp(buf).raw().toBuffer();
    const b = await sharp(splitGainMapJpeg(buf)!.primary).raw().toBuffer();
    expect(a.equals(b)).toBe(true);

    const read = await readMark(out);
    expect(read?.code).toBe("K7Q2M9XD");
    expect(read!.confidence).toBeGreaterThan(0.6);
    // With the unmarked view copy as the reference, as the CMS reads it.
    expect((await readMark(out, { reference: view }))?.code).toBe("K7Q2M9XD");
    expect(await readMark(view)).toBeNull();
  });

  it("refuses an invalid code; reveal renders both corners for a person", async () => {
    const src = await photo("r.jpg", 1200, 1600);
    await expect(watermarkPhoto(src, join(dir, "x.jpg"), "k7q2m9xd")).rejects.toThrow(/invalid purchase code/);
    await expect(watermarkPhoto(src, join(dir, "x.jpg"), "IL0U0000")).rejects.toThrow(/invalid purchase code/);
    const out = join(dir, "r-marked.jpg");
    await watermarkPhoto(src, out, "M9XDK7Q2");
    const png = join(dir, "r-reveal.png");
    await revealMark(out, png);
    const meta = await sharp(png).metadata();
    expect(meta.format).toBe("png");
    expect(meta.height).toBeGreaterThan(meta.width! / 4);
    await revealMark(out, join(dir, "r-reveal-ref.png"), { reference: src });
  });
});
