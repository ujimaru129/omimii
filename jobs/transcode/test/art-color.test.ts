import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contrastRatio, darkenForWhiteText } from "@mimii/domain";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { ArtColorError, artColorOfImage, trackArtworkKey } from "../src/art-color";

const dir = mkdtempSync(join(tmpdir(), "art-color-"));

/** An image made of horizontal / vertical bands: [colour, from, to) in pixels. */
async function bands(file: string, width: number, height: number, parts: { color: string; left?: number; top?: number; width?: number; height?: number }[]) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${parts
    .map((p) => `<rect x="${p.left ?? 0}" y="${p.top ?? 0}" width="${p.width ?? width}" height="${p.height ?? height}" fill="${p.color}"/>`)
    .join("")}</svg>`;
  await sharp(Buffer.from(svg)).png().toFile(file);
  return file;
}

describe("artColorOfImage (sharp)", () => {
  it("takes the bottom quarter of the square crop and darkens it for white text", async () => {
    const f = await bands(join(dir, "sq.png"), 400, 400, [{ color: "#FFFFFF" }, { color: "#FFD400", top: 300, height: 100 }]);
    const c = await artColorOfImage(f, "square");
    expect(c).toBe(darkenForWhiteText("#FFD400"));
    expect(contrastRatio(c, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
  });

  it("ignores what the crop cuts off (side bands of a wide image, top and bottom of a tall cover)", async () => {
    const wide = await bands(join(dir, "wide.png"), 900, 300, [{ color: "#FFFFFF" }, { color: "#1E3A5F", left: 300, width: 300 }]);
    // (the small working copy blurs the band edges a little)
    expect(contrastRatio(await artColorOfImage(wide, "square"), "#1E3A5F")).toBeLessThan(1.05);
    // 2:3 cover of a 200 x 600 image: the centred 200 x 300; its bottom quarter is y 375..449.
    const tall = await bands(join(dir, "tall.png"), 200, 600, [{ color: "#FFFFFF" }, { color: "#3B2A1A", top: 375, height: 75 }]);
    expect(contrastRatio(await artColorOfImage(tall, "cover"), "#3B2A1A")).toBeLessThan(1.05);
  });

  it("applies the camera orientation and flattens transparency onto white", async () => {
    // Stored sideways (bottom band on the right); EXIF orientation 6 turns it upright.
    const raw = await bands(join(dir, "rot-src.png"), 400, 400, [{ color: "#FFFFFF" }, { color: "#0B3D2E", left: 300, width: 100 }]);
    const rotated = join(dir, "rot.jpg");
    await sharp(raw).jpeg({ quality: 100 }).withMetadata({ orientation: 6 }).toFile(rotated);
    const c = await artColorOfImage(rotated, "square");
    expect(contrastRatio(c, "#0B3D2E")).toBeLessThan(1.1);
    const clear = join(dir, "clear.png");
    await sharp({ create: { width: 10, height: 10, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toFile(clear);
    expect(await artColorOfImage(clear, "square")).toBe("#767676"); // white, darkened
  });

  it("refuses what is not an image", async () => {
    const bad = join(dir, "bad.png");
    writeFileSync(bad, "<html>not an image</html>");
    await expect(artColorOfImage(bad, "square")).rejects.toBeInstanceOf(ArtColorError);
  });

  it("reads only artwork URLs made by our CMS upload, for that track", () => {
    const t = "0a1b2c3d-0000-4000-8000-000000000001";
    const u = "1a1b2c3d-0000-4000-8000-000000000002";
    expect(trackArtworkKey(t, `https://pub.example/artwork/tracks/${t}/${u}.png`)).toBe(`artwork/tracks/${t}/${u}.png`);
    expect(trackArtworkKey(t, `http://localhost:3000/api/dev/storage/public/artwork/tracks/${t}/${u}.webp`)).toBe(`artwork/tracks/${t}/${u}.webp`);
    expect(trackArtworkKey(t, `https://pub.example/artwork/tracks/${u}/${u}.png`)).toBeNull(); // another track's
    expect(trackArtworkKey(t, "https://images.example.com/cover.png")).toBeNull();
    expect(trackArtworkKey(t, `https://pub.example/artwork/tracks/${t}/${u}.svg`)).toBeNull();
    expect(trackArtworkKey(t, `https://pub.example/artwork/tracks/${t}/../${u}.png`)).toBeNull();
  });
});
