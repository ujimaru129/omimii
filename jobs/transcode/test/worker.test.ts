import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDb, createFileStore } from "@mimii/server";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { generateTestTone, probe, sha256File, sideChannelPeakDb } from "../src/media";
import { runOnce } from "../src/worker";

const ADMIN_URL = process.env.TEST_DATABASE_ADMIN_URL ?? "postgresql://postgres@127.0.0.1:54322/postgres";
const db = createDb(`${ADMIN_URL.slice(0, ADMIN_URL.lastIndexOf("/"))}/mimii_it_media`, 4);
afterAll(() => db.end());

const dir = mkdtempSync(join(tmpdir(), "worker-"));
const root = join(dir, "storage");
const store = createFileStore({ root, baseUrl: "https://storage.test", secret: "s" });
const deps = { db, store, workDir: join(dir, "work") };

async function editorAndTrack() {
  const editor = randomUUID();
  await db.query("insert into auth.users(id, email) values ($1, $2)", [editor, `${editor}@test.invalid`]);
  await db.query("insert into staff_roles(user_id, role) values ($1, 'editor')", [editor]);
  const cast = (await db.query("select id from casts limit 1")).rows[0].id;
  const track = (await db.query("insert into tracks(cast_id, title) values ($1, 'worker e2e') returning id", [cast])).rows[0].id as string;
  return { editor, track };
}

/** What the CMS does: begin (signed PUT) → object stored → complete (server checks size). */
async function uploadMaster(
  editor: string, track: string, file: string,
  opts: { sha?: string; previewStartSec?: number; previewSeconds?: number; format?: "wav" | "flac" } = {},
) {
  const { size } = await stat(file);
  const sha = opts.sha ?? (await sha256File(file));
  const format = opts.format ?? "wav";
  const a = (await db.query("select * from admin_begin_master_upload($1,$2,$3,$4,$5)", [editor, track, size, sha, format])).rows[0];
  expect(a.asset_key).toMatch(new RegExp(`\\.${format}$`));
  await store.upload("private", a.asset_key, file, format === "flac" ? "audio/flac" : "audio/wav");
  const head = await store.head("private", a.asset_key);
  await db.query("select admin_complete_master_upload($1,$2,$3,$4,$5)", [editor, a.asset_id, head!.bytes, opts.previewStartSec ?? 0, opts.previewSeconds ?? 60]);
  return a.asset_id as string;
}

async function drain() {
  let n = 0;
  while (await runOnce(deps)) n++;
  return n;
}

const jobsOf = async (master: string) =>
  (await db.query("select kind, state, last_error, result from media_jobs where source_asset_id = $1 order by kind", [master])).rows;

describe("media worker against the queue (ffmpeg + DB + storage)", () => {
  it("probe → delivery + preview; outputs stay private until review", async () => {
    const { editor, track } = await editorAndTrack();
    const wav = join(dir, "ok.wav");
    await generateTestTone(wav, 100);
    const master = await uploadMaster(editor, track, wav, { previewStartSec: 20, previewSeconds: 45 });
    expect(await drain()).toBe(3);

    const jobs = await jobsOf(master);
    expect(jobs.map((j) => `${j.kind}:${j.state}`)).toEqual(["make_preview:ready", "probe:ready", "transcode_delivery:ready"]);
    expect(jobs.find((j) => j.kind === "probe").result.loudness.integratedLufs).toBeLessThan(-15); // measured only
    expect((await db.query("select duration_ms from tracks where id = $1", [track])).rows[0].duration_ms).toBeGreaterThan(99_000);

    const assets = (await db.query("select kind, bucket, object_key, state, qc_passed, duration_ms, codec, channels, sha256 from assets where track_id = $1 order by kind", [track])).rows;
    expect(assets.map((a) => `${a.kind}:${a.bucket}:${a.state}:${a.qc_passed}`)).toEqual([
      "delivery:private:ready:false", "master:private:ready:false", "preview:private:ready:false",
    ]);
    const delivery = assets.find((a) => a.kind === "delivery");
    const preview = assets.find((a) => a.kind === "preview");
    expect(delivery.object_key).toBe(`delivery/${track}/v1/audio.m4a`);
    expect(preview.object_key).toBe(`previews-staging/${track}/v1/preview.m4a`);
    expect(await store.head("public", preview.object_key)).toBeNull();

    // what is stored is what the DB says, and it is a stereo AAC
    const local = join(dir, "d.m4a");
    await store.download("private", delivery.object_key, local);
    expect(await sha256File(local)).toBe(delivery.sha256);
    expect(await probe(local)).toMatchObject({ codec: "aac", channels: 2, sampleRate: 48000 });
    expect(await sideChannelPeakDb(local)).toBeGreaterThan(-40);
    const p = join(dir, "p.m4a");
    await store.download("private", preview.object_key, p);
    expect(Math.abs((await probe(p)).durationMs - 45_000)).toBeLessThan(200);
  });

  it("a 24-bit FLAC master goes through the same pipeline; a WAV declared as FLAC fails", async () => {
    const { editor, track } = await editorAndTrack();
    const wav = join(dir, "fl.wav");
    await generateTestTone(wav, 40);
    const flac = join(dir, "fl.flac");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", wav, "-c:a", "flac", flac]);
    expect((await stat(flac)).size).toBeLessThan((await stat(wav)).size);
    const master = await uploadMaster(editor, track, flac, { format: "flac", previewStartSec: 0, previewSeconds: 30 });
    expect(await drain()).toBe(3);
    const jobs = await jobsOf(master);
    expect(jobs.map((j) => `${j.kind}:${j.state}`)).toEqual(["make_preview:ready", "probe:ready", "transcode_delivery:ready"]);
    expect(jobs.find((j) => j.kind === "probe").result).toMatchObject({ format: "flac", codec: "flac", channels: 2, sampleRate: 48000 });
    const delivery = (await db.query("select object_key from assets where track_id = $1 and kind = 'delivery'", [track])).rows[0];
    const local = join(dir, "fl.m4a");
    await store.download("private", delivery.object_key, local);
    expect(Math.abs((await probe(local)).durationMs - 40_000)).toBeLessThan(200);

    const t2 = (await editorAndTrack()).track;
    const mislabeled = await uploadMaster(editor, t2, wav, { format: "flac" });
    await drain();
    const [probeJob] = await jobsOf(mislabeled);
    expect(probeJob.state).toBe("failed");
    expect(probeJob.last_error).toMatch(/file is wav, but was uploaded as flac/);
  }, 60_000);

  it("a mono (fold-down) master fails QC and nothing is produced", async () => {
    const { editor, track } = await editorAndTrack();
    const stereo = join(dir, "s.wav");
    const mono = join(dir, "mono.wav");
    await generateTestTone(stereo, 40);
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", stereo, "-af", "pan=stereo|c0=c0|c1=c0", "-c:a", "pcm_s24le", mono]);
    const master = await uploadMaster(editor, track, mono);
    expect(await drain()).toBe(1);
    const [job] = await jobsOf(master);
    expect(job).toMatchObject({ kind: "probe", state: "failed" });
    expect(job.last_error).toMatch(/identical/);
    expect((await db.query("select state from assets where id = $1", [master])).rows[0].state).toBe("failed");
    expect((await db.query("select count(*)::int n from assets where track_id = $1 and kind <> 'master'", [track])).rows[0].n).toBe(0);
  });

  it("a stored file that differs from the declared checksum is rejected", async () => {
    const { editor, track } = await editorAndTrack();
    const wav = join(dir, "c.wav");
    await generateTestTone(wav, 35);
    const master = await uploadMaster(editor, track, wav, { sha: "0".repeat(64) });
    await drain();
    expect((await jobsOf(master))[0].last_error).toMatch(/checksum mismatch/);
  });

  it("a preview window beyond the end of the track fails with a clear reason and can be re-cut", async () => {
    const { editor, track } = await editorAndTrack();
    const wav = join(dir, "short.wav");
    await generateTestTone(wav, 50);
    const master = await uploadMaster(editor, track, wav, { previewStartSec: 30, previewSeconds: 40 });
    await drain();
    const failed = (await db.query("select id, state, last_error from media_jobs where source_asset_id = $1 and kind = 'make_preview'", [master])).rows[0];
    expect(failed.state).toBe("failed");
    expect(failed.last_error).toMatch(/exceeds the track length/);
    await db.query("select admin_retry_media_job($1,$2,$3)", [editor, failed.id, JSON.stringify({ startSec: 5, seconds: 40 })]);
    expect(await drain()).toBe(1);
    expect((await db.query("select state from media_jobs where id = $1", [failed.id])).rows[0].state).toBe("ready");
  });

  it("photobook photos: processed into private sizes without metadata; failures are reported and retried", async () => {
    const { editor } = await editorAndTrack();
    const cast = (await db.query("select id from casts limit 1")).rows[0].id;
    const product = (await db.query(
      "insert into products(slug, title, cast_id, kind, price_jpy) values ($1, 'worker photobook', $2, 'premium', 3300) returning id",
      [`wp-${randomUUID().slice(0, 8)}`, cast],
    )).rows[0].id as string;
    const upload = async (file: string, sha?: string) => {
      const { size } = await stat(file);
      const ph = (await db.query("select * from admin_begin_photo_upload($1,$2,$3,$4,'jpg')", [editor, product, size, sha ?? (await sha256File(file))])).rows[0];
      await store.upload("private", ph.photo_key, file, "image/jpeg");
      await db.query("select admin_complete_photo_upload($1,$2,$3)", [editor, ph.photo_id, size]);
      return ph.photo_id as string;
    };
    const jpg = join(dir, "p.jpg");
    await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#468" } })
      .withExif({ IFD0: { Make: "TestCam" }, IFD3: { GPSLatitudeRef: "N" } }).jpeg().toFile(jpg);
    const ok = await upload(jpg);
    const bad = await upload(jpg, "0".repeat(64));
    expect(await drain()).toBe(2);

    const rows = (await db.query("select id, state, width, height, view_key, thumb_key, sample_staging_key, approved from photos where product_id = $1 order by position", [product])).rows;
    expect(rows[0]).toMatchObject({ id: ok, state: "ready", width: 2400, height: 1600, approved: false });
    expect(rows[0].view_key).toBe(`photos/${product}/${ok}/view.jpg`);
    for (const k of [rows[0].view_key, rows[0].thumb_key, rows[0].sample_staging_key]) {
      expect(await store.head("private", k)).not.toBeNull();
      expect(await store.head("public", k)).toBeNull(); // nothing is public before an editor picks a sample
      const local = join(dir, "check.jpg");
      await store.download("private", k, local);
      expect((await sharp(local).metadata()).exif).toBeUndefined();
    }
    expect(rows[1]).toMatchObject({ id: bad, state: "failed", view_key: null });
    const job = (await db.query("select state, last_error from media_jobs where photo_id = $1", [bad])).rows[0];
    expect(job).toMatchObject({ state: "failed" });
    expect(job.last_error).toMatch(/checksum mismatch/);

    // Retry re-queues (the stored file is still wrong, so it fails again with the same reason).
    await db.query("select admin_retry_photo($1,$2)", [editor, bad]);
    expect((await db.query("select state from photos where id = $1", [bad])).rows[0].state).toBe("queued");
    expect(await drain()).toBe(1);
    expect((await db.query("select state from photos where id = $1", [bad])).rows[0].state).toBe("failed");

    // A photo deleted while queued: the job goes with it and the queue stays clean.
    const gone = await upload(jpg);
    await db.query("select * from admin_delete_photo($1,$2)", [editor, gone]);
    expect(await drain()).toBe(0);
  });
});
