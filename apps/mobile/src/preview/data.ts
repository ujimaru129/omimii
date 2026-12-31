import { type CastSummary, type CatalogItem, type Chapter, isPhotobookKind, type ProductDetail } from "@mimii/domain";
import { previewSetArt, previewSetArtColor, previewSleepArt, previewSleepArtColor, previewThemeArt, previewThemeArtColor, SAMPLE_PHOTO_COLORS } from "./art";
import { previewMediaBase } from "./mode";
import type { SampleMedia } from "./sample-media";
import { previewState } from "./state";

/**
 * The 見本アプリ's bundled media (ADR-0044). The check is written out here (not `sampleBuild`) so the
 * bundler drops the import, and with it the sample files, from every other build.
 */
const sampleLoad: Promise<SampleMedia> | null = process.env.EXPO_PUBLIC_SAMPLE_BUILD === "1"
  ? import("./sample-media").then((m) => m.loadSampleMedia())
  : null;
let sampleMedia: SampleMedia | null = null;
void sampleLoad?.then((m) => {
  sampleMedia = m;
  // The sample photobook works use a bundled photo as their cover and jacket.
  for (const p of products) if (SAMPLE_BOOKS[p.id]) p.art = m.photos[SAMPLE_BOOKS[p.id]?.cover ?? 0] ?? "";
  for (const t of tracks) if (t.bookId && SAMPLE_BOOKS[t.bookId]) t.art = m.photos[SAMPLE_BOOKS[t.bookId]?.cover ?? 0] ?? "";
  for (const p of products) if (SAMPLE_BOOKS[p.id]) p.artColor = SAMPLE_PHOTO_COLORS[SAMPLE_BOOKS[p.id]?.cover ?? 0];
  for (const t of tracks) if (t.bookId && SAMPLE_BOOKS[t.bookId]) t.artColor = SAMPLE_PHOTO_COLORS[SAMPLE_BOOKS[t.bookId]?.cover ?? 0];
}, () => undefined);
/** Waits for the bundled media (見本アプリ only; resolves at once elsewhere or if loading failed). */
export async function sampleMediaReady(): Promise<SampleMedia | null> {
  if (!sampleLoad) return null;
  return sampleLoad.catch(() => null);
}

/**
 * Sample catalog for preview mode. Mirrors supabase/seed.sql: 5 fictional casts, 5 independent
 * ~10 minute scenes each, 25 singles and 5 fixed sets. Audio is the synthetic test tone.
 */
function pid(s: string): string {
  // Deterministic UUID-shaped id (not crypto; preview only).
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const ch of s) {
    h1 = Math.imul(h1 ^ ch.charCodeAt(0), 16777619) >>> 0;
    h2 = Math.imul(h2 ^ ch.charCodeAt(0), 2246822519) >>> 0;
  }
  const hex = (h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0")).repeat(2);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const THEMES = [
  { theme: "帰宅", tags: ["会話", "環境音"] },
  { theme: "膝枕耳かき", tags: ["耳かき", "ASMR"] },
  { theme: "髪ケア", tags: ["ブラッシング", "ASMR"] },
  { theme: "耳元会話", tags: ["ささやき", "会話"] },
  { theme: "添い寝", tags: ["寝息", "睡眠"] },
];
const CAST_NOTES = [
  "落ち着いた低めの声。夜の帰り道の会話劇が得意。",
  "やわらかい声で、耳かきや髪ケアのシーンを中心に出演。",
  "明るい声の会話劇。テンポのよい掛け合いが特徴。",
  "ささやき中心。耳元で話すシーンを多く収録。",
  "眠る前に聴く、静かな添い寝シーンを中心に出演。",
];

export interface PreviewTrack {
  id: string;
  castIndex: number;
  title: string;
  durationMs: number;
  tags: string[];
  chapters?: Chapter[];
  /** stand-in jacket (preview/art.ts) */
  art?: string;
  /** its colour, as the server's `artColor` */
  artColor?: string;
  /** 見本アプリ: the voice of a 写真集＋ボイス work. */
  bookId?: string;
}

export const casts = [1, 2, 3, 4, 5].map((i) => ({
  id: pid(`cast-${i}`),
  slug: `test-cast-0${i}`,
  name: `テストキャスト0${i}`,
  bio: `${CAST_NOTES[i - 1]}（開発用の架空キャストです。実在の人物とは関係ありません）`,
  imageUrl: null as string | null,
}));

export const tracks: PreviewTrack[] = casts.flatMap((_, ci) =>
  THEMES.map((t, ti) => ({
    id: pid(`track-${ci + 1}-${ti + 1}`),
    castIndex: ci,
    title: `${t.theme}（テスト0${ci + 1}）`,
    durationMs: 600_000,
    tags: t.tags,
    art: previewThemeArt(ti),
    artColor: previewThemeArtColor(ti),
  })),
);

/** One long-form (SLEEP) sample, 120 minutes, with its breakdown (ADR-0015). */
const MIN = 60_000;
tracks.push({
  id: pid("track-sleep-5"),
  castIndex: 4,
  title: "雨音と添い寝 120分（テスト05）",
  durationMs: 120 * MIN,
  tags: ["睡眠", "環境音", "寝息"],
  art: previewSleepArt(),
  artColor: previewSleepArtColor(),
  chapters: [
    { startMs: 0, kind: "voice", label: "おやすみ前のおしゃべり" },
    { startMs: 9 * MIN, kind: "asmr", label: "寝息と布の音" },
    { startMs: 24 * MIN, kind: "ambient", label: "雨音（声なし）" },
    { startMs: 114 * MIN, kind: "voice", label: "おはようのひとこと" },
  ],
});

export interface PreviewProduct {
  id: string;
  slug: string;
  title: string;
  description: string;
  kind: "short" | "story" | "sleep" | "premium" | "photobook";
  castIndex: number;
  trackIds: string[];
  priceJpy: number;
  publishedAt: string;
  /** stand-in jacket (preview/art.ts) */
  art: string;
  /** its colour, as the server's `artColor` */
  artColor?: string;
}

const day = 86_400_000;
const base = Date.parse("2026-12-01T12:00:00Z");
export const products: PreviewProduct[] = [
  ...casts.flatMap((_, ci) =>
    THEMES.map((t, ti) => ({
      id: pid(`product-short-${ci + 1}-${ti + 1}`),
      slug: `short-${ci + 1}-${ti + 1}`,
      title: `${t.theme}（テスト0${ci + 1}）`,
      description: `${t.theme}のシーンを10分以内で収録したシングルです。単体で聴けるように作られています。`,
      kind: "short" as const,
      castIndex: ci,
      trackIds: [pid(`track-${ci + 1}-${ti + 1}`)],
      priceJpy: 480,
      publishedAt: new Date(base - (ci * 5 + ti) * day * 0.3).toISOString(),
      art: previewThemeArt(ti),
      artColor: previewThemeArtColor(ti),
    })),
  ),
  ...casts.map((_, ci) => ({
    id: pid(`product-story-${ci + 1}`),
    slug: `story-${ci + 1}`,
    title: `テストセット0${ci + 1}（10分×5）`,
    description: "帰宅から添い寝までの5つのシーンをまとめたセットです。収録内容は発売時に確定し、後から変わりません。",
    kind: "story" as const,
    castIndex: ci,
    trackIds: THEMES.map((_t, ti) => pid(`track-${ci + 1}-${ti + 1}`)),
    priceJpy: 1650,
    publishedAt: new Date(base + ci * day).toISOString(),
    art: previewSetArt(ci),
    artColor: previewSetArtColor(ci),
  })),
  {
    id: pid("product-sleep-5"),
    slug: "sleep-5",
    title: "雨音と添い寝 120分（テスト05）",
    description: "最初の9分はおしゃべり、そのあと寝息と雨音が続きます。最後の6分は目覚まし代わりのひとこと。",
    kind: "sleep" as const,
    castIndex: 4,
    trackIds: [pid("track-sleep-5")],
    priceJpy: 1320,
    publishedAt: new Date(base + 6 * day).toISOString(),
    art: previewSleepArt(),
    artColor: previewSleepArtColor(),
  },
];

/**
 * 見本アプリ only (ADR-0044): two photobook works so the store side can be checked too — a
 * 写真集のみ (9 photos, the 4th a two-page spread) and a 写真集＋ボイス (6 photos and two voice
 * tracks). Neither is owned at first: buy them (no payment) to see them in the library. `order`
 * lists the bundled photos in page order ("spread" = the two-page spread); `cover` is a photo index.
 */
export const SAMPLE_BOOK_ID = "5a3b1e00-0000-4000-8000-000000000001";
export const SAMPLE_BOOK_VOICE_ID = "5a3b1e00-0000-4000-8000-000000000002";
type BookPage = number | "spread";
const SAMPLE_BOOKS: Record<string, { order: BookPage[]; cover: number }> = {
  [SAMPLE_BOOK_ID]: { order: [0, 1, 2, "spread", 3, 4, 5, 6, 7], cover: 0 },
  [SAMPLE_BOOK_VOICE_ID]: { order: [4, 5, "spread", 6, 7, 1], cover: 4 },
};
if (process.env.EXPO_PUBLIC_SAMPLE_BUILD === "1") {
  const voice = [1, 2].map((n) => ({
    id: `5a3b1e00-0000-4000-8000-0000000002${String(n).padStart(2, "0")}`,
    castIndex: 0,
    title: `見本の写真集＋ボイス（ボイス${n}）`,
    durationMs: 600_000,
    tags: ["会話", "ささやき"],
    bookId: SAMPLE_BOOK_VOICE_ID,
  }));
  tracks.push(...voice);
  products.push(
    {
      id: SAMPLE_BOOK_ID,
      slug: "sample-photobook",
      title: "見本の写真集（見開き入り）",
      description: "見本アプリ用の写真集です。全 10 ページで、4-5 ページが見開きです。写真は見本として作った絵です。",
      kind: "photobook",
      castIndex: 0,
      trackIds: [],
      priceJpy: 1980,
      publishedAt: new Date(base + 8 * day).toISOString(),
      art: "",
    },
    {
      id: SAMPLE_BOOK_VOICE_ID,
      slug: "sample-photobook-voice",
      title: "見本の写真集＋ボイス",
      description: "見本アプリ用の、写真集と音声のセットです。写真集 7 ページ（3-4 ページが見開き）と、ボイス 2 本（試験用の音）が入っています。",
      kind: "premium",
      castIndex: 0,
      trackIds: voice.map((t) => t.id),
      priceJpy: 2980,
      publishedAt: new Date(base + 7 * day).toISOString(),
      art: "",
    },
  );
}

/**
 * Scene photos of the sample 写真集＋ボイス (ADR-0045): per voice track, [start in seconds, page index
 * in `order`], about every 30 seconds for the first few minutes, the spread (page 3) included. Voice 1
 * starts on a photo; voice 2 shows the cover for its first 15 seconds. The 写真集のみ has none.
 */
const SAMPLE_SCENES: Record<string, Record<string, [number, number][]>> = {
  [SAMPLE_BOOK_VOICE_ID]: {
    "5a3b1e00-0000-4000-8000-000000000201": [[0, 1], [30, 3], [60, 2], [90, 4], [120, 5], [150, 0], [180, 2], [210, 3]],
    "5a3b1e00-0000-4000-8000-000000000202": [[15, 3], [45, 2], [75, 5], [105, 0], [135, 4], [165, 1], [195, 2]],
  },
};
/** The scenes of a sample photobook work, with the page index the photo is at (見本アプリ only). */
export function sampleBookScenes(productId: string): { trackId: string; startMs: number; page: number }[] {
  return Object.entries(SAMPLE_SCENES[productId] ?? {}).flatMap(([trackId, list]) => list.map(([sec, page]) => ({ trackId, startMs: sec * 1000, page })));
}

/** The photos of a sample photobook work, in page order (見本アプリ only). */
/** Photos and pages of a sample book (a spread is 2 pages, like the server's pageCount). */
function sampleBookCounts(productId: string): { photoCount: number; pageCount: number } {
  const order = SAMPLE_BOOKS[productId]?.order ?? [];
  return { photoCount: order.length, pageCount: order.reduce<number>((n, x) => n + (x === "spread" ? 2 : 1), 0) };
}

export function sampleBookPages(productId: string, m: SampleMedia): { url: string; width: number; height: number; spread: boolean; alt: string }[] {
  let n = 0;
  return (SAMPLE_BOOKS[productId]?.order ?? []).map((x) =>
    x === "spread"
      ? { url: m.spread, width: 2134, height: 1600, spread: true, alt: "見本の見開き（夜の丘）" }
      : { url: m.photos[x] ?? "", width: 1067, height: 1600, spread: false, alt: `見本の写真 ${++n}` });
}

export const skuFor = (p: PreviewProduct) => `jp.example.audio.${p.slug.replace(/-/g, "_")}`;

/** Store-formatted prices as the store SDK would return them. */
export const storePrice = (p: PreviewProduct) => `¥${p.priceJpy.toLocaleString("ja-JP")}`;

export const mediaUrl = (kind: "delivery" | "preview") =>
  sampleMedia ? (kind === "delivery" ? sampleMedia.delivery : sampleMedia.preview)
  : previewMediaBase ? `${previewMediaBase}/${kind === "delivery" ? "delivery/poc-600s/v1/audio.m4a" : "previews/poc-600s/v1/preview.m4a"}` : null;

/**
 * Full audio for one preview track, as long as the work says (A33): the 120-minute sample plays a
 * 2-hour test tone (`delivery/poc-7200s`, see docs/local-dev.md), so the bar and its chapters line up.
 * If that file is not there, it falls back to the 10-minute tone.
 */
const LONG_TONE = "delivery/poc-7200s/v1/audio.m4a";
let longTone: Promise<boolean> | null = null;
export async function previewDeliveryUrl(trackId: string): Promise<string | null> {
  // 見本アプリ: every work plays the bundled 10-minute tone (the 120-minute sample too).
  const sample = await sampleMediaReady();
  if (sample) return sample.delivery;
  const short = mediaUrl("delivery");
  const track = tracks.find((t) => t.id === trackId);
  if (!previewMediaBase || !track || track.durationMs <= 15 * MIN) return short;
  const url = `${previewMediaBase}/${LONG_TONE}`;
  longTone ??= fetch(url, { method: "HEAD" }).then((r) => r.ok, () => false);
  return (await longTone) ? url : short;
}

/** The server's `artColor` field (ADR-0048 §2) for a fixture. */
export const artColorOf = (x: { artColor?: string | undefined }): { artColor: string | null } => ({ artColor: x.artColor ?? null });

export function toCatalogItem(p: PreviewProduct): CatalogItem {
  const ts = p.trackIds.map((id) => tracks.find((t) => t.id === id)).filter((t): t is PreviewTrack => Boolean(t));
  const cast = casts[p.castIndex];
  if (!cast) throw new Error("bad fixture");
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    kind: p.kind,
    cast: { slug: cast.slug, name: cast.name },
    trackCount: ts.length,
    durationMs: ts.reduce((s, t) => s + t.durationMs, 0),
    tags: [...new Set(ts.flatMap((t) => t.tags))].sort(),
    artworkUrl: p.art,
    ...artColorOf(p),
    webPriceJpy: p.priceJpy,
    publishedAt: p.publishedAt,
    ...(isPhotobookKind(p.kind) ? sampleBookCounts(p.id) : {}),
  };
}

export function toDetail(p: PreviewProduct, owned: Set<string>): ProductDetail {
  const item = toCatalogItem(p);
  const ts = p.trackIds.map((id, i) => {
    const t = tracks.find((x) => x.id === id);
    if (!t) throw new Error("bad fixture");
    return { id: t.id, title: t.title, durationMs: t.durationMs, position: i + 1, tags: t.tags, chapters: t.chapters ?? null };
  });
  const ownedIds = ts.filter((t) => owned.has(t.id)).map((t) => t.id);
  const book = isPhotobookKind(p.kind);
  const bookOwned = book && previewState.session !== null && previewState.photobooks.has(p.id);
  const samples = book && sampleMedia ? sampleBookPages(p.id, sampleMedia).slice(0, 3) : [];
  return {
    id: p.id,
    slug: p.slug,
    title: p.title,
    description: p.description,
    kind: p.kind,
    artworkUrl: p.art,
    ...artColorOf(p),
    cast: item.cast,
    tracks: ts,
    durationMs: item.durationMs,
    skuIds: { apple: skuFor(p), google: skuFor(p) },
    webPrice: { amount: p.priceJpy, currency: "JPY", taxIncluded: true },
    ownedTrackIds: ownedIds,
    // A photobook work is bought on its own: owning its voice through singles does not include the photos.
    purchasable: book ? !bookOwned : ownedIds.length < ts.length,
    previewUrl: p.kind === "photobook" ? null : mediaUrl("preview"),
    photobook: book ? { ...sampleBookCounts(p.id), samples, owned: bookOwned } : null,
    bonuses: [],
    bonusAccess: false,
    fileDownload: { audio: false, photos: false },
  };
}

export function castSummaries(): CastSummary[] {
  return casts.map((c, i) => ({ slug: c.slug, name: c.name, imageUrl: null, productCount: products.filter((p) => p.castIndex === i).length }));
}
