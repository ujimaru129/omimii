import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open, stat } from "node:fs/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
/**
 * A hung or runaway ffmpeg is killed before the job's 30-minute lease runs out, so the job fails
 * (and is retried a bounded number of times) instead of being claimed again while still running.
 */
export const FFMPEG_TIMEOUT_MS = Number(process.env.FFMPEG_TIMEOUT_MS ?? 25 * 60_000);
const run = (cmd: string, args: string[], opts: { maxBuffer?: number } = {}) =>
  exec(cmd, args, { maxBuffer: 8 << 20, ...opts, timeout: FFMPEG_TIMEOUT_MS, killSignal: "SIGKILL" });
const FFMPEG = process.env.FFMPEG_PATH ?? "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH ?? "ffprobe";

/**
 * Synthetic stereo test tone (no real voices, CLAUDE.md). Left/right use different frequencies so a
 * channel swap or mono fold-down is detectable. A short 1 kHz "tick" every 60 s on both channels
 * gives an audible landmark for seek tests (T16). Level ≈ -23 LUFS, true peak ≈ -10.5 dBTP (sine source amplitude is 1/8).
 */
export async function generateTestTone(out: string, seconds: number, format: "wav" | "m4a" = "wav"): Promise<void> {
  const filter =
    `sine=frequency=440:sample_rate=48000:duration=${seconds}[l];` +
    `sine=frequency=660:sample_rate=48000:duration=${seconds}[r];` +
    `[l][r]join=inputs=2:channel_layout=stereo,volume=0.6,` +
    `volume=enable='lt(mod(t\\,60)\\,0.15)':volume=4[a]`;
  const codec = format === "wav" ? ["-c:a", "pcm_s24le"] : ["-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart"];
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", "-filter_complex", filter, "-map", "[a]", "-ar", "48000", "-ac", "2", ...codec, out], {
    maxBuffer: 1 << 20,
  });
}

export interface ProbeResult {
  codec: string;
  channels: number;
  sampleRate: number;
  durationMs: number;
  bitRate: number | null;
  sampleFmt: string | null;
  bitsPerRawSample: number | null;
  /** Container as ffprobe reports it, e.g. "wav", "flac", "mov,mp4,m4a,3gp,3g2,mj2". */
  formatName: string;
}

export async function probe(file: string): Promise<ProbeResult> {
  const { stdout } = await run(FFPROBE, ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", "-select_streams", "a:0", file]);
  const j = JSON.parse(stdout) as {
    streams: { codec_name: string; channels: number; sample_rate: string; sample_fmt?: string; bits_per_raw_sample?: string; bit_rate?: string }[];
    format: { duration: string; bit_rate?: string; format_name: string };
  };
  const s = j.streams[0];
  if (!s) throw new Error("no audio stream");
  return {
    codec: s.codec_name,
    channels: s.channels,
    sampleRate: Number(s.sample_rate),
    // No duration (NaN) reads as 0, which the callers refuse ("長さが分かりません").
    durationMs: Number.isFinite(Number(j.format.duration)) ? Math.round(Number(j.format.duration) * 1000) : 0,
    bitRate: s.bit_rate ? Number(s.bit_rate) : j.format.bit_rate ? Number(j.format.bit_rate) : null,
    sampleFmt: s.sample_fmt ?? null,
    bitsPerRawSample: s.bits_per_raw_sample ? Number(s.bits_per_raw_sample) : null,
    formatName: j.format.format_name,
  };
}

/** Peak level (dBFS) of L−R. Very low means both channels are identical (mono fold-down). */
export async function sideChannelPeakDb(file: string): Promise<number> {
  const { stderr } = await run(FFMPEG, ["-hide_banner", "-nostats", "-i", file, "-af", "pan=mono|c0=c0-c1,volumedetect", "-f", "null", "-"], {
    maxBuffer: 8 << 20,
  });
  const m = /max_volume:\s*(-?[\d.]+|-inf) dB/.exec(stderr);
  if (!m?.[1]) throw new Error("volumedetect failed");
  return m[1] === "-inf" ? -Infinity : Number(m[1]);
}

/** Integrated loudness / true peak, MEASURED ONLY. We never normalise audio (SPEC 6). */
export async function loudness(file: string): Promise<{ integratedLufs: number; truePeakDbtp: number }> {
  const { stderr } = await run(FFMPEG, ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128=peak=true", "-f", "null", "-"], { maxBuffer: 64 << 20 });
  const summary = stderr.slice(stderr.lastIndexOf("Summary:"));
  const i = /I:\s*(-?[\d.]+) LUFS/.exec(summary);
  const tp = /Peak:\s*(-?[\d.]+|-inf) dBFS/.exec(summary);
  if (!i?.[1] || !tp?.[1]) throw new Error("ebur128 failed");
  return { integratedLufs: Number(i[1]), truePeakDbtp: tp[1] === "-inf" ? -Infinity : Number(tp[1]) };
}

export async function sha256File(file: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk as Buffer);
  return h.digest("hex");
}

/** Top-level MP4 box order. faststart ⇒ "moov" precedes "mdat" (required for fast seek/stream). */
export async function topLevelBoxes(file: string): Promise<string[]> {
  const fh = await open(file, "r");
  try {
    const { size } = await fh.stat();
    const boxes: string[] = [];
    let pos = 0;
    const header = Buffer.alloc(16);
    while (pos + 8 <= size && boxes.length < 64) {
      await fh.read(header, 0, 16, pos);
      let len = header.readUInt32BE(0);
      const type = header.toString("latin1", 4, 8);
      if (len === 1) len = Number(header.readBigUInt64BE(8));
      else if (len === 0) len = size - pos;
      if (len < 8) throw new Error(`bad box length at ${pos}`);
      boxes.push(type);
      pos += len;
    }
    return boxes;
  } finally {
    await fh.close();
  }
}

export interface MasterQc {
  ok: boolean;
  problems: string[];
  probe: ProbeResult;
  loudness: { integratedLufs: number; truePeakDbtp: number };
  sidePeakDb: number;
}

export type MasterFormat = "wav" | "flac";

/**
 * Lossless 24-bit check. WAV must be PCM s24le; FLAC (same samples, roughly half the size) must
 * carry 24-bit samples (ffmpeg decodes them as s32 with bits_per_raw_sample = 24).
 */
function masterCodecProblem(p: ProbeResult, expected?: MasterFormat): string | null {
  const container = p.formatName.split(",")[0];
  if (expected && container !== expected) return `file is ${container ?? "unknown"}, but was uploaded as ${expected}`;
  if (container === "wav") return p.codec === "pcm_s24le" ? null : `WAV master must be PCM 24-bit (got ${p.codec})`;
  if (container === "flac") {
    if (p.codec !== "flac") return `FLAC master has unexpected codec ${p.codec}`;
    return p.bitsPerRawSample === 24 ? null : `FLAC master must be 24-bit (got ${p.bitsPerRawSample ?? "unknown"}-bit)`;
  }
  return `master must be WAV or FLAC (got ${p.formatName})`;
}

/** SPEC 6 master requirements. Loudness targets are internal guidance → warnings, not failures. */
export async function qcMaster(file: string, expected?: MasterFormat): Promise<MasterQc & { warnings: string[] }> {
  const p = await probe(file);
  const problems: string[] = [];
  const warnings: string[] = [];
  const codecProblem = masterCodecProblem(p, expected);
  if (codecProblem) problems.push(codecProblem);
  if (p.sampleRate !== 48000) problems.push(`master must be 48 kHz (got ${p.sampleRate})`);
  if (p.channels !== 2) problems.push(`master must be stereo (got ${p.channels} ch)`);
  const side = p.channels === 2 ? await sideChannelPeakDb(file) : -Infinity;
  if (side < -80) problems.push("left and right channels are identical (mono fold-down is not allowed for binaural masters)");
  const l = await loudness(file);
  if (l.truePeakDbtp > -1) problems.push(`peak ${l.truePeakDbtp} dBFS is too close to clipping`);
  if (l.integratedLufs > -20 || l.integratedLufs < -24) warnings.push(`integrated loudness ${l.integratedLufs} LUFS outside -24..-20 guidance (listen-check)`);
  if (l.truePeakDbtp > -2) warnings.push(`true peak ${l.truePeakDbtp} dBTP above -2 guidance`);
  return { ok: problems.length === 0, problems, warnings, probe: p, loudness: l, sidePeakDb: side };
}

export interface DeliveryResult {
  file: string;
  bytes: number;
  sha256: string;
  probe: ProbeResult;
  boxes: string[];
}

async function describe(file: string): Promise<DeliveryResult> {
  const [s, sha, p, boxes] = await Promise.all([stat(file), sha256File(file), probe(file), topLevelBoxes(file)]);
  return { file, bytes: s.size, sha256: sha, probe: p, boxes };
}

/** SPEC 6 delivery: AAC-LC 256 kbps stereo 48 kHz, faststart. Channel order preserved (-ac 2, no pan). */
export async function transcodeDelivery(master: string, out: string): Promise<DeliveryResult> {
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", "-i", master, "-map", "0:a:0",
    // No tags, chapters or encoder info from the master (recorder / DAW tags can carry real names).
    "-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact", "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", out]);
  const d = await describe(out);
  if (d.boxes.indexOf("moov") > d.boxes.indexOf("mdat")) throw new Error("faststart failed: moov after mdat");
  return d;
}

/** Independent preview file (30–90 s) cut from the master: the full track URL is never exposed. */
export async function makePreview(master: string, out: string, startSec: number, seconds: number): Promise<DeliveryResult> {
  if (seconds < 30 || seconds > 90) throw new Error("preview must be 30–90 s");
  await run(FFMPEG, [
    "-hide_banner", "-loglevel", "error", "-y", "-ss", String(startSec), "-t", String(seconds), "-i", master,
    "-map", "0:a:0", "-map_metadata", "-1", "-map_chapters", "-1", "-fflags", "+bitexact", "-af", `afade=t=in:d=1,afade=t=out:st=${seconds - 2}:d=2`,
    "-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", out,
  ]);
  return describe(out);
}
