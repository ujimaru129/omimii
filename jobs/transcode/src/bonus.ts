import { execFile } from "node:child_process";
import { rm, stat } from "node:fs/promises";
import { promisify } from "node:util";
import sharp from "sharp";
import { FFMPEG_TIMEOUT_MS, probe, sha256File, topLevelBoxes, transcodeDelivery } from "./media";

/**
 * Purchase bonus processing (ADR-0022). Every output carries no metadata from the master (camera
 * EXIF / GPS, recorder tags, encoder names of the original), and is never upscaled.
 *   wallpaper  JPEG, long edge up to 3000 px (a current large phone screen is 2868 px) + 480 px thumb.
 *              Buyers get their own copy with the purchase code marked in (ADR-0021).
 *   audio      AAC-LC 256 kbps, as the voice tracks (from a lossless WAV / FLAC master).
 *   video      H.264 (High, yuv420p) up to 1920 px long edge + AAC 160 kbps, MP4 faststart, and a
 *              poster JPEG. Played in the app / site only.
 */
const exec = promisify(execFile);
const run = (cmd: string, args: string[], opts: { maxBuffer?: number } = {}) =>
  exec(cmd, args, { maxBuffer: 8 << 20, ...opts, timeout: FFMPEG_TIMEOUT_MS, killSignal: "SIGKILL" });
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";

export const BONUS_LIMITS = {
  wallpaperLongEdge: 3000,
  thumbLongEdge: 480,
  videoLongEdge: 1920,
  posterLongEdge: 1280,
  maxMinutes: 60,
} as const;

/** Decompression-bomb guard, as for photos. */
const MAX_INPUT_PIXELS = 100_000_000;

export class BonusError extends Error {}

export interface BonusOutput {
  mediaFile: string;
  mediaBytes: number;
  mediaSha256: string;
  thumbFile: string | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  warnings: string[];
}

async function jpeg(master: string, out: string, longEdge: number, quality: number) {
  return sharp(master, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" })
    .rotate()
    .resize({ width: longEdge, height: longEdge, fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .toColourspace("srgb")
    .jpeg({ quality, progressive: true, mozjpeg: true })
    .toFile(out);
}

export async function processWallpaper(master: string, files: { media: string; thumb: string }): Promise<BonusOutput> {
  sharp.cache(false);
  let meta;
  try {
    meta = await sharp(master, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  } catch (e) {
    throw new BonusError(`画像として読めません（${(e as Error).message}）`);
  }
  if (!meta.format || !["jpeg", "png", "webp"].includes(meta.format)) {
    throw new BonusError(`対応していない形式です（${meta.format ?? "不明"}）。JPEG・PNG・WebP を使ってください`);
  }
  if ((meta.pages ?? 1) > 1) throw new BonusError("アニメーション画像は使えません");
  let main;
  try {
    main = await jpeg(master, files.media, BONUS_LIMITS.wallpaperLongEdge, 92);
    await jpeg(master, files.thumb, BONUS_LIMITS.thumbLongEdge, 78);
  } catch (e) {
    throw new BonusError(`画像の変換に失敗しました（${(e as Error).message}）`);
  }
  const warnings: string[] = [];
  if (Math.max(main.width, main.height) < 2000) warnings.push(`解像度が低い（長辺 ${Math.max(main.width, main.height)}px。スマホの壁紙には 2500px 以上を推奨）`);
  return {
    mediaFile: files.media, mediaBytes: (await stat(files.media)).size, mediaSha256: await sha256File(files.media),
    thumbFile: files.thumb, width: main.width, height: main.height, durationMs: null, warnings,
  };
}

export async function processBonusAudio(master: string, files: { media: string }): Promise<BonusOutput> {
  let p;
  try {
    p = await probe(master);
  } catch (e) {
    throw new BonusError(`音声として読めません（${(e as Error).message}）`);
  }
  if (!["wav", "flac"].some((f) => p.formatName.split(",").includes(f))) throw new BonusError(`対応していない形式です（${p.formatName}）。WAV・FLAC を使ってください`);
  if (!(p.durationMs > 0)) throw new BonusError("長さが分かりません");
  if (p.durationMs > BONUS_LIMITS.maxMinutes * 60_000) throw new BonusError(`長すぎます（${BONUS_LIMITS.maxMinutes} 分まで）`);
  const d = await transcodeDelivery(master, files.media);
  const warnings: string[] = [];
  if (p.channels !== 2) warnings.push(`ステレオではありません（${p.channels} ch）`);
  return { mediaFile: d.file, mediaBytes: d.bytes, mediaSha256: d.sha256, thumbFile: null, width: null, height: null, durationMs: d.probe.durationMs, warnings };
}

interface VideoProbe { width: number; height: number; durationMs: number; hasAudio: boolean; formatName: string }

async function probeVideo(file: string): Promise<VideoProbe> {
  const { stdout } = await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file], { maxBuffer: 8 << 20 });
  const j = JSON.parse(stdout) as {
    streams: Array<{ codec_type: string; width?: number; height?: number; disposition?: { attached_pic?: number } }>;
    format: { duration?: string; format_name: string };
  };
  const v = j.streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!v?.width || !v.height) throw new BonusError("映像が入っていません");
  return {
    width: v.width, height: v.height,
    durationMs: Number.isFinite(Number(j.format.duration)) ? Math.round(Number(j.format.duration) * 1000) : 0,
    hasAudio: j.streams.some((s) => s.codec_type === "audio"),
    formatName: j.format.format_name,
  };
}

/** Even width / height inside `longEdge`, never upscaled (ffmpeg applies the rotation first). */
function scaleFilter(longEdge: number): string {
  return `scale=w='trunc(min(iw\\,if(gte(iw\\,ih)\\,${longEdge}\\,${longEdge}*iw/ih))/2)*2':h='trunc(min(ih\\,if(gte(iw\\,ih)\\,${longEdge}*ih/iw\\,${longEdge}))/2)*2'`;
}

export async function processBonusVideo(master: string, files: { media: string; thumb: string }): Promise<BonusOutput> {
  let p: VideoProbe;
  try {
    p = await probeVideo(master);
  } catch (e) {
    if (e instanceof BonusError) throw e;
    throw new BonusError(`動画として読めません（${(e as Error).message}）`);
  }
  if (!p.formatName.split(",").some((f) => ["mov", "mp4"].includes(f))) throw new BonusError(`対応していない形式です（${p.formatName}）。MP4・MOV を使ってください`);
  if (!(p.durationMs > 0)) throw new BonusError("長さが分かりません");
  if (p.durationMs > BONUS_LIMITS.maxMinutes * 60_000) throw new BonusError(`長すぎます（${BONUS_LIMITS.maxMinutes} 分まで）`);
  try {
    await run(FFMPEG, [
      "-hide_banner", "-loglevel", "error", "-y", "-i", master,
      "-map", "0:v:0", "-map", "0:a:0?", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
      "-vf", `${scaleFilter(BONUS_LIMITS.videoLongEdge)},format=yuv420p`,
      "-c:v", "libx264", "-preset", "medium", "-profile:v", "high", "-crf", "21", "-maxrate", "8M", "-bufsize", "16M",
      "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
      "-movflags", "+faststart", files.media,
    ], { maxBuffer: 8 << 20 });
    const posterAt = Math.min(1, p.durationMs / 10_000);
    await run(FFMPEG, [
      "-hide_banner", "-loglevel", "error", "-y", "-ss", posterAt.toFixed(2), "-i", master, "-map", "0:v:0", "-frames:v", "1",
      "-vf", scaleFilter(BONUS_LIMITS.posterLongEdge), "-map_metadata", "-1", "-q:v", "3", `${files.thumb}.raw.jpg`,
    ]);
    // Re-encode through sharp: a clean JPEG without encoder comments.
    await sharp(`${files.thumb}.raw.jpg`).jpeg({ quality: 82, progressive: true, mozjpeg: true }).toFile(files.thumb);
  } catch (e) {
    throw new BonusError(`動画の変換に失敗しました（${(e as Error).message.split("\n")[0]}）`);
  } finally {
    await rm(`${files.thumb}.raw.jpg`, { force: true });
  }
  const out = await probeVideo(files.media);
  const boxes = await topLevelBoxes(files.media);
  if (boxes.indexOf("moov") > boxes.indexOf("mdat")) throw new Error("faststart failed: moov after mdat");
  const warnings: string[] = [];
  if (!p.hasAudio) warnings.push("音声が入っていません");
  if (Math.max(p.width, p.height) < 1280) warnings.push(`解像度が低い（長辺 ${Math.max(p.width, p.height)}px）`);
  return {
    mediaFile: files.media, mediaBytes: (await stat(files.media)).size, mediaSha256: await sha256File(files.media),
    thumbFile: files.thumb, width: out.width, height: out.height, durationMs: out.durationMs, warnings,
  };
}

/** Synthetic test video (colour bars + tone; no real people, CLAUDE.md). */
export async function generateTestVideo(out: string, seconds: number, size = "1280x720", opts: { rotate90?: boolean } = {}): Promise<void> {
  await run(FFMPEG, [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", `testsrc2=size=${size}:rate=30:duration=${seconds}`,
    "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${seconds}`,
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
    "-metadata", "title=secret-title", "-metadata", "location=+35.6+139.7/",
    opts.rotate90 ? `${out}.tmp.mp4` : out,
  ]);
  // A phone video shot upright: stored landscape with a 90° display rotation.
  if (opts.rotate90) {
    await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", "-display_rotation", "90", "-i", `${out}.tmp.mp4`, "-c", "copy", out]);
    await rm(`${out}.tmp.mp4`, { force: true });
  }
}
