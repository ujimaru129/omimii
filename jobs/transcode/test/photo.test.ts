import { mkdtempSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { PhotoError, processPhoto } from "../src/photo";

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

  it("refuses files that are not images, and other formats", async () => {
    const html = join(dir, "page.jpg");
    await writeFile(html, "<html><script>alert(1)</script></html>");
    await expect(processPhoto(html, out("html"))).rejects.toThrow(PhotoError);
    const gif = join(dir, "anim.gif");
    await sharp({ create: { width: 10, height: 10, channels: 3, background: "#000" } }).gif().toFile(gif);
    await expect(processPhoto(gif, out("gif"))).rejects.toThrow(/対応していない形式/);
  });
});
