import {
  base64UrlDecode,
  base64UrlEncode,
  type CastDetail,
  type CastSummary,
  CatalogQuery,
  type CatalogItem,
  type Chapter,
  FollowRequest,
  LibraryQuery,
  type LibraryItem,
  utf8,
} from "@mimii/domain";
import { z } from "zod";
import type { ApiDeps } from "./api";
import { optionalUser, requireUser } from "./auth";
import type { Db } from "./db";
import { AppError } from "./errors";
import { handle, json, readJson, type Handler } from "./http";

/**
 * Read APIs for the catalog (H01/H02/C01), library (L01) and follows (F01).
 * Everything here reads published data only; media URLs are never returned (L01 is metadata only).
 */

const SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;
const uuid = z.uuid();

// ------------------------------------------------------------------------------------- cursors
// Opaque keyset cursor: base64url(JSON [scope, sortKey, id]). A cursor from another list/sort is 400.
const CursorBody = z.tuple([z.string(), z.iso.datetime(), z.uuid()]);

export function encodeCursor(scope: string, sortKey: Date, id: string): string {
  return base64UrlEncode(utf8.encode(JSON.stringify([scope, sortKey.toISOString(), id])));
}

export function decodeCursor(scope: string, cursor: string | undefined): { sortKey: string; id: string } | null {
  if (!cursor) return null;
  try {
    const [s, sortKey, id] = CursorBody.parse(JSON.parse(utf8.decode(base64UrlDecode(cursor))));
    if (s !== scope) throw new Error("scope");
    return { sortKey, id };
  } catch {
    throw new AppError("invalid_input", "invalid cursor");
  }
}

function queryParams(req: Request): Record<string, string> {
  return Object.fromEntries(new URL(req.url).searchParams.entries());
}

/** Escapes LIKE metacharacters so user search text is matched literally. */
export function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// ------------------------------------------------------------------------------------- catalog
interface CatalogRow {
  id: string;
  slug: string;
  title: string;
  kind: CatalogItem["kind"];
  price_jpy: number;
  published_at: Date;
  cast_slug: string;
  cast_name: string;
  track_count: number;
  duration_ms: string;
  tags: string[];
  artwork_url: string | null;
  art_color: string | null;
  sample_key: string | null;
  sample_art_color: string | null;
  photo_count: number | null;
  page_count: number | null;
}

// Published, on-sale products of published casts. Delisted / out-of-window products are excluded
// (C01: 販売停止作品は除外). Artwork is only exposed once approved.
const CATALOG_SQL = `
  select * from (
    select p.id, p.slug, p.title, p.kind, p.price_jpy, p.published_at,
           c.slug as cast_slug, c.name as cast_name,
           agg.track_count, agg.duration_ms, agg.tags, agg.artwork_url, agg.art_color,
           ph.sample_key, ph.sample_art_color, ph.photo_count, ph.page_count
      from public.products p
      join public.casts c on c.id = p.cast_id and c.published
      cross join lateral (
        select count(*)::int as track_count,
               coalesce(sum(t.duration_ms), 0)::bigint as duration_ms,
               coalesce((select array_agg(distinct tag order by tag)
                           from public.product_tracks pt2 join public.tracks t2 on t2.id = pt2.track_id
                           cross join unnest(t2.tags) as tag
                          where pt2.product_id = p.id), '{}') as tags,
               (array_agg(t.artwork_url order by pt.position) filter (where t.artwork_approved))[1] as artwork_url,
               -- The colour of that same artwork (ADR-0048 §2).
               (array_agg(t.art_color order by pt.position) filter (where t.artwork_approved))[1] as art_color
          from public.product_tracks pt join public.tracks t on t.id = pt.track_id
         where pt.product_id = p.id
      ) agg
      -- Photobook kinds (ADR-0018 / ADR-0020): photo count and the first reviewed public sample, which is
      -- the cover when there is no approved track artwork (a photobook-only product has no tracks).
      left join lateral (
        select count(*) filter (where ph1.state = 'ready' and ph1.approved)::int as photo_count,
               coalesce(sum(case when ph1.spread then 2 else 1 end) filter (where ph1.state = 'ready' and ph1.approved), 0)::int as page_count,
               (array_agg(ph1.sample_key order by ph1.position)
                  filter (where ph1.sample_key is not null and ph1.approved and not ph1.blocked))[1] as sample_key,
               (array_agg(ph1.art_color order by ph1.position)
                  filter (where ph1.sample_key is not null and ph1.approved and not ph1.blocked))[1] as sample_art_color
          from public.photos ph1 where ph1.product_id = p.id and p.kind in ('premium','photobook')
      ) ph on true
     where p.status = 'published' and p.published_at is not null
       and not p.card_only -- sold only on download cards (ADR-0040 §10)
       and (p.sale_starts_at is null or p.sale_starts_at <= now())
       and (p.sale_end_at is null or p.sale_end_at > now())
       and public.cast_sales_permitted(p.cast_id) -- contract ended: new sales stop (playback is separate)
       and (agg.track_count > 0 or p.kind = 'photobook')
       -- Photobook kinds (premium = photobook + voice, photobook = photos only): only while the feature is
       -- on and the photo rights are active (ADR-0018, ADR-0020).
       and (p.kind not in ('premium','photobook') or ($11::boolean and public.photo_rights_active(p.id)))
  ) x
  where ($1::text is null or x.kind = $1)
    and ($2::text is null or x.cast_slug = $2)
    and ($3::text[] is null or x.tags && $3)
    and ($4::text is null or x.title ilike $4 escape '\\' or x.cast_name ilike $4 escape '\\' or $5 = any(x.tags))
    -- A length filter is about listening time: products without audio never match it.
    and (($6::bigint is null and $7::bigint is null) or x.track_count > 0)
    and ($6::bigint is null or x.duration_ms > $6)
    and ($7::bigint is null or x.duration_ms <= $7)
    and ($8::timestamptz is null or (x.published_at, x.id) < ($8, $9::uuid))
  order by x.published_at desc, x.id desc
  limit $10`;

const DURATION_BOUNDS: Record<NonNullable<CatalogQuery["duration"]>, [number | null, number | null]> = {
  lte15: [null, 15 * 60_000],
  "16to60": [15 * 60_000, 60 * 60_000],
  gt60: [60 * 60_000, null],
};

function toCatalogItem(r: CatalogRow, sampleBaseUrl: string | undefined): CatalogItem {
  const sampleUrl = r.sample_key && sampleBaseUrl ? `${sampleBaseUrl}/${r.sample_key}` : null;
  return {
    id: r.id,
    slug: r.slug,
    title: r.title,
    kind: r.kind,
    cast: { slug: r.cast_slug, name: r.cast_name },
    trackCount: r.track_count,
    durationMs: Number(r.duration_ms),
    tags: r.tags,
    artworkUrl: r.artwork_url ?? sampleUrl,
    // The colour of the image in artworkUrl: the track artwork, else the cover photo (ADR-0048 §2).
    artColor: r.artwork_url ? r.art_color : sampleUrl ? r.sample_art_color : null,
    webPriceJpy: r.price_jpy,
    publishedAt: r.published_at.toISOString(),
    ...(r.photo_count != null && (r.kind === "premium" || r.kind === "photobook") ? { photoCount: r.photo_count, pageCount: r.page_count ?? r.photo_count } : {}),
  };
}

export interface CatalogOptions {
  /** FEATURE_PHOTOBOOK_VIEWER: photobook kinds (premium, photobook) are listed only while on. */
  premium?: boolean;
  /** Public bucket base URL (previewBaseUrl): a photobook's first sample photo is its cover. */
  sampleBaseUrl?: string;
}

export async function queryCatalog(db: Db, q: CatalogQuery, opts: CatalogOptions = {}): Promise<{ items: CatalogItem[]; nextCursor: string | null }> {
  const after = decodeCursor("catalog", q.cursor);
  const tags = q.tags ? q.tags.split(",").map((t) => t.trim()).filter(Boolean).slice(0, 10) : [];
  const text = q.q ? q.q : null;
  const [minMs, maxMs] = q.duration ? DURATION_BOUNDS[q.duration] : [null, null];
  const r = await db.query<CatalogRow>(CATALOG_SQL, [
    q.kind ?? null,
    q.cast ?? null,
    tags.length ? tags : null,
    text ? likePattern(text) : null,
    text,
    minMs,
    maxMs,
    after?.sortKey ?? null,
    after?.id ?? null,
    q.limit + 1,
    opts.premium === true,
  ]);
  const rows = r.rows.slice(0, q.limit);
  const last = rows.at(-1);
  const nextCursor = r.rows.length > q.limit && last ? encodeCursor("catalog", last.published_at, last.id) : null;
  return { items: rows.map((row) => toCatalogItem(row, opts.sampleBaseUrl)), nextCursor };
}

/** GET /v1/catalog — public, cursor paginated (H01/H02). */
export function listCatalog(deps: Pick<ApiDeps, "db" | "log" | "photobookEnabled" | "previewBaseUrl">): Handler {
  return handle(
    async (req) => json(await queryCatalog(deps.db, CatalogQuery.parse(queryParams(req)), { premium: deps.photobookEnabled === true, sampleBaseUrl: deps.previewBaseUrl })),
    deps.log,
  );
}

// ------------------------------------------------------------------------------------- casts
const castImage = (r: { image_url: string | null; image_approved: boolean }) => (r.image_approved ? r.image_url : null);

/** GET /v1/casts — published casts for H01/H02 (small list; max 10 casts in Phase1). */
export function listCasts(deps: Pick<ApiDeps, "db" | "log">): Handler {
  return handle(async () => json({ items: await queryCasts(deps.db) }), deps.log);
}

/** Public cast profile + on-sale products (C01). `userId` adds the follow state. null when not published. */
export async function loadCast(db: Db, slug: string, userId: string | null, opts: CatalogOptions = {}): Promise<CastDetail | null> {
  if (!SLUG.test(slug)) return null;
  const c = await db.query<{ id: string; slug: string; name: string; bio: string | null; image_url: string | null; image_approved: boolean }>(
    "select id, slug, name, bio, image_url, image_approved from public.casts where slug = $1 and published",
    [slug],
  );
  const cast = c.rows[0];
  if (!cast) return null;
  const following = userId
    ? (await db.query("select 1 from public.follows where user_id = $1 and cast_id = $2", [userId, cast.id])).rowCount === 1
    : false;
  const { items } = await queryCatalog(db, { cast: cast.slug, limit: 50 }, opts);
  return { id: cast.id, slug: cast.slug, name: cast.name, bio: cast.bio, imageUrl: castImage(cast), following, products: items };
}

export async function queryCasts(db: Db): Promise<CastSummary[]> {
  const r = await db.query<{ slug: string; name: string; image_url: string | null; image_approved: boolean; product_count: number }>(
    `select c.slug, c.name, c.image_url, c.image_approved,
            (select count(*)::int from public.products p
              where p.cast_id = c.id and public.product_on_sale(p.id)) as product_count
       from public.casts c where c.published order by c.created_at, c.slug limit 100`,
  );
  return r.rows.map((c) => ({ slug: c.slug, name: c.name, imageUrl: castImage(c), productCount: c.product_count }));
}

/** GET /v1/casts/:slug — public profile + on-sale products (C01). `following` needs a token. */
export function getCast(deps: Pick<ApiDeps, "db" | "log" | "verifyJwt" | "photobookEnabled" | "previewBaseUrl">): (req: Request, slug: string) => Promise<Response> {
  return (req, slug) =>
    handle(async () => {
      const user = SLUG.test(slug) ? await optionalUser(req, deps.verifyJwt) : null;
      const cast = await loadCast(deps.db, slug, user?.id ?? null, { premium: deps.photobookEnabled === true, sampleBaseUrl: deps.previewBaseUrl });
      if (!cast) throw new AppError("not_found", "cast not found");
      return json(cast);
    }, deps.log)(req);
}

// ------------------------------------------------------------------------------------- library
interface LibraryRow {
  track_id: string;
  title: string;
  cast_slug: string;
  cast_name: string;
  duration_ms: number;
  artwork_url: string | null;
  art_color: string | null;
  asset_version: number | null;
  position_ms: number | null;
  chapters: Chapter[] | null;
  last_played_at: Date | null;
  grant_state: LibraryItem["grant"];
  purchased_at: Date;
  sort_key: Date;
}

// One row per track ever granted in this billing environment. A track bought both singly and in a
// set is active while any of its grants is active (T07). No media URL is ever returned here.
const LIBRARY_SQL = `
  with g as (
    select g.track_id,
           bool_or(g.revoked_at is null and o.state in ('paid','partially_refunded')) as active,
           min(g.granted_at) as purchased_at
      from public.purchase_grants g join public.orders o on o.id = g.order_id
     where g.user_id = $1 and o.environment = $2
     group by g.track_id
  ), rows as (
    select t.id as track_id, t.title, c.slug as cast_slug, c.name as cast_name, t.duration_ms, t.chapters,
           case when t.artwork_approved then t.artwork_url end as artwork_url,
           case when t.artwork_approved then t.art_color end as art_color,
           case when g.active and not t.playback_blocked then
             (select max(a.version) from public.assets a
               where a.track_id = t.id and a.kind = 'delivery' and a.bucket = 'private' and a.state = 'ready' and a.qc_passed)
           end as asset_version,
           pp.position_ms, pp.updated_at as last_played_at,
           case when not g.active then 'revoked' when t.playback_blocked then 'blocked' else 'active' end as grant_state,
           g.purchased_at,
           case when $3 = 'played' then coalesce(pp.updated_at, 'epoch'::timestamptz) else g.purchased_at end as sort_key
      from g join public.tracks t on t.id = g.track_id join public.casts c on c.id = t.cast_id
      left join public.playback_progress pp on pp.user_id = $1 and pp.track_id = t.id
  )
  select * from rows
   where ($4::timestamptz is null or (sort_key, track_id) < ($4, $5::uuid))
   order by sort_key desc, track_id desc
   limit $6`;

/** GET /v1/library — the caller's tracks with grant status (L01). */
export function getLibrary(deps: Pick<ApiDeps, "db" | "log" | "verifyJwt" | "environment">): Handler {
  return handle(async (req) => {
    const user = await requireUser(req, deps.verifyJwt);
    const q = LibraryQuery.parse(queryParams(req));
    const scope = `library:${q.sort}`;
    const after = decodeCursor(scope, q.cursor);
    const r = await deps.db.query<LibraryRow>(LIBRARY_SQL, [user.id, deps.environment, q.sort, after?.sortKey ?? null, after?.id ?? null, q.limit + 1]);
    const rows = r.rows.slice(0, q.limit);
    const last = rows.at(-1);
    const items: LibraryItem[] = rows.map((x) => ({
      trackId: x.track_id,
      title: x.title,
      cast: { slug: x.cast_slug, name: x.cast_name },
      durationMs: x.duration_ms,
      artworkUrl: x.artwork_url,
      artColor: x.art_color,
      assetVersion: x.asset_version,
      positionMs: x.position_ms,
      chapters: x.chapters ?? null,
      grant: x.grant_state,
      purchasedAt: x.purchased_at.toISOString(),
      lastPlayedAt: x.last_played_at?.toISOString() ?? null,
    }));
    return json({ items, nextCursor: r.rows.length > q.limit && last ? encodeCursor(scope, last.sort_key, last.track_id) : null });
  }, deps.log);
}

// ------------------------------------------------------------------------------------- follows
/** GET /v1/follows (F01). */
export function listFollows(deps: Pick<ApiDeps, "db" | "log" | "verifyJwt">): Handler {
  return handle(async (req) => {
    const user = await requireUser(req, deps.verifyJwt);
    const r = await deps.db.query<{ cast_id: string; slug: string; name: string; image_url: string | null; image_approved: boolean; notify: boolean }>(
      `select f.cast_id, c.slug, c.name, c.image_url, c.image_approved, f.notify
         from public.follows f join public.casts c on c.id = f.cast_id and c.published
        where f.user_id = $1 order by f.created_at desc`,
      [user.id],
    );
    return json({ items: r.rows.map((f) => ({ castId: f.cast_id, slug: f.slug, name: f.name, imageUrl: castImage(f), notify: f.notify })) });
  }, deps.log);
}

/** PUT /v1/follows/:castId {notify} — idempotent upsert. Only published casts can be followed. */
export function putFollow(deps: Pick<ApiDeps, "db" | "log" | "verifyJwt">): (req: Request, castId: string) => Promise<Response> {
  return (req, castId) =>
    handle(async () => {
      const user = await requireUser(req, deps.verifyJwt);
      if (!uuid.safeParse(castId).success) throw new AppError("not_found", "cast not found");
      const body = await readJson(req, FollowRequest);
      const r = await deps.db.query(
        `insert into public.follows(user_id, cast_id, notify)
         select $1, c.id, $3 from public.casts c where c.id = $2 and c.published
         on conflict (user_id, cast_id) do update set notify = excluded.notify`,
        [user.id, castId, body.notify],
      );
      if (r.rowCount !== 1) throw new AppError("not_found", "cast not found");
      return json({ castId, notify: body.notify });
    }, deps.log)(req);
}

/** DELETE /v1/follows/:castId — 204 whether or not it existed. */
export function deleteFollow(deps: Pick<ApiDeps, "db" | "log" | "verifyJwt">): (req: Request, castId: string) => Promise<Response> {
  return (req, castId) =>
    handle(async () => {
      const user = await requireUser(req, deps.verifyJwt);
      if (uuid.safeParse(castId).success) {
        await deps.db.query("delete from public.follows where user_id = $1 and cast_id = $2", [user.id, castId]);
      }
      return new Response(null, { status: 204, headers: { "cache-control": "private, no-store" } });
    }, deps.log)(req);
}
