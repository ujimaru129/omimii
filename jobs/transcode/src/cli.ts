/**
 * Usage:
 *   pnpm tone <seconds> <out.wav>                 synthetic stereo test master
 *   pnpm process <master.wav> <trackId> [version] QC → delivery m4a → preview → JSON metadata
 * Output goes under jobs/transcode/out/{delivery,previews}/<trackId>/v<version>/ (git-ignored).
 * In production this runs as a queue worker (media_jobs) against R2; uploading is out of scope here.
 */
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateTestTone, makePreview, qcMaster, transcodeDelivery } from "./media";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "out");
const [cmd, ...args] = process.argv.slice(2);

if (cmd === "tone") {
  const [seconds, out] = args;
  if (!seconds || !out) throw new Error("usage: tone <seconds> <out.wav>");
  await mkdir(dirname(out), { recursive: true });
  await generateTestTone(out, Number(seconds));
  console.info(JSON.stringify({ out, seconds: Number(seconds) }));
} else if (cmd === "process") {
  const [master, trackId, version = "1"] = args;
  if (!master || !trackId) throw new Error("usage: process <master.wav> <trackId> [version]");
  const qc = await qcMaster(master);
  if (!qc.ok) {
    console.error(JSON.stringify({ state: "failed", problems: qc.problems }));
    process.exit(2);
  }
  const dDir = join(OUT, "delivery", trackId, `v${version}`);
  const pDir = join(OUT, "previews", trackId, `v${version}`);
  await mkdir(dDir, { recursive: true });
  await mkdir(pDir, { recursive: true });
  const delivery = await transcodeDelivery(master, join(dDir, "audio.m4a"));
  const previewLen = Math.min(60, Math.max(30, Math.floor(qc.probe.durationMs / 1000)));
  const preview = await makePreview(master, join(pDir, "preview.m4a"), 0, previewLen);
  console.info(JSON.stringify({ state: "ready", qc: { warnings: qc.warnings, loudness: qc.loudness }, delivery, preview }, null, 2));
} else {
  throw new Error("unknown command; use tone | process");
}
