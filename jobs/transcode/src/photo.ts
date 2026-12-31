import { readFile, stat, writeFile } from "node:fs/promises";
import sharp, { type Metadata, type OutputInfo } from "sharp";
import { attachGainMap } from "./gainmap";
import { sha256File } from "./media";

/**
 * Photobook photo processing (ADR-0018). From the uploaded master (JPEG / PNG / WebP) it writes three
 * JPEG sizes. Every output:
 *   - has the camera orientation applied (EXIF Orientation), so no viewer has to honour it;
 *   - carries NO metadata: EXIF (GPS location of the shoot, camera serial, dates), XMP and IPTC are
 *     dropped, and colours are converted to sRGB;
 *   - is never larger than the master (no upscaling).
 * Transparent PNG / WebP areas are flattened onto white.
 *
 * HDR (B53, ADR-0047): a JPEG master with a gain map (ISO 21496-1 / Ultra HDR, e.g. a Lightroom HDR
 * export) keeps it in the view and sample copies (sharp `keepGainMap`: the gain map is turned and
 * scaled with the picture), so HDR screens show the photo brighter where it was edited to be. Only
 * the quality setting applies to those two (no progressive / mozjpeg), and `attachGainMap` rewrites
 * them without EXIF and with both kinds of gain map metadata. The thumbnail is always SDR.
 */
/**
 * view: 3000 px on the long edge, except a landscape photo (a two-page spread), which keeps the page
 * height: it fits 4500 × 3000 (PHOTO_SIZES / PHOTO_VIEW_LANDSCAPE in @mimii/domain, 2026-12-28).
 */
export const VIEW_LANDSCAPE_BOX = { width: 4500, height: 3000 } as const;
/** The copies that keep the gain map of an HDR master. */
export const HDR_OUTPUTS: ReadonlySet<PhotoOutputName> = new Set(["view", "sample"]);
export const PHOTO_OUTPUTS = {
  view: { longEdge: 3000, quality: 88 },
  sample: { longEdge: 1200, quality: 80 },
  thumb: { longEdge: 480, quality: 78 },
} as const;
export type PhotoOutputName = keyof typeof PHOTO_OUTPUTS;

/** Decompression-bomb guard: 100 megapixels (a 12,000 × 8,000 master is still fine). */
const MAX_INPUT_PIXELS = 100_000_000;
/** Below this long edge the viewing copy looks soft on phones; reported as a warning, not refused. */
export const LOW_RESOLUTION_LONG_EDGE = 1600;

export interface PhotoOutput {
  file: string;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
}

export interface ProcessedPhoto {
  source: { format: string; width: number; height: number };
  /** The master has a gain map, kept in the view and sample copies. */
  hdr: boolean;
  outputs: Record<PhotoOutputName, PhotoOutput>;
  warnings: string[];
}

export class PhotoError extends Error {}

export async function processPhoto(master: string, outFile: (name: PhotoOutputName) => string): Promise<ProcessedPhoto> {
  sharp.cache(false);
  let meta: Metadata;
  try {
    meta = await sharp(master, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch (e) {
    throw new PhotoError(`画像として読めません（${(e as Error).message}）`);
  }
  if (!meta.format || !["jpeg", "png", "webp"].includes(meta.format)) {
    throw new PhotoError(`対応していない形式です（${meta.format ?? "不明"}）。JPEG・PNG・WebP を使ってください`);
  }
  if ((meta.pages ?? 1) > 1) throw new PhotoError("アニメーション画像は使えません");
  // Displayed size after the orientation is applied (orientations 5–8 swap width and height).
  const swap = (meta.orientation ?? 1) >= 5;
  const width = swap ? (meta.height ?? 0) : (meta.width ?? 0);
  const height = swap ? (meta.width ?? 0) : (meta.height ?? 0);
  if (!width || !height) throw new PhotoError("画像の大きさが分かりません");
  const hdr = meta.format === "jpeg" && Boolean(meta.gainMap);

  const outputs = {} as Record<PhotoOutputName, PhotoOutput>;
  for (const name of Object.keys(PHOTO_OUTPUTS) as PhotoOutputName[]) {
    const o = PHOTO_OUTPUTS[name];
    const file = outFile(name);
    let info: OutputInfo;
    const keep = hdr && HDR_OUTPUTS.has(name);
    try {
      let img = sharp(master, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" })
        .rotate()
        .resize({ ...(name === "view" && width > height ? VIEW_LANDSCAPE_BOX : { width: o.longEdge, height: o.longEdge }), fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .toColourspace("srgb");
      if (keep) img = img.keepGainMap();
      info = await img.jpeg({ quality: o.quality, progressive: true, mozjpeg: true }).toFile(file);
      if (keep) {
        const out = await readFile(file);
        await writeFile(file, attachGainMap(out, out));
      }
    } catch (e) {
      throw new PhotoError(`画像の変換に失敗しました（${(e as Error).message}）`);
    }
    outputs[name] = { file, width: info.width, height: info.height, bytes: (await stat(file)).size, sha256: await sha256File(file) };
  }
  const warnings: string[] = [];
  if (Math.max(width, height) < LOW_RESOLUTION_LONG_EDGE) {
    warnings.push(`解像度が低い（長辺 ${Math.max(width, height)}px。${LOW_RESOLUTION_LONG_EDGE}px 以上を推奨）`);
  }
  return { source: { format: meta.format, width, height }, hdr, outputs, warnings };
}
