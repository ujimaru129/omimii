import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { type ArtAspect, artColorFromPixels } from "@mimii/domain";
import type { ObjectStore } from "@mimii/server";
import type pg from "pg";
import sharp, { type OutputInfo } from "sharp";

/**
 * Artwork colour (ADR-0048 §2): the ground colour of the product page, the player and the photobook
 * page. The maths (crop, bottom quarter, average, darken for white text) is in @mimii/domain; this
 * reads the image with sharp and stores the result through set_track_art_color / set_photo_art_color.
 *
 *   track artwork   the uploaded image in the public bucket (artwork/tracks/<track>/<uuid>.<ext>),
 *                   read from our own storage by its key; the URL itself is never fetched, and a URL
 *                   that is not one of our uploads is skipped (left without a colour)
 *   photobook photo its thumbnail (private, sRGB, orientation applied), as a 2:3 cover
 */

/** Decompression-bomb guard, as for photobook photos. */
const MAX_INPUT_PIXELS = 100_000_000;
/** The colour is an average: a small copy is plenty. */
const SAMPLE_EDGE = 256;

export class ArtColorError extends Error {}

/** The artwork colour of an image file, or ArtColorError when it cannot be read as an image. */
export async function artColorOfImage(file: string, aspect: ArtAspect): Promise<string> {
  let raw: { data: Buffer; info: OutputInfo };
  try {
    raw = await sharp(file, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" })
      .rotate()
      .flatten({ background: "#ffffff" })
      .toColourspace("srgb")
      .resize({ width: SAMPLE_EDGE, height: SAMPLE_EDGE, fit: "inside", withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch (e) {
    throw new ArtColorError(`画像として読めません（${(e as Error).message}）`);
  }
  const color = artColorFromPixels(raw.data, raw.info.width, raw.info.height, raw.info.channels, aspect);
  if (!color) throw new ArtColorError("色を取れる画素がありません");
  return color;
}

/** Storage key of a track artwork URL made by the CMS upload (admin images/complete), or null. */
export function trackArtworkKey(trackId: string, url: string): string | null {
  const m = /\/(artwork\/tracks\/([0-9a-f-]{36})\/[0-9a-f-]{36}\.(?:jpg|png|webp))$/.exec(url);
  return m?.[1] && m[2] === trackId ? m[1] : null;
}

export interface ArtColorDeps {
  db: Pick<pg.Pool, "query">;
  store: ObjectStore;
  workDir: string;
  log?: (msg: string, fields: Record<string, unknown>) => void;
}

export interface ArtColorRun {
  /** Colours stored. */
  filled: number;
  /** Images that could not be read: stored without a colour, not tried again until the image changes. */
  unreadable: number;
  /** Rows that failed for another reason (storage): left as they are, tried again next time. */
  failed: string[];
}

/**
 * Fills missing colours: tracks whose artwork is one of our uploads and photos that are processed, up
 * to `limit` of each. Idempotent: a row is done once its art_color_source names its current image.
 * `skip` leaves out rows that already failed in this run (the backfill command goes through them once).
 */
export async function fillArtColors(deps: ArtColorDeps, opts: { limit?: number; skip?: readonly string[] } = {}): Promise<ArtColorRun> {
  const limit = opts.limit ?? 20;
  const skip = [...(opts.skip ?? [])];
  const run: ArtColorRun = { filled: 0, unreadable: 0, failed: [] };
  const tracks = (await deps.db.query<{ id: string; artwork_url: string }>(
    `select id, artwork_url from public.tracks
      where artwork_url is not null and art_color_source is null and not (id = any($2::uuid[]))
        and artwork_url ~ ('/artwork/tracks/' || id || '/[0-9a-f-]{36}\\.(jpg|png|webp)$')
      order by updated_at, id limit $1`,
    [limit, skip],
  )).rows;
  const photos = (await deps.db.query<{ id: string; thumb_key: string }>(
    `select id, thumb_key from public.photos
      where state = 'ready' and thumb_key is not null and art_color_source is distinct from thumb_key
        and not (id = any($2::uuid[]))
      order by updated_at, id limit $1`,
    [limit, skip],
  )).rows;
  const work = [
    ...tracks.map((t) => ({ id: t.id, kind: "track" as const, source: t.artwork_url, bucket: "public" as const, key: trackArtworkKey(t.id, t.artwork_url) })),
    ...photos.map((p) => ({ id: p.id, kind: "photo" as const, source: p.thumb_key, bucket: "private" as const, key: p.thumb_key })),
  ];
  if (work.length === 0) return run;
  const dir = join(deps.workDir, `art-color-${process.pid}-${Date.now()}`);
  await mkdir(dir, { recursive: true });
  try {
    for (const w of work) {
      const save = (color: string | null) =>
        deps.db.query(`select public.${w.kind === "track" ? "set_track_art_color" : "set_photo_art_color"}($1,$2,$3)`, [w.id, w.source, color]);
      let color: string | null = null;
      try {
        if (!w.key) throw new ArtColorError("not one of our uploads");
        if (!(await deps.store.head(w.bucket, w.key))) throw new ArtColorError("the image is not in storage");
        const file = join(dir, `${w.id}.img`);
        await deps.store.download(w.bucket, w.key, file);
        color = await artColorOfImage(file, w.kind === "track" ? "square" : "cover");
        await rm(file, { force: true });
      } catch (e) {
        if (e instanceof ArtColorError) {
          deps.log?.("art colour: unreadable image", { kind: w.kind, id: w.id, error: e.message });
          await save(null);
          run.unreadable++;
        } else {
          deps.log?.("art colour failed", { kind: w.kind, id: w.id, error: (e as Error).message });
          run.failed.push(w.id);
        }
        continue;
      }
      await save(color);
      run.filled++;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  return run;
}

/** The backfill command: goes through every row once (rows that fail for a storage reason are reported). */
export async function backfillArtColors(deps: ArtColorDeps, batch = 50): Promise<{ filled: number; unreadable: number; failed: string[] }> {
  const total = { filled: 0, unreadable: 0, failed: [] as string[] };
  for (;;) {
    const r = await fillArtColors(deps, { limit: batch, skip: total.failed });
    total.filled += r.filled;
    total.unreadable += r.unreadable;
    total.failed.push(...r.failed);
    if (r.filled + r.unreadable + r.failed.length === 0) return total;
  }
}
