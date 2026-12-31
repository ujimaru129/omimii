import { mkdtempSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { splitGainMapJpeg } from "../src/gainmap";
import { PhotoError, processPhoto } from "../src/photo";
import { hdrJpeg, hdrPixels } from "./hdr-fixture";

// Synthetic images only (no real people, CLAUDE.md).
const dir = mkdtempSync(join(tmpdir(), "photo-"));
const out = (tag: string) => (name: string) => join(dir, `${tag}-${name}.jpg`);

describe("photobook photo processing (ADR-0018)", () => {
  it("applies the camera orientation, strips EXIF/GPS and writes three sizes without upscaling", async () => {
    const src = join(dir, "rotated.jpg");
    // Stored 4500 × 3000 with orientation 6 (rotate 90°): it is a portrait photo, 3000 × 4500.
    await sharp({ create: { width: 4500, height: 3000, channels: 3, background: "#7a5" } })
      .withExif({ IFD0: { Make: "TestCam", Copyright: "TEST-ONLY" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "35/1 40/1 0/1" } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toFile(src);
    const before = await sharp(src).metadata();
    expect(before.exif).toBeDefined();
    expect(before.orientation).toBe(6);

    const r = await processPhoto(src, out("rotated"));
    expect(r.source).toEqual({ format: "jpeg", width: 3000, height: 4500 });
    expect(r.warnings).toEqual([]);
    const sizes = { view: [2000, 3000], sample: [800, 1200], thumb: [320, 480] } as const;
    for (const name of ["view", "sample", "thumb"] as const) {
      const o = r.outputs[name];
      expect([o.width, o.height]).toEqual(sizes[name]);
      const m = await sharp(o.file).metadata();
      expect([m.width, m.height]).toEqual(sizes[name]);
      expect(m.format).toBe("jpeg");
      expect(m.exif).toBeUndefined(); // no GPS, camera or date metadata leaves the CMS
      expect(m.orientation).toBeUndefined();
      expect(m.xmp).toBeUndefined();
      expect(o.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("a landscape photo (a spread) keeps the page height: 4500 × 3000 stays whole, larger ones fit 4500 × 3000", async () => {
    for (const [w, h, view] of [[4500, 3000, [4500, 3000]], [6000, 4000, [4500, 3000]], [4000, 3000, [4000, 3000]], [6000, 3000, [4500, 2250]]] as const) {
      const src = join(dir, `wide-${w}x${h}.jpg`);
      await sharp({ create: { width: w, height: h, channels: 3, background: "#468" } }).jpeg().toFile(src);
      const r = await processPhoto(src, out(`wide-${w}x${h}`));
      expect([r.outputs.view.width, r.outputs.view.height]).toEqual(view);
      expect(Math.max(r.outputs.sample.width, r.outputs.sample.height)).toBe(1200);
    }
  });

  it("small masters are not enlarged and get a resolution warning; transparency becomes white", async () => {
    const src = join(dir, "small.png");
    await sharp({ create: { width: 900, height: 600, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toFile(src);
    const r = await processPhoto(src, out("small"));
    expect([r.outputs.view.width, r.outputs.view.height]).toEqual([900, 600]);
    expect([r.outputs.sample.width, r.outputs.sample.height]).toEqual([900, 600]);
    expect([r.outputs.thumb.width, r.outputs.thumb.height]).toEqual([480, 320]);
    expect(r.warnings[0]).toMatch(/解像度が低い（長辺 900px/);
    const { data } = await sharp(r.outputs.thumb.file).raw().toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeGreaterThan(245); // white, not black
  });

  it("an HDR master (JPEG with a gain map) keeps it in view and sample, turned with the picture; the thumbnail is SDR (B53)", async () => {
    // Stored 1800 × 1200 with a bright (4× SDR white) window top right, orientation 6: shown 1200 × 1800.
    const hdr = await hdrJpeg(dir, "hdr-stored.jpg", 1800, 1200, (x, y) => {
      const v = x > 1100 && y < 450 ? 4 : 0.03 + 0.5 * (y / 1200);
      return [v, v * 0.92, v * 0.85];
    });
    const src = join(dir, "hdr-master.jpg");
    await sharp(hdr).keepGainMap()
      .withExif({ IFD0: { Make: "TestCam", Copyright: "TEST-ONLY" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "35/1 40/1 0/1" } })
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 92 })
      .toFile(src);
    const before = await sharp(src).metadata();
    expect([before.orientation, Boolean(before.exif), Boolean(before.gainMap)]).toEqual([6, true, true]);

    const r = await processPhoto(src, out("hdr"));
    expect(r.hdr).toBe(true);
    expect(r.source).toEqual({ format: "jpeg", width: 1200, height: 1800 });
    const sizes = { view: [1200, 1800], sample: [800, 1200], thumb: [320, 480] } as const;
    for (const name of ["view", "sample", "thumb"] as const) {
      const o = r.outputs[name];
      const m = await sharp(o.file).metadata();
      expect([m.width, m.height]).toEqual(sizes[name]);
      expect(m.exif).toBeUndefined(); // no GPS / camera EXIF, as for SDR photos
      expect(m.orientation).toBeUndefined();
      expect(Boolean(m.gainMap)).toBe(name !== "thumb");
      if (name === "thumb") continue;
      expect(splitGainMapJpeg(await readFile(o.file))).not.toBeNull();
      const h = await hdrPixels(o.file);
      expect([h.width, h.height]).toEqual(sizes[name]);
      expect(h.max).toBeGreaterThan(2);
      // The gain map turned with the picture: everything brighter than SDR white is where the SDR
      // picture is bright (after orientation 6 the window is at the bottom right).
      const { data, info } = await sharp(o.file).raw().toBuffer({ resolveWithObject: true });
      let boosted = 0;
      let misplaced = 0;
      for (let p = 0; p < info.width * info.height; p++) {
        if (h.px[p * 3]! <= 1.5) continue;
        boosted++;
        if (data[p * info.channels]! < 200) misplaced++;
      }
      expect(boosted).toBeGreaterThan(info.width * info.height * 0.05);
      expect(misplaced).toBeLessThan(boosted * 0.01);
    }
  });

  it("an SDR master stays SDR", async () => {
    const src = join(dir, "sdr.jpg");
    await sharp({ create: { width: 1500, height: 1000, channels: 3, background: "#7a5" } }).jpeg().toFile(src);
    const r = await processPhoto(src, out("sdr"));
    expect(r.hdr).toBe(false);
    for (const o of Object.values(r.outputs)) {
      const m = await sharp(o.file).metadata();
      expect(m.gainMap).toBeUndefined();
      expect(m.isProgressive).toBe(true); // the usual settings, unchanged
    }
  });

  it("refuses files that are not images, and other formats", async () => {
    const html = join(dir, "page.jpg");
    await writeFile(html, "<html><script>alert(1)</script></html>");
    await expect(processPhoto(html, out("html"))).rejects.toThrow(PhotoError);
    const gif = join(dir, "anim.gif");
    await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } }).gif().toFile(gif);
    await expect(processPhoto(gif, out("gif"))).rejects.toThrow(/対応していない形式/);
  });
});
