import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contrastRatio, darkenForWhiteText } from "@mimii/domain";
import { createDb, createFileStore } from "@mimii/server";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { backfillArtColors, fillArtColors } from "../src/art-color";
import { generateTestVideo } from "../src/bonus";
import { generateTestTone, probe, sha256File, sideChannelPeakDb, topLevelBoxes } from "../src/media";
import { runOnce } from "../src/worker";
import { readMark } from "../src/watermark";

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
    expect(rows[0]).toMatchObject({ id: ok, state: "ready", width: 3000, height: 2000, approved: false }); // landscape: fits 4500 × 3000, never enlarged
    expect(rows[0].view_key).toBe(`photos/${product}/${ok}/view.jpg`);
    for (const k of [rows[0].view_key, rows[0].thumb_key, rows[0].sample_staging_key]) {
      expect(await store.head("private", k)).not.toBeNull();
      expect(await store.head("public", k)).toBeNull(); // nothing is public before an editor picks a sample
      const local = join(dir, "check.jpg");
      await store.download("private", k, local);
      expect((await sharp(local).metadata()).exif).toBeUndefined();
    }
    // The artwork colour (ADR-0048 §2) comes with the processed photo: #446688 already passes for white text.
    const color = (await db.query("select art_color, art_color_source from photos where id = $1", [ok])).rows[0];
    expect(color.art_color_source).toBe(rows[0].thumb_key);
    expect(contrastRatio(color.art_color, "#446688")).toBeLessThan(1.05);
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

  it("artwork colours (ADR-0048 §2): track artwork from our storage, older photos; idempotent; never a foreign URL", async () => {
    const { editor } = await editorAndTrack();
    const cast = (await db.query("select id from casts limit 1")).rows[0].id;
    const newTrack = async () => (await db.query("insert into tracks(cast_id, title) values ($1, 'art colour') returning id", [cast])).rows[0].id as string;
    const art = join(dir, "art.png");
    await sharp({ create: { width: 600, height: 600, channels: 3, background: "#FFD400" } }).png().toFile(art);
    const upload = async (track: string, file: string) => {
      const key = `artwork/tracks/${track}/${randomUUID()}.png`;
      await store.upload("public", key, file, "image/png");
      const url = `https://storage.test/public/${key}`;
      await db.query("update tracks set artwork_url = $2 where id = $1", [track, url]);
      return url;
    };
    const good = await newTrack();
    const goodUrl = await upload(good, art);
    const broken = await newTrack();
    const notImage = join(dir, "not-an-image.png");
    writeFileSync(notImage, "<html></html>");
    const brokenUrl = await upload(broken, notImage);
    const missing = await newTrack();
    await db.query("update tracks set artwork_url = $2 where id = $1", [missing, `https://storage.test/public/artwork/tracks/${missing}/${randomUUID()}.png`]);
    const foreign = await newTrack();
    await db.query("update tracks set artwork_url = 'https://images.example.com/cover.png' where id = $1", [foreign]);
    // A photo processed before colours existed.
    const product = (await db.query(
      "insert into products(slug, title, cast_id, kind, price_jpy) values ($1, 'art photobook', $2, 'photobook', 1980) returning id",
      [`ap-${randomUUID().slice(0, 8)}`, cast],
    )).rows[0].id as string;
    const jpg = join(dir, "cover.jpg");
    await sharp({ create: { width: 1600, height: 2400, channels: 3, background: "#8FD3FF" } }).jpeg().toFile(jpg);
    const { size } = await stat(jpg);
    const ph = (await db.query("select * from admin_begin_photo_upload($1,$2,$3,$4,'jpg')", [editor, product, size, await sha256File(jpg)])).rows[0];
    await store.upload("private", ph.photo_key, jpg, "image/jpeg");
    await db.query("select admin_complete_photo_upload($1,$2,$3)", [editor, ph.photo_id, size]);
    await drain();
    await db.query("update photos set art_color = null, art_color_source = null where id = $1", [ph.photo_id]);

    const logs: string[] = [];
    const r = await backfillArtColors({ ...deps, log: (msg) => logs.push(msg) }, 2);
    expect(r.failed).toEqual([]);
    const tracks = async () => Object.fromEntries((await db.query(
      "select id, art_color, art_color_source from tracks where id = any($1)", [[good, broken, missing, foreign]],
    )).rows.map((t) => [t.id, { color: t.art_color, source: t.art_color_source }]));
    const t1 = await tracks();
    expect(t1[good]).toEqual({ color: darkenForWhiteText("#FFD400"), source: goodUrl });
    expect(contrastRatio(t1[good]!.color, "#FFFFFF")).toBeGreaterThanOrEqual(4.5);
    expect(t1[broken]).toEqual({ color: null, source: brokenUrl }); // unreadable: recorded, not retried
    expect(t1[missing]!.color).toBeNull();
    expect(t1[foreign]).toEqual({ color: null, source: null }); // never fetched
    const photo = (await db.query("select art_color from photos where id = $1", [ph.photo_id])).rows[0].art_color as string;
    expect(contrastRatio(photo, darkenForWhiteText("#8FD3FF"))).toBeLessThan(1.05);
    expect(logs.filter((m) => m === "art colour: unreadable image")).toHaveLength(2);

    // Idempotent: nothing left to do; a new artwork clears the colour and the sweep fills it again.
    expect(await backfillArtColors(deps)).toMatchObject({ filled: 0, unreadable: 0, failed: [] });
    await sharp({ create: { width: 300, height: 300, channels: 3, background: "#1A1A1A" } }).png().toFile(art);
    const nextUrl = await upload(good, art);
    expect((await tracks())[good]).toEqual({ color: null, source: null });
    expect(await fillArtColors(deps)).toMatchObject({ filled: 1, unreadable: 0 });
    expect((await tracks())[good]).toEqual({ color: "#1A1A1A", source: nextUrl });
  });

  it("buyer copies (ADR-0021): a paid order gets its own marked copies; refund and account deletion remove them", async () => {
    const { editor } = await editorAndTrack();
    const cast = (await db.query("select id from casts limit 1")).rows[0].id;
    const product = (await db.query(
      "insert into products(slug, title, cast_id, kind, price_jpy) values ($1, 'worker marks', $2, 'photobook', 1980) returning id",
      [`wm-${randomUUID().slice(0, 8)}`, cast],
    )).rows[0].id as string;
    // A synthetic photo with texture (gradient + noise), processed by the worker like the CMS does.
    const w = 3000;
    const h = 2000;
    const raw = Buffer.alloc(w * h * 3);
    let seed = 7;
    for (let i = 0; i < raw.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      raw[i] = Math.min(255, Math.max(0, 60 + Math.floor((i / 3 / w) / h * 150) + (seed % 9) - 4));
    }
    const jpg = join(dir, "m.jpg");
    await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 90 }).toFile(jpg);
    const photos: string[] = [];
    for (let i = 0; i < 2; i++) {
      const { size } = await stat(jpg);
      const ph = (await db.query("select * from admin_begin_photo_upload($1,$2,$3,$4,'jpg')", [editor, product, size, await sha256File(jpg)])).rows[0];
      await store.upload("private", ph.photo_key, jpg, "image/jpeg");
      await db.query("select admin_complete_photo_upload($1,$2,$3)", [editor, ph.photo_id, size]);
      photos.push(ph.photo_id);
    }
    expect(await drain()).toBe(2);
    await db.query("update photos set approved = true where product_id = $1", [product]);

    const buyer = randomUUID();
    await db.query("insert into auth.users(id, email) values ($1, $2)", [buyer, `${buyer}@test.invalid`]);
    const order = (await db.query(
      `insert into orders(user_id, product_id, provider, external_tx_id, state, amount_minor, environment, paid_at)
       values ($1,$2,'stripe',$3,'paid',1980,'sandbox',now()) returning id`,
      [buyer, product, `tx-${randomUUID()}`],
    )).rows[0].id as string;
    const mark = (await db.query("select code, state from photobook_marks where order_id = $1", [order])).rows[0];
    expect(mark.state).toBe("queued");
    expect(mark.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(await drain()).toBe(1);
    expect((await db.query("select state from photobook_marks where order_id = $1", [order])).rows[0].state).toBe("ready");
    const copies = (await db.query("select photo_id, view_key from photobook_mark_copies where order_id = $1 order by view_key", [order])).rows;
    expect(copies.map((c) => c.view_key).sort()).toEqual(photos.map((p) => `photos/${product}/${p}/m/${order}.jpg`).sort());
    const local = join(dir, "copy.jpg");
    await store.download("private", copies[0].view_key, local);
    const meta = await sharp(local).metadata();
    expect([meta.width, meta.height]).toEqual([3000, 2000]); // the viewing copy (landscape: fits 4500 × 3000)
    expect(meta.exif).toBeUndefined();
    expect((await readMark(local))?.code).toBe(mark.code);
    // The unmarked viewing copy carries no code.
    const plain = join(dir, "plain.jpg");
    await store.download("private", (await db.query("select view_key from photos where id = $1", [photos[0]])).rows[0].view_key, plain);
    expect(await readMark(plain)).toBeNull();

    // A second buyer gets a different code and different files.
    const buyer2 = randomUUID();
    await db.query("insert into auth.users(id, email) values ($1, $2)", [buyer2, `${buyer2}@test.invalid`]);
    const order2 = (await db.query(
      `insert into orders(user_id, product_id, provider, external_tx_id, state, amount_minor, environment, paid_at)
       values ($1,$2,'stripe',$3,'paid',1980,'sandbox',now()) returning id`,
      [buyer2, product, `tx-${randomUUID()}`],
    )).rows[0].id as string;
    expect(await drain()).toBe(1);
    const code2 = (await db.query("select code from photobook_marks where order_id = $1", [order2])).rows[0].code;
    expect(code2).not.toBe(mark.code);

    // Full refund → the copies are deleted; nothing brings them back.
    await db.query("update orders set state = 'refunded', refunded_at = now() where id = $1", [order]);
    expect(await drain()).toBe(1);
    expect((await db.query("select state from photobook_marks where order_id = $1", [order])).rows[0].state).toBe("purged");
    expect(await db.query("select count(*)::int as n from photobook_mark_copies where order_id = $1", [order]).then((r) => r.rows[0].n)).toBe(0);
    for (const c of copies) expect(await store.head("private", c.view_key)).toBeNull();
    expect((await db.query("select public.queue_photobook_mark($1) as s", [order])).rows[0].s).toBeNull();

    // Account deletion (orders.user_id set to null by the FK) → the copies go too.
    await db.query("delete from auth.users where id = $1", [buyer2]);
    expect(await drain()).toBe(1);
    expect((await db.query("select state from photobook_marks where order_id = $1", [order2])).rows[0].state).toBe("purged");

    // Refunded while queued: the job makes nothing, and the mark ends purged.
    const buyer3 = randomUUID();
    await db.query("insert into auth.users(id, email) values ($1, $2)", [buyer3, `${buyer3}@test.invalid`]);
    const order3 = (await db.query(
      `insert into orders(user_id, product_id, provider, external_tx_id, state, amount_minor, environment, paid_at)
       values ($1,$2,'stripe',$3,'paid',1980,'sandbox',now()) returning id`,
      [buyer3, product, `tx-${randomUUID()}`],
    )).rows[0].id as string;
    await db.query("update orders set state = 'revoked' where id = $1", [order3]);
    await drain();
    expect((await db.query("select state from photobook_marks where order_id = $1", [order3])).rows[0].state).toBe("purged");
    expect(await db.query("select count(*)::int as n from photobook_mark_copies where order_id = $1", [order3]).then((r) => r.rows[0].n)).toBe(0);

    // The worker cannot report a copy outside the order's own key.
    const job = (await db.query("select id from media_jobs where order_id = $1 and kind = 'photo_mark'", [order3])).rows[0].id;
    await db.query("update media_jobs set state = 'processing', attempts = 9 where id = $1", [job]);
    await expect(db.query("select finish_media_job($1, 9, true, null, $2)", [job, JSON.stringify({ code: "x", copies: [] })])).rejects.toThrow(/purchase code mismatch/);
    const code3 = (await db.query("select code from photobook_marks where order_id = $1", [order3])).rows[0].code;
    await expect(db.query("select finish_media_job($1, 9, true, null, $2)", [job, JSON.stringify({ code: code3, copies: [{ photoId: photos[0], viewKey: `photos/${product}/${photos[0]}/view.jpg` }] })])).rejects.toThrow(/unexpected copy/);
  });

  it("purchase bonuses (ADR-0022): wallpaper, voice and video processed privately; buyers get marked wallpaper copies", async () => {
    const { editor } = await editorAndTrack();
    const reviewer = randomUUID();
    await db.query("insert into auth.users(id, email) values ($1, $2)", [reviewer, `${reviewer}@test.invalid`]);
    await db.query("insert into staff_roles(user_id, role) values ($1, 'editor')", [reviewer]);
    const cast = (await db.query("select id from casts limit 1")).rows[0].id;
    // A voice product (not a photobook): only a visible wallpaper makes its orders markable.
    const product = (await db.query(
      "insert into products(slug, title, cast_id, kind, price_jpy) values ($1, 'worker bonuses', $2, 'story', 1200) returning id",
      [`wb-${randomUUID().slice(0, 8)}`, cast],
    )).rows[0].id as string;
    const upload = async (kind: string, file: string, ext: string, type: string, sha?: string) => {
      const { size } = await stat(file);
      const b = (await db.query("select * from admin_begin_bonus_upload($1,$2,$3,$4,$5,$6)", [editor, product, kind, size, sha ?? (await sha256File(file)), ext])).rows[0];
      expect(b.bonus_key).toBe(`bonus-masters/${product}/${b.bonus_id}.${ext}`);
      await store.upload("private", b.bonus_key, file, type);
      await db.query("select admin_complete_bonus_upload($1,$2,$3)", [editor, b.bonus_id, size]);
      return b.bonus_id as string;
    };
    // Synthetic media only: a textured wallpaper, a tone, colour bars.
    const w = 1800;
    const h = 3200;
    const raw = Buffer.alloc(w * h * 3);
    let seed = 11;
    for (let i = 0; i < raw.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      raw[i] = Math.min(255, Math.max(0, 70 + Math.floor((i / 3 / w) / h * 120) + (seed % 9) - 4));
    }
    const wallSrc = join(dir, "wall.png");
    await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).withExif({ IFD0: { Make: "TestCam" } }).png().toFile(wallSrc);
    const voiceSrc = join(dir, "bonus-voice.wav");
    await generateTestTone(voiceSrc, 6);
    const videoSrc = join(dir, "bonus-video.mov");
    await generateTestVideo(videoSrc, 2, "1280x720");

    const wall = await upload("wallpaper", wallSrc, "png", "image/png");
    const voice = await upload("audio", voiceSrc, "wav", "audio/wav");
    const video = await upload("video", videoSrc, "mov", "video/quicktime");
    const broken = await upload("wallpaper", wallSrc, "png", "image/png", "0".repeat(64));
    expect(await drain()).toBe(4);

    const rows = Object.fromEntries((await db.query(
      "select id, state, media_key, thumb_key, width, height, duration_ms, approved from bonus_items where product_id = $1", [product],
    )).rows.map((r) => [r.id, r]));
    expect(rows[wall]).toMatchObject({ state: "ready", media_key: `bonuses/${product}/${wall}/wallpaper.jpg`, thumb_key: `bonuses/${product}/${wall}/thumb.jpg`, width: 1688, height: 3000, approved: false });
    expect(rows[voice]).toMatchObject({ state: "ready", media_key: `bonuses/${product}/${voice}/audio.m4a`, thumb_key: null });
    expect(Math.abs(rows[voice].duration_ms - 6000)).toBeLessThan(150);
    expect(rows[video]).toMatchObject({ state: "ready", media_key: `bonuses/${product}/${video}/video.mp4`, width: 1280, height: 720 });
    expect(rows[broken].state).toBe("failed");
    expect((await db.query("select last_error from media_jobs where bonus_id = $1", [broken])).rows[0].last_error).toMatch(/checksum mismatch/);
    for (const id of [wall, voice, video]) {
      for (const k of [rows[id].media_key, rows[id].thumb_key].filter(Boolean)) {
        expect(await store.head("private", k)).not.toBeNull();
        expect(await store.head("public", k)).toBeNull(); // bonuses never reach the public bucket
      }
    }
    const localVideo = join(dir, "bonus-check.mp4");
    await store.download("private", rows[video].media_key, localVideo);
    const boxes = await topLevelBoxes(localVideo);
    expect(boxes.indexOf("moov")).toBeLessThan(boxes.indexOf("mdat"));
    const localWall = join(dir, "bonus-wall.jpg");
    await store.download("private", rows[wall].media_key, localWall);
    expect((await sharp(localWall).metadata()).exif).toBeUndefined();

    // A buyer who paid before any wallpaper was visible: not markable yet, no copies.
    const buyer = randomUUID();
    await db.query("insert into auth.users(id, email) values ($1, $2)", [buyer, `${buyer}@test.invalid`]);
    const order = (await db.query(
      `insert into orders(user_id, product_id, provider, external_tx_id, state, amount_minor, environment, paid_at)
       values ($1,$2,'stripe',$3,'paid',1200,'sandbox',now()) returning id`,
      [buyer, product, `tx-${randomUUID()}`],
    )).rows[0].id as string;
    expect(await db.query("select count(*)::int as n from photobook_marks where order_id = $1", [order]).then((r) => r.rows[0].n)).toBe(0);

    // Reviewed by a second editor → visible; the order is now markable and the API queues the copies.
    await db.query("select admin_set_bonus_text($1,$2,'壁紙 A','青いグラデーションの壁紙','CONTRACT-TEST-1')", [editor, wall]);
    await db.query("select admin_review_bonus($1,$2,true,null)", [reviewer, wall]);
    expect((await db.query("select public.queue_photobook_mark($1) as s", [order])).rows[0].s).toBe("queued");
    expect(await drain()).toBe(1);
    const mark = (await db.query("select code, state from photobook_marks where order_id = $1", [order])).rows[0];
    expect(mark.state).toBe("ready");
    const copies = (await db.query("select photo_id, bonus_id, view_key from photobook_mark_copies where order_id = $1", [order])).rows;
    expect(copies).toEqual([{ photo_id: null, bonus_id: wall, view_key: `bonuses/${product}/${wall}/m/${order}.jpg` }]);
    const copy = join(dir, "bonus-copy.jpg");
    await store.download("private", copies[0].view_key, copy);
    const cm = await sharp(copy).metadata();
    expect([cm.width, cm.height]).toEqual([1688, 3000]);
    expect((await readMark(copy))?.code).toBe(mark.code);
    expect(await readMark(localWall)).toBeNull();
    // A resized repost still reads, given the unmarked wallpaper as the reference (its size is not 2000 px).
    const small = join(dir, "bonus-copy-small.jpg");
    await sharp(copy).resize({ height: 2000 }).jpeg({ quality: 85 }).toFile(small);
    expect((await readMark(small, { reference: localWall }))?.code).toBe(mark.code);

    // A second wallpaper added after the sale: a forced re-queue makes only the missing copy.
    const wall2 = await upload("wallpaper", wallSrc, "png", "image/png");
    expect(await drain()).toBe(1);
    await db.query("select admin_set_bonus_text($1,$2,'壁紙 B','同じ柄のもう一枚','CONTRACT-TEST-1')", [editor, wall2]);
    await db.query("select admin_review_bonus($1,$2,true,null)", [reviewer, wall2]);
    const firstCopyAt = (await stat(join(root, "private", copies[0].view_key)).catch(() => null))?.mtimeMs;
    expect((await db.query("select public.queue_photobook_mark($1, true) as s", [order])).rows[0].s).toBe("queued");
    expect(await drain()).toBe(1);
    const after = (await db.query("select bonus_id from photobook_mark_copies where order_id = $1 order by bonus_id", [order])).rows.map((r) => r.bonus_id);
    expect(after.sort()).toEqual([wall, wall2].sort());
    if (firstCopyAt !== undefined) expect((await stat(join(root, "private", copies[0].view_key))).mtimeMs).toBe(firstCopyAt);

    // Full refund → every wallpaper copy of the order is removed.
    const allKeys = (await db.query("select view_key from photobook_mark_copies where order_id = $1", [order])).rows.map((r) => r.view_key);
    await db.query("update orders set state = 'refunded', refunded_at = now() where id = $1", [order]);
    expect(await drain()).toBe(1);
    expect((await db.query("select state from photobook_marks where order_id = $1", [order])).rows[0].state).toBe("purged");
    for (const k of allKeys) expect(await store.head("private", k)).toBeNull();

    // The worker cannot report bonus files outside the item's own folder.
    const job = (await db.query("select id from media_jobs where bonus_id = $1", [broken])).rows[0].id;
    await db.query("update media_jobs set state = 'processing', attempts = 9 where id = $1", [job]);
    await db.query("update bonus_items set state = 'processing' where id = $1", [broken]);
    const finish = (r: Record<string, unknown>) => db.query("select finish_media_job($1, 9, true, null, $2)", [job, JSON.stringify(r)]);
    await expect(finish({ mediaKey: `bonuses/${product}/${wall}/wallpaper.jpg`, thumbKey: `bonuses/${product}/${broken}/thumb.jpg`, mediaBytes: 10, width: 1, height: 1 })).rejects.toThrow(/unexpected object key/);
    await expect(finish({ mediaKey: `bonuses/${product}/${broken}/wallpaper.jpg`, mediaBytes: 10, width: 1, height: 1 })).rejects.toThrow(/unexpected object key/);
    await expect(finish({ mediaKey: `photos/${product}/${broken}/view.jpg`, thumbKey: `bonuses/${product}/${broken}/thumb.jpg`, mediaBytes: 10, width: 1, height: 1 })).rejects.toThrow(/unexpected object key/);
    expect((await db.query("select state from bonus_items where id = $1", [broken])).rows[0].state).toBe("processing");
  });

  it("lottery wallpaper prizes (ADR-0031, B39): each winning order gets its own marked copy; refund and block remove them", async () => {
    const { editor } = await editorAndTrack();
    const reviewer = randomUUID();
    await db.query("insert into auth.users(id, email) values ($1, $2)", [reviewer, `${reviewer}@test.invalid`]);
    await db.query("insert into staff_roles(user_id, role) values ($1, 'editor')", [reviewer]);
    const admin = randomUUID();
    await db.query("insert into auth.users(id, email) values ($1, $2)", [admin, `${admin}@test.invalid`]);
    await db.query("insert into staff_roles(user_id, role) values ($1, 'admin')", [admin]);
    const cast = (await db.query("select id from casts limit 1")).rows[0].id;
    const product = (await db.query(
      "insert into products(slug, title, cast_id, kind, price_jpy) values ($1, 'worker kuji', $2, 'story', 1200) returning id",
      [`wk-${randomUUID().slice(0, 8)}`, cast],
    )).rows[0].id as string;
    const w = 1200;
    const h = 2000;
    const raw = Buffer.alloc(w * h * 3);
    let seed = 7;
    for (let i = 0; i < raw.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      raw[i] = Math.min(255, Math.max(0, 90 + Math.floor((i / 3 / w) / h * 100) + (seed % 9) - 4));
    }
    const src = join(dir, "kuji-wall.png");
    await sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toFile(src);
    const { size } = await stat(src);
    const up = (await db.query("select * from admin_begin_bonus_upload($1,$2,'wallpaper',$3,$4,'png')", [editor, product, size, await sha256File(src)])).rows[0];
    await store.upload("private", up.bonus_key, src, "image/png");
    await db.query("select admin_complete_bonus_upload($1,$2,$3)", [editor, up.bonus_id, size]);
    expect(await drain()).toBe(1);
    const wall = up.bonus_id as string;
    await db.query("select admin_set_bonus_text($1,$2,'くじ壁紙','くじ専用の壁紙','CONTRACT-TEST-2')", [editor, wall]);
    await db.query("select admin_review_bonus($1,$2,true,null)", [reviewer, wall]);
    await db.query("select admin_set_bonus_lottery_only($1,$2,true)", [editor, wall]);

    const item = (await db.query(
      `insert into shop_items(slug, kind, lottery_mode, title, product_id, price_jpy, stock_total, stock_left, created_by)
       values ($1,'lottery','digital','worker kuji',$2,500,10,10,$3) returning id`,
      [`wk-${randomUUID().slice(0, 8)}`, product, editor],
    )).rows[0].id as string;
    const prize = (await db.query(
      "insert into lottery_prizes(item_id, position, rank_label, title, quantity_total, quantity_left, bonus_id) values ($1,1,'A賞','くじ壁紙',10,10,$2) returning id",
      [item, wall],
    )).rows[0].id as string;
    const win = async () => {
      const buyer = randomUUID();
      await db.query("insert into auth.users(id, email) values ($1, $2)", [buyer, `${buyer}@test.invalid`]);
      const order = (await db.query(
        `insert into shop_orders(user_id, item_id, provider, environment, state, quantity, unit_price_jpy, amount_minor, external_tx_id, paid_at)
         values ($1,$2,'stripe','sandbox','paid',2,500,1000,$3,now()) returning id`,
        [buyer, item, `tx-${randomUUID()}`],
      )).rows[0].id as string;
      // Two draws of the same wallpaper: one copy.
      await db.query("insert into lottery_draws(order_id, seq, prize_id, user_id) values ($1,1,$2,$3),($1,2,$2,$3)", [order, prize, buyer]);
      return order;
    };
    const a = await win();
    const b = await win();
    expect(await drain()).toBe(2);
    const marks = (await db.query("select order_id, code, state from shop_marks where order_id = any($1)", [[a, b]])).rows;
    expect(marks.map((m) => m.state)).toEqual(["ready", "ready"]);
    expect(new Set(marks.map((m) => m.code)).size).toBe(2);
    const copyOf = async (order: string) => (await db.query("select bonus_id, view_key from shop_mark_copies where order_id = $1", [order])).rows;
    expect(await copyOf(a)).toEqual([{ bonus_id: wall, view_key: `bonuses/${product}/${wall}/s/${a}.jpg` }]);
    const local = join(dir, "kuji-copy.jpg");
    await store.download("private", `bonuses/${product}/${wall}/s/${a}.jpg`, local);
    expect((await readMark(local))?.code).toBe(marks.find((m) => m.order_id === a)!.code);
    // A shop code never names a content order (one code space).
    expect((await db.query("select count(*)::int as n from photobook_marks where code = any($1)", [marks.map((m) => m.code)])).rows[0].n).toBe(0);

    // Refund of order a: draws revoked, its copy is deleted; b keeps its copy.
    await db.query("update lottery_draws set revoked_at = now() where order_id = $1", [a]);
    await db.query("update shop_orders set state = 'refunded', refunded_at = now() where id = $1", [a]);
    expect(await drain()).toBe(1);
    expect((await db.query("select state from shop_marks where order_id = $1", [a])).rows[0].state).toBe("purged");
    expect(await store.head("private", `bonuses/${product}/${wall}/s/${a}.jpg`)).toBeNull();
    expect(await store.head("private", `bonuses/${product}/${wall}/s/${b}.jpg`)).not.toBeNull();

    // An admin blocks the wallpaper: b's copy goes too.
    await db.query("select admin_block_bonus($1,$2,'権利の確認のため（テスト）')", [admin, wall]);
    expect(await drain()).toBe(1);
    expect(await copyOf(b)).toEqual([]);
    expect(await store.head("private", `bonuses/${product}/${wall}/s/${b}.jpg`)).toBeNull();

    // The worker cannot report a copy outside the order's own wallpapers.
    await db.query("select admin_unblock_bonus($1,$2,'確認済み（テスト）')", [admin, wall]);
    expect((await db.query("select public.queue_shop_mark($1) as s", [b])).rows[0].s).toBe("queued");
    const job = (await db.query("select id from media_jobs where shop_order_id = $1 and kind = 'shop_mark'", [b])).rows[0].id;
    await db.query("update media_jobs set state = 'processing', attempts = 9 where id = $1", [job]);
    const code = (await db.query("select code from shop_marks where order_id = $1", [b])).rows[0].code;
    const finish = (r: Record<string, unknown>) => db.query("select finish_media_job($1, 9, true, null, $2)", [job, JSON.stringify(r)]);
    await expect(finish({ code, copies: [{ bonusId: wall, viewKey: `bonuses/${product}/${wall}/s/${a}.jpg` }] })).rejects.toThrow(/unexpected copy/);
    await expect(finish({ code: "00000000", copies: [] })).rejects.toThrow(/code mismatch/);
    await db.query("update media_jobs set state = 'queued' where id = $1", [job]);
    expect(await drain()).toBe(1);
    expect(await copyOf(b)).toEqual([{ bonus_id: wall, view_key: `bonuses/${product}/${wall}/s/${b}.jpg` }]);
  });
});
