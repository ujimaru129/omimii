/**
 * Usage:
 *   pnpm tone <seconds> <out.wav>                 synthetic stereo test master
 *   pnpm process <master.wav|.flac> <trackId> [version] QC → delivery m4a → preview → JSON metadata
 *   pnpm worker                                    media_jobs queue worker (DATABASE_URL + STORAGE_* env)
 *   pnpm mark-read <photo.jpg> [reveal.png]        purchase code in a (leaked) photobook photo (ADR-0021);
 *                                                  look the code up in the CMS order search (XXXX-XXXX)
 *   pnpm art-colors                                fills missing artwork colours (ADR-0048 §2) of track artwork and
 *                                                  photobook photos (DATABASE_URL + STORAGE_* env); idempotent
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
} else if (cmd === "worker") {
  const { createDb, objectStoreFromEnv } = await import("@mimii/server");
  const { runWorker } = await import("./worker");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("missing env DATABASE_URL");
  const ac = new AbortController();
  process.once("SIGTERM", () => ac.abort());
  process.once("SIGINT", () => ac.abort());
  const db = createDb(url, 2);
  const log = (msg: string, fields: Record<string, unknown>) => console.error(JSON.stringify({ msg, ...fields }));
  // An idle connection dropped by the server (restart, failover) must not crash the worker.
  db.on("error", (e) => log("db pool error", { error: e.message }));
  log("media worker started", { storage: process.env.STORAGE_DRIVER ?? "local" });
  await runWorker({ db, store: objectStoreFromEnv(process.env), workDir: join(OUT, "work"), log }, { signal: ac.signal, pollMs: 3000 });
  await db.end();
} else if (cmd === "mark-read") {
  // mark-read <photo.jpg> [--original <view.jpg or wallpaper.jpg>] [reveal.png]
  const o = args.indexOf("--original");
  const reference = o >= 0 ? args[o + 1] : undefined;
  const [photo, reveal] = o >= 0 ? args.filter((_, i) => i !== o && i !== o + 1) : args;
  if (!photo || (o >= 0 && !reference)) throw new Error("usage: mark-read <photo.jpg> [--original <view.jpg or wallpaper.jpg>] [reveal.png]");
  const { readMark, revealMark } = await import("./watermark");
  const r = await readMark(photo, { reference });
  if (reveal) await revealMark(photo, reveal, { reference });
  console.info(JSON.stringify(r
    ? { found: true, code: `${r.code.slice(0, 4)}-${r.code.slice(4)}`, confidence: r.confidence, levels: r.levels, corner: r.corner, withOriginal: Boolean(reference), reveal: reveal ?? null }
    : { found: false, note: reference ? "no readable purchase code (cropped, heavily resized, or not this photo)" : "no readable purchase code; try again with --original <view.jpg> (the unmarked viewing copy of the same photo, or the bonus wallpaper.jpg)", reveal: reveal ?? null }));
} else if (cmd === "art-colors") {
  const { createDb, objectStoreFromEnv } = await import("@mimii/server");
  const { backfillArtColors } = await import("./art-color");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("missing env DATABASE_URL");
  const db = createDb(url, 2);
  const log = (msg: string, fields: Record<string, unknown>) => console.error(JSON.stringify({ msg, ...fields }));
  try {
    const r = await backfillArtColors({ db, store: objectStoreFromEnv(process.env), workDir: join(OUT, "work"), log });
    console.info(JSON.stringify(r));
    if (r.failed.length > 0) process.exitCode = 1;
  } finally {
    await db.end();
  }
} else {
  throw new Error("unknown command; use tone | process | worker | mark-read | art-colors");
}
