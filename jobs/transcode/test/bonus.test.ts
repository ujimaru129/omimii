import { execFile } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { BonusError, generateTestVideo, processBonusAudio, processBonusVideo, processWallpaper } from "../src/bonus";
import { generateTestTone, probe, topLevelBoxes } from "../src/media";

// Purchase bonuses (ADR-0022). Synthetic media only (no real people, CLAUDE.md).
const run = promisify(execFile);
const dir = mkdtempSync(join(tmpdir(), "bonus-"));
const f = (name: string) => join(dir, name);

async function streams(file: string) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file]);
  return JSON.parse(stdout) as {
    streams: Array<{ codec_type: string; codec_name: string; profile?: string; pix_fmt?: string; width?: number; height?: number; side_data_list?: unknown[]; tags?: Record<string, string> }>;
    format: { tags?: Record<string, string> };
  };
}

describe("bonus wallpaper", () => {
  it("applies the orientation, strips EXIF/GPS, caps the long edge at 3000 px and writes a 480 px thumb", async () => {
    const src = f("wall.jpg");
    // Stored 4000 × 2250 with orientation 6: a portrait wallpaper, 2250 × 4000.
    await sharp({ create: { width: 4000, height: 2250, channels: 3, background: "#58a" } })
      .withExif({ IFD0: { Make: "TestCam", Copyright: "TEST-ONLY" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "35/1 40/1 0/1" } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toFile(src);
    const r = await processWallpaper(src, { media: f("wall-out.jpg"), thumb: f("wall-thumb.jpg") });
    expect([r.width, r.height]).toEqual([1688, 3000]);
    expect(r.warnings).toEqual([]);
    expect(r.durationMs).toBeNull();
    for (const [file, size] of [[r.mediaFile, [1688, 3000]], [r.thumbFile!, [270, 480]]] as const) {
      const m = await sharp(file).metadata();
      expect([m.width, m.height]).toEqual(size);
      expect(m.format).toBe("jpeg");
      expect(m.exif).toBeUndefined();
      expect(m.orientation).toBeUndefined();
      expect(m.xmp).toBeUndefined();
    }
    expect(r.mediaBytes).toBe((await readFile(r.mediaFile)).length);
    expect(r.mediaSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("never upscales, warns about a small image, flattens PNG transparency", async () => {
    const src = f("small.png");
    await sharp({ create: { width: 900, height: 1600, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 0.2 } } }).png().toFile(src);
    const r = await processWallpaper(src, { media: f("small-out.jpg"), thumb: f("small-thumb.jpg") });
    expect([r.width, r.height]).toEqual([900, 1600]);
    expect(r.warnings.join()).toContain("解像度が低い");
    const m = await sharp(r.mediaFile).metadata();
    expect(m.hasAlpha).toBe(false);
  });

  it("refuses files that are not still images", async () => {
    await writeFile(f("x.jpg"), "not an image");
    await expect(processWallpaper(f("x.jpg"), { media: f("x-out.jpg"), thumb: f("x-t.jpg") })).rejects.toBeInstanceOf(BonusError);
    const gif = f("anim.gif");
    await sharp({ create: { width: 64, height: 64, channels: 3, background: "#f00" } }).gif().toFile(gif);
    await expect(processWallpaper(gif, { media: f("g-out.jpg"), thumb: f("g-t.jpg") })).rejects.toThrow(/対応していない形式/);
  });
});

describe("bonus audio", () => {
  it("transcodes a WAV master to AAC in MP4 with no tags from the master", async () => {
    const master = f("voice.wav");
    await generateTestTone(master, 12);
    const r = await processBonusAudio(master, { media: f("voice.m4a") });
    const p = await probe(r.mediaFile);
    expect(p.codec).toBe("aac");
    expect(Math.abs((r.durationMs ?? 0) - 12_000)).toBeLessThan(150);
    expect(r.thumbFile).toBeNull();
    const s = await streams(r.mediaFile);
    expect(s.format.tags?.title).toBeUndefined();
  });

  it("refuses lossy masters", async () => {
    const lossy = f("lossy.m4a");
    await generateTestTone(lossy, 3, "m4a");
    await expect(processBonusAudio(lossy, { media: f("lossy-out.m4a") })).rejects.toThrow(/WAV・FLAC/);
  });
});

describe("bonus video", () => {
  it("re-encodes to H.264 High yuv420p + AAC, faststart, without the master's metadata, with a poster", async () => {
    const master = f("clip.mp4");
    await generateTestVideo(master, 3, "2560x1440");
    expect((await streams(master)).format.tags?.title).toBe("secret-title");
    const r = await processBonusVideo(master, { media: f("clip-out.mp4"), thumb: f("clip-poster.jpg") });
    expect([r.width, r.height]).toEqual([1920, 1080]);
    expect(Math.abs((r.durationMs ?? 0) - 3000)).toBeLessThan(200);
    expect(r.warnings).toEqual([]);
    const s = await streams(r.mediaFile);
    const v = s.streams.find((x) => x.codec_type === "video")!;
    const a = s.streams.find((x) => x.codec_type === "audio")!;
    expect(v.codec_name).toBe("h264");
    expect(v.profile).toBe("High");
    expect(v.pix_fmt).toBe("yuv420p");
    expect(a.codec_name).toBe("aac");
    expect(s.format.tags?.title).toBeUndefined();
    expect(s.format.tags?.location).toBeUndefined();
    const boxes = await topLevelBoxes(r.mediaFile);
    expect(boxes.indexOf("moov")).toBeLessThan(boxes.indexOf("mdat"));
    const poster = await sharp(r.thumbFile!).metadata();
    expect([poster.width, poster.height]).toEqual([1280, 720]);
    expect(poster.exif).toBeUndefined();
    expect(poster.comments).toBeUndefined();
    // No stray intermediate files.
    expect((await readdir(dir)).filter((n) => n.includes(".raw."))).toEqual([]);
  });

  it("applies a phone video's display rotation and keeps small videos at their size", async () => {
    const master = f("upright.mp4");
    await generateTestVideo(master, 2, "640x360", { rotate90: true });
    const r = await processBonusVideo(master, { media: f("upright-out.mp4"), thumb: f("upright-poster.jpg") });
    expect([r.width, r.height]).toEqual([360, 640]);
    expect(r.warnings.join()).toContain("解像度が低い");
    const v = (await streams(r.mediaFile)).streams.find((x) => x.codec_type === "video")!;
    expect(v.side_data_list ?? []).toEqual([]);
    const poster = await sharp(r.thumbFile!).metadata();
    expect([poster.width, poster.height]).toEqual([360, 640]);
  });

  it("refuses non-video input", async () => {
    const wav = f("not-video.wav");
    await generateTestTone(wav, 2);
    await expect(processBonusVideo(wav, { media: f("nv.mp4"), thumb: f("nv.jpg") })).rejects.toBeInstanceOf(BonusError);
  });
});
