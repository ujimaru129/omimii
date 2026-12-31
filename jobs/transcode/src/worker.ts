import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ObjectStore } from "@mimii/server";
import type pg from "pg";
import { artColorOfImage, fillArtColors } from "./art-color";
import { BonusError, processBonusAudio, processBonusVideo, processWallpaper, type BonusOutput } from "./bonus";
import { makePreview, qcMaster, sha256File, transcodeDelivery, type MasterFormat } from "./media";
import { PhotoError, processPhoto } from "./photo";
import { watermarkPhoto } from "./watermark";

/**
 * media_jobs queue worker (SPEC 6: queued → processing → ready/failed).
 *   probe              master QC (format, stereo/not mono, loudness measured only) + sha256 check
 *   transcode_delivery AAC-LC 256k faststart → private delivery/<track>/v<n>/audio.m4a
 *   make_preview       30–90 s independent file → private previews-staging/... (public only after review)
 *   photo_process      photobook photo: orientation applied, metadata (EXIF/GPS) stripped, view / sample /
 *                      thumb JPEGs → private photos/<product>/<photo>/ (samples go public only via the CMS);
 *                      an HDR master's gain map is kept in view and sample (B53, ADR-0047)
 *   photo_mark         one buyer's copies (ADR-0021): the purchase code marked into each viewing copy →
 *                      private photos/<product>/<photo>/m/<order>.jpg (an HDR view copy stays HDR), and into each wallpaper bonus
 *                      (ADR-0022) → bonuses/<product>/<bonus>/m/<order>.jpg. Only missing copies are made.
 *   photo_mark_purge   deletes those copies (refund, revocation, account deletion)
 *   bonus_process      purchase bonus (ADR-0022): wallpaper JPEG + thumb, voice AAC, or video MP4 + poster
 *                      → private bonuses/<product>/<bonus>/
 *   shop_mark          a lottery order's code marked into each wallpaper prize it won (ADR-0031)
 *                      → private bonuses/<product>/<bonus>/s/<shop order>.jpg
 *   shop_mark_purge    deletes those copies (refund, revocation, account deletion, blocked prize)
 * photo_process also reports the photo's artwork colour (ADR-0048 §2, from the thumbnail). When the queue
 * is empty the worker fills missing artwork colours (new track artwork, older photos): fillArtColors.
 * The worker reports through finish_media_job(); it never writes catalog tables itself.
 */
export interface WorkerDeps {
  db: Pick<pg.Pool, "query">;
  store: ObjectStore;
  workDir: string;
  log?: (msg: string, fields: Record<string, unknown>) => void;
}

interface ClaimedJob {
  id: string;
  kind: "probe" | "transcode_delivery" | "make_preview" | "photo_process" | "photo_mark" | "photo_mark_purge" | "bonus_process"
    | "shop_mark" | "shop_mark_purge";
  params: Record<string, unknown>;
  attempts: number;
  source_asset_id: string | null;
  photo_id: string | null;
  order_id: string | null;
  bonus_id: string | null;
  shop_order_id: string | null;
}

interface MasterRow {
  track_id: string;
  version: number;
  object_key: string;
  sha256: string | null;
  duration_ms: number | null;
}

/** Claims and processes one job. Returns false when the queue is empty. */
export async function runOnce(deps: WorkerDeps): Promise<boolean> {
  const claimed = await deps.db.query<ClaimedJob>("select id, kind, params, attempts, source_asset_id, photo_id, order_id, bonus_id, shop_order_id from public.claim_media_job()");
  const job = claimed.rows[0];
  if (!job) return false;
  const dir = join(deps.workDir, job.id);
  await mkdir(dir, { recursive: true });
  try {
    const result = await processJob(deps, job, dir);
    await finish(deps, job, true, null, result);
  } catch (err) {
    const e = err as Error & { result?: unknown };
    deps.log?.("media job failed", { jobId: job.id, kind: job.kind, error: e.message });
    await finish(deps, job, false, e.message, e.result ?? null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return true;
}

/**
 * Drains the queue, then polls. While idle it fills missing artwork colours at most every
 * `artColorEveryMs` (default 30 s), so a new track artwork has its colour shortly after the upload.
 */
export async function runWorker(deps: WorkerDeps, opts: { pollMs?: number; signal?: AbortSignal; artColorEveryMs?: number } = {}): Promise<void> {
  let lastArtColor = 0;
  while (!opts.signal?.aborted) {
    const worked = await runOnce(deps).catch((e: Error) => {
      deps.log?.("worker loop error", { error: e.message });
      return false;
    });
    if (worked) continue;
    if (Date.now() - lastArtColor >= (opts.artColorEveryMs ?? 30_000)) {
      lastArtColor = Date.now();
      await fillArtColors(deps).catch((e: Error) => deps.log?.("art colour sweep error", { error: e.message }));
    }
    await new Promise((r) => setTimeout(r, opts.pollMs ?? 5000));
  }
}

function fail(message: string, result?: unknown): never {
  throw Object.assign(new Error(message), { result });
}

async function finish(deps: WorkerDeps, job: ClaimedJob, ok: boolean, error: string | null, result: unknown) {
  await deps.db.query("select public.finish_media_job($1,$2,$3,$4,$5)", [job.id, job.attempts, ok, error, result == null ? null : JSON.stringify(result)]);
}

async function processJob(deps: WorkerDeps, job: ClaimedJob, dir: string): Promise<Record<string, unknown>> {
  if (job.kind === "photo_process") return processPhotoJob(deps, job, dir);
  if (job.kind === "photo_mark") return markJob(deps, job, dir);
  if (job.kind === "photo_mark_purge") return purgeMarkJob(deps, job);
  if (job.kind === "bonus_process") return processBonusJob(deps, job, dir);
  if (job.kind === "shop_mark") return shopMarkJob(deps, job, dir);
  if (job.kind === "shop_mark_purge") return shopPurgeJob(deps, job);
  const m = (await deps.db.query<MasterRow>(
    "select track_id, version, object_key, sha256, duration_ms from public.assets where id = $1 and kind = 'master'",
    [job.source_asset_id],
  )).rows[0];
  if (!m) fail("source master not found");
  // The extension in the key comes from the declared upload format (admin_begin_master_upload).
  const format: MasterFormat = m.object_key.endsWith(".flac") ? "flac" : "wav";
  const master = join(dir, `master.${format}`);
  await deps.store.download("private", m.object_key, master);

  if (job.kind === "probe") {
    const sha = await sha256File(master);
    if (m.sha256 && sha !== m.sha256) fail("checksum mismatch: the stored file differs from the uploaded one");
    const qc = await qcMaster(master, format);
    const measured = { loudness: qc.loudness, warnings: qc.warnings, sidePeakDb: Number.isFinite(qc.sidePeakDb) ? qc.sidePeakDb : null };
    if (!qc.ok) fail(`master QC failed: ${qc.problems.join("; ")}`, { ...measured, problems: qc.problems });
    return { ...measured, durationMs: qc.probe.durationMs, format, codec: qc.probe.codec, channels: qc.probe.channels, sampleRate: qc.probe.sampleRate };
  }

  if (job.kind === "transcode_delivery") {
    const d = await transcodeDelivery(master, join(dir, "audio.m4a"));
    const objectKey = `delivery/${m.track_id}/v${m.version}/audio.m4a`;
    await deps.store.upload("private", objectKey, d.file, "audio/mp4");
    return { objectKey, durationMs: d.probe.durationMs, bytes: d.bytes, sha256: d.sha256, codec: d.probe.codec, channels: d.probe.channels, sampleRate: d.probe.sampleRate };
  }

  if (job.kind === "make_preview") {
    const start = Number(job.params.startSec ?? 0);
    const seconds = Number(job.params.seconds ?? 60);
    if (m.duration_ms != null && (start + seconds) * 1000 > m.duration_ms) {
      fail(`preview ${start}s+${seconds}s exceeds the track length (${Math.floor(m.duration_ms / 1000)}s)`);
    }
    const p = await makePreview(master, join(dir, "preview.m4a"), start, seconds);
    const objectKey = `previews-staging/${m.track_id}/v${m.version}/preview.m4a`;
    await deps.store.upload("private", objectKey, p.file, "audio/mp4");
    return { objectKey, durationMs: p.probe.durationMs, bytes: p.bytes, sha256: p.sha256, codec: p.probe.codec, channels: p.probe.channels, sampleRate: p.probe.sampleRate, startSec: start };
  }
  fail(`unknown job kind ${String(job.kind)}`);
}

async function processPhotoJob(deps: WorkerDeps, job: ClaimedJob, dir: string): Promise<Record<string, unknown>> {
  const ph = (await deps.db.query<{ id: string; product_id: string; master_key: string; master_sha256: string }>(
    "select id, product_id, master_key, master_sha256 from public.photos where id = $1",
    [job.photo_id],
  )).rows[0];
  if (!ph) fail("photo not found (deleted)");
  const master = join(dir, `master${ph.master_key.slice(ph.master_key.lastIndexOf("."))}`);
  await deps.store.download("private", ph.master_key, master);
  if ((await sha256File(master)) !== ph.master_sha256) fail("checksum mismatch: the stored file differs from the uploaded one");
  let out;
  try {
    out = await processPhoto(master, (name) => join(dir, `${name}.jpg`));
  } catch (e) {
    if (e instanceof PhotoError) fail(e.message);
    throw e;
  }
  const prefix = `photos/${ph.product_id}/${ph.id}`;
  const keys = { view: `${prefix}/view.jpg`, sample: `${prefix}/sample.jpg`, thumb: `${prefix}/thumb.jpg` };
  // The photo as a 2:3 cover (ADR-0048 §2). Not essential: without it the backfill tries again.
  const artColor = await artColorOfImage(out.outputs.thumb.file, "cover").catch((e: Error) => {
    deps.log?.("art colour failed", { photoId: ph.id, error: e.message });
    return null;
  });
  for (const name of ["view", "sample", "thumb"] as const) {
    await deps.store.upload("private", keys[name], out.outputs[name].file, "image/jpeg");
  }
  return {
    viewKey: keys.view, sampleKey: keys.sample, thumbKey: keys.thumb,
    width: out.outputs.view.width, height: out.outputs.view.height, viewBytes: out.outputs.view.bytes,
    viewSha256: out.outputs.view.sha256,
    source: out.source, hdr: out.hdr, warnings: out.warnings, artColor,
  };
}

/** Copies needed in parallel per job: bounded so one big photobook does not hog the machine. */
const MARK_CONCURRENCY = 3;

async function markJob(deps: WorkerDeps, job: ClaimedJob, dir: string): Promise<Record<string, unknown>> {
  const m = (await deps.db.query<{ code: string; product_id: string; markable: boolean }>(
    "select code, product_id, public.photobook_order_markable(order_id) as markable from public.photobook_marks where order_id = $1",
    [job.order_id],
  )).rows[0];
  if (!m) fail("purchase code not found");
  // Refunded before the job ran: nothing to make (the result triggers the clean-up).
  if (!m.markable) return { code: m.code, copies: [] };
  // Photobook photos and wallpaper bonuses of the product that this order has no copy of yet (a
  // wallpaper added after the purchase, or a copy lost: the API removes the row and re-queues).
  const sources = (await deps.db.query<{ photo_id: string | null; bonus_id: string | null; key: string }>(
    `select ph.id as photo_id, null::uuid as bonus_id, ph.view_key as key from public.photos ph
      where ph.product_id = $1 and ph.state = 'ready' and ph.approved and ph.view_key is not null
        and not exists (select 1 from public.photobook_mark_copies c where c.order_id = $2 and c.photo_id = ph.id)
     union all
     select null, b.id, b.media_key from public.bonus_items b
      where b.product_id = $1 and b.kind = 'wallpaper' and b.state = 'ready' and b.approved and not b.blocked and not b.lottery_only
        and not exists (select 1 from public.photobook_mark_copies c where c.order_id = $2 and c.bonus_id = b.id)`,
    [m.product_id, job.order_id],
  )).rows;
  const copies: Array<{ photoId: string; viewKey: string } | { bonusId: string; viewKey: string }> = [];
  let next = 0;
  const one = async () => {
    for (let i = next++; i < sources.length; i = next++) {
      const s = sources[i];
      if (!s) break;
      const id = s.photo_id ?? s.bonus_id ?? "";
      const src = join(dir, `${id}.jpg`);
      const out = join(dir, `${id}-m.jpg`);
      await deps.store.download("private", s.key, src);
      await watermarkPhoto(src, out, m.code);
      const viewKey = s.photo_id
        ? `photos/${m.product_id}/${s.photo_id}/m/${job.order_id}.jpg`
        : `bonuses/${m.product_id}/${id}/m/${job.order_id}.jpg`;
      await deps.store.upload("private", viewKey, out, "image/jpeg");
      await rm(src, { force: true });
      await rm(out, { force: true });
      copies.push(s.photo_id ? { photoId: s.photo_id, viewKey } : { bonusId: id, viewKey });
    }
  };
  // Every runner stops before the result is decided; on a failure the copies uploaded by this run are
  // removed again (they are not recorded, so a later refund could not find them to delete).
  const runs = await Promise.allSettled(Array.from({ length: Math.min(MARK_CONCURRENCY, sources.length) }, one));
  const failed = runs.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed) {
    next = sources.length;
    await removeUploaded(deps, copies.map((c) => c.viewKey));
    throw failed.reason;
  }
  return { code: m.code, copies };
}

async function removeUploaded(deps: WorkerDeps, keys: string[]): Promise<void> {
  for (const k of keys) await deps.store.delete("private", k).catch(() => undefined);
}

async function processBonusJob(deps: WorkerDeps, job: ClaimedJob, dir: string): Promise<Record<string, unknown>> {
  const b = (await deps.db.query<{ id: string; product_id: string; kind: "wallpaper" | "audio" | "video"; master_key: string; master_sha256: string }>(
    "select id, product_id, kind, master_key, master_sha256 from public.bonus_items where id = $1",
    [job.bonus_id],
  )).rows[0];
  if (!b) fail("bonus not found (deleted)");
  const master = join(dir, `master${b.master_key.slice(b.master_key.lastIndexOf("."))}`);
  await deps.store.download("private", b.master_key, master);
  if ((await sha256File(master)) !== b.master_sha256) fail("checksum mismatch: the stored file differs from the uploaded one");
  const prefix = `bonuses/${b.product_id}/${b.id}`;
  const ext = b.kind === "wallpaper" ? "jpg" : b.kind === "audio" ? "m4a" : "mp4";
  const files = { media: join(dir, `${b.kind}.${ext}`), thumb: join(dir, "thumb.jpg") };
  let out: BonusOutput;
  try {
    out = b.kind === "wallpaper" ? await processWallpaper(master, files)
      : b.kind === "audio" ? await processBonusAudio(master, files)
      : await processBonusVideo(master, files);
  } catch (e) {
    if (e instanceof BonusError) fail(e.message);
    throw e;
  }
  const mediaKey = `${prefix}/${b.kind}.${ext}`;
  const contentType = b.kind === "wallpaper" ? "image/jpeg" : b.kind === "audio" ? "audio/mp4" : "video/mp4";
  await deps.store.upload("private", mediaKey, out.mediaFile, contentType);
  let thumbKey: string | null = null;
  if (out.thumbFile) {
    thumbKey = `${prefix}/thumb.jpg`;
    await deps.store.upload("private", thumbKey, out.thumbFile, "image/jpeg");
  }
  return {
    mediaKey, thumbKey, mediaBytes: out.mediaBytes, mediaSha256: out.mediaSha256,
    width: out.width, height: out.height, durationMs: out.durationMs, warnings: out.warnings,
  };
}

async function purgeMarkJob(deps: WorkerDeps, job: ClaimedJob): Promise<Record<string, unknown>> {
  const keys = (await deps.db.query<{ view_key: string }>(
    "select view_key from public.photobook_mark_copies where order_id = $1", [job.order_id],
  )).rows.map((r) => r.view_key);
  const deleted: string[] = [];
  for (const k of keys) {
    await deps.store.delete("private", k);
    deleted.push(k);
  }
  return { deleted };
}

/**
 * shop_mark (ADR-0031, B39): the shop order's purchase code marked into each wallpaper prize it won →
 * bonuses/<product>/<bonus>/s/<shop order>.jpg. Only missing copies are made.
 */
async function shopMarkJob(deps: WorkerDeps, job: ClaimedJob, dir: string): Promise<Record<string, unknown>> {
  const m = (await deps.db.query<{ code: string; markable: boolean }>(
    "select code, public.shop_order_markable(order_id) as markable from public.shop_marks where order_id = $1",
    [job.shop_order_id],
  )).rows[0];
  if (!m) fail("purchase code not found");
  if (!m.markable) return { code: m.code, copies: [] };
  const sources = (await deps.db.query<{ bonus_id: string; product_id: string; media_key: string }>(
    `select w.bonus_id, w.product_id, w.media_key from public.shop_order_wallpapers($1) w
      where not exists (select 1 from public.shop_mark_copies c where c.order_id = $1 and c.bonus_id = w.bonus_id)`,
    [job.shop_order_id],
  )).rows;
  const copies: Array<{ bonusId: string; viewKey: string }> = [];
  try {
    for (const s of sources) {
      const src = join(dir, `${s.bonus_id}.jpg`);
      const out = join(dir, `${s.bonus_id}-m.jpg`);
      await deps.store.download("private", s.media_key, src);
      await watermarkPhoto(src, out, m.code);
      const viewKey = `bonuses/${s.product_id}/${s.bonus_id}/s/${job.shop_order_id}.jpg`;
      await deps.store.upload("private", viewKey, out, "image/jpeg");
      await rm(src, { force: true });
      await rm(out, { force: true });
      copies.push({ bonusId: s.bonus_id, viewKey });
    }
  } catch (e) {
    await removeUploaded(deps, copies.map((c) => c.viewKey));
    throw e;
  }
  return { code: m.code, copies };
}

/** shop_mark_purge: deletes the copies the order no longer holds (all of them after a refund). */
async function shopPurgeJob(deps: WorkerDeps, job: ClaimedJob): Promise<Record<string, unknown>> {
  const keys = (await deps.db.query<{ view_key: string }>(
    `select c.view_key from public.shop_mark_copies c
      where c.order_id = $1
        and (not public.shop_order_markable($1)
             or c.bonus_id not in (select w.bonus_id from public.shop_order_wallpapers($1) w))`,
    [job.shop_order_id],
  )).rows.map((r) => r.view_key);
  const deleted: string[] = [];
  for (const k of keys) {
    await deps.store.delete("private", k);
    deleted.push(k);
  }
  return { deleted };
}
