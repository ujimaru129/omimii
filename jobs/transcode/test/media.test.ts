import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generateTestTone, makePreview, probe, qcMaster, sideChannelPeakDb, transcodeDelivery } from "../src/media";

const dir = mkdtempSync(join(tmpdir(), "tx-"));

describe("transcode pipeline (ffmpeg)", () => {
  it("QC accepts a 48k/24bit stereo master and produces a faststart AAC delivery + preview", async () => {
    const master = join(dir, "m.wav");
    await generateTestTone(master, 95);
    const qc = await qcMaster(master);
    expect(qc.problems).toEqual([]);
    expect(qc.probe).toMatchObject({ codec: "pcm_s24le", channels: 2, sampleRate: 48000 });

    const d = await transcodeDelivery(master, join(dir, "d.m4a"));
    expect(d.probe).toMatchObject({ codec: "aac", channels: 2, sampleRate: 48000 });
    expect(Math.abs(d.probe.durationMs - 95_000)).toBeLessThan(100);
    expect(d.boxes.indexOf("moov")).toBeLessThan(d.boxes.indexOf("mdat"));
    expect(d.sha256).toMatch(/^[0-9a-f]{64}$/);
    // Target 256 kbps (~32 KB/s). Pure tones encode below target (~25 KB/s observed with the
    // native ffmpeg AAC encoder), so size estimates must be re-measured with real masters.
    expect(d.bytes / 95).toBeGreaterThan(15_000);
    expect(d.bytes / 95).toBeLessThan(36_000);
    // channels were not folded to mono
    expect(await sideChannelPeakDb(d.file)).toBeGreaterThan(-40);

    const p = await makePreview(master, join(dir, "p.m4a"), 0, 60);
    expect(Math.abs(p.probe.durationMs - 60_000)).toBeLessThan(100);
  }, 60_000);

  it("QC rejects mono-duplicated and non-48k masters", async () => {
    const stereo = join(dir, "s.wav");
    await generateTestTone(stereo, 31);
    const mono = join(dir, "mono.wav");
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", stereo, "-af", "pan=stereo|c0=c0|c1=c0", "-c:a", "pcm_s24le", mono]);
    expect((await qcMaster(mono)).problems.join()).toMatch(/identical/);
    const sr44 = join(dir, "44.wav");
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", stereo, "-ar", "44100", "-c:a", "pcm_s16le", sr44]);
    const qc = await qcMaster(sr44);
    expect(qc.problems.join()).toMatch(/48 kHz/);
    expect(qc.problems.join()).toMatch(/24-bit/);
    expect((await probe(sr44)).sampleRate).toBe(44100);
  }, 60_000);

  it("QC accepts a 24-bit FLAC master (same samples as the WAV), rejects 16-bit and mislabeled files", async () => {
    const wav = join(dir, "f.wav");
    await generateTestTone(wav, 32);
    const flac24 = join(dir, "f24.flac");
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", wav, "-c:a", "flac", flac24]);
    const qc = await qcMaster(flac24, "flac");
    expect(qc.problems).toEqual([]);
    expect(qc.probe).toMatchObject({ codec: "flac", formatName: "flac", channels: 2, sampleRate: 48000, bitsPerRawSample: 24 });
    // lossless: decoded samples are bit-identical to the WAV master
    const md5 = (f: string) => execFileSync("ffmpeg", ["-loglevel", "error", "-i", f, "-map", "0:a", "-c:a", "pcm_s24le", "-f", "md5", "-"]).toString().trim();
    expect(md5(flac24)).toBe(md5(wav));
    // and it transcodes like a WAV master
    const d = await transcodeDelivery(flac24, join(dir, "fd.m4a"));
    expect(d.probe).toMatchObject({ codec: "aac", channels: 2, sampleRate: 48000 });

    const flac16 = join(dir, "f16.flac");
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-i", wav, "-c:a", "flac", "-sample_fmt", "s16", flac16]);
    expect((await qcMaster(flac16, "flac")).problems.join()).toMatch(/FLAC master must be 24-bit \(got 16-bit\)/);
    // the container must match what was declared at upload
    expect((await qcMaster(flac24, "wav")).problems.join()).toMatch(/file is flac, but was uploaded as wav/);
    expect((await qcMaster(wav, "flac")).problems.join()).toMatch(/file is wav, but was uploaded as flac/);
  }, 60_000);

  it("preview length is constrained to 30–90 s", async () => {
    await expect(makePreview("x.wav", "y.m4a", 0, 120)).rejects.toThrow(/30–90/);
  });
});
