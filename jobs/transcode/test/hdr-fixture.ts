import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";

/**
 * Synthetic HDR photos for the tests (no real photos, CLAUDE.md). sharp cannot take float pixels as
 * scRGB directly (raw input is read as 8/16-bit sRGB), so the pixels are written as a libvips native
 * file (.v: a 64-byte header, then the pixels) marked as scRGB float: linear light, 1.0 = SDR white,
 * above 1.0 = brighter than SDR white. libvips saves an scRGB image as JPEG with a gain map
 * (libultrahdr), so the fixture's gain map is made by the same library that reads it back, not by
 * our own code.
 */
export async function scrgbFile(file: string, width: number, height: number, px: (x: number, y: number) => [number, number, number]): Promise<string> {
  const f = new Float32Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      const [r, g, b] = px(x, y);
      f[i] = r;
      f[i + 1] = g;
      f[i + 2] = b;
    }
  }
  const head = Buffer.alloc(64);
  head.writeUInt32BE(0xb6a6f208, 0); // VIPS_MAGIC_INTEL: little-endian data
  head.writeInt32LE(width, 4);
  head.writeInt32LE(height, 8);
  head.writeInt32LE(3, 12); // bands
  head.writeInt32LE(32, 16); // bits per band (unused)
  head.writeInt32LE(6, 20); // VIPS_FORMAT_FLOAT
  head.writeInt32LE(0, 24); // no coding
  head.writeInt32LE(28, 28); // VIPS_INTERPRETATION_scRGB
  head.writeFloatLE(1, 32);
  head.writeFloatLE(1, 36);
  await writeFile(file, Buffer.concat([head, Buffer.from(f.buffer)]));
  return file;
}

/** A JPEG with a gain map (ISO 21496-1, written by libultrahdr through libvips). */
export async function hdrJpeg(dir: string, name: string, width: number, height: number, px: (x: number, y: number) => [number, number, number], quality = 92): Promise<string> {
  const v = await scrgbFile(join(dir, `${name}.v`), width, height, px);
  const file = join(dir, name);
  await sharp(v).toColourspace("scrgb").jpeg({ quality }).toFile(file);
  return file;
}

/** sRGB 0–255 → linear (for building scRGB pixels from an SDR-looking pattern). */
export const linear = (v: number) => {
  const c = Math.max(0, v) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

/** The photo decoded to HDR with its gain map (scRGB float): the highest value and all values. */
export async function hdrPixels(input: string | Buffer): Promise<{ max: number; width: number; height: number; px: Float32Array }> {
  const { data, info } = await sharp(input).withGainMap().raw({ depth: "float" }).toBuffer({ resolveWithObject: true });
  const px = new Float32Array(data.buffer, data.byteOffset, data.length / 4);
  let max = 0;
  for (const v of px) if (v > max) max = v;
  return { max, width: info.width, height: info.height, px };
}
