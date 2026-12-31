import { brandFromEnv, featureFlagsFromEnv } from "@mimii/domain";
import { queryCasts, queryCatalog } from "@mimii/server";
import { FeaturedCarousel } from "../src/client/FeaturedCarousel";
import { CastShelf, SectionHead, Shelf } from "../src/components";
import { readDeps } from "../src/deps";
import { MarumieSection } from "../src/Marumie";

export const dynamic = "force-dynamic";

const brand = brandFromEnv(process.env);

/** How many of the newest works the top shows (one at a time). */
const FEATURED = 8;
/** A work published within this many days is 「新作」. */
const NEW_DAYS = 30;

/**
 * Storefront top (ADR-0048 §5): the logo (header), the newest works full width one at a time, then
 * shelves of square cards (新着 / 10分以内 / セット / 眠る前に), the 写真集 shelf of upright covers,
 * キャスト, and at the bottom the MARUMIE app and site (§6).
 */
export default async function Home() {
  const { db, previewBaseUrl } = readDeps();
  // Photobooks (写真集＋ボイス, 写真集のみ) are listed only with FEATURE_PHOTOBOOK_VIEWER on (ADR-0018, ADR-0020).
  const premium = featureFlagsFromEnv(process.env).photobookViewer;
  const opts = { premium, sampleBaseUrl: previewBaseUrl };
  const [latest, short, story, sleep, withVoice, photosOnly, casts] = await Promise.all([
    queryCatalog(db, { limit: 20 }, opts),
    queryCatalog(db, { kind: "short", limit: 20 }),
    queryCatalog(db, { kind: "story", limit: 20 }),
    queryCatalog(db, { kind: "sleep", limit: 20 }),
    premium ? queryCatalog(db, { kind: "premium", limit: 20 }, opts) : Promise.resolve({ items: [] }),
    premium ? queryCatalog(db, { kind: "photobook", limit: 20 }, opts) : Promise.resolve({ items: [] }),
    queryCasts(db),
  ]);
  // One shelf for both photobook kinds, newest first.
  const photobooks = [...withVoice.items, ...photosOnly.items].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).slice(0, 20);
  const empty = !latest.items.length && !casts.length;
  const sections = [
    { id: "s-新着", title: "新着", items: latest.items },
    { id: "s-10分以内で聴ける", title: "10分以内で聴ける", items: short.items },
    { id: "s-まとめて聴けるセット", title: "まとめて聴けるセット", items: story.items },
    { id: "s-眠る前に", title: "眠る前に", items: sleep.items },
    { id: "s-写真集", title: "写真集", items: photobooks },
  ];
  const featured = latest.items.slice(0, FEATURED);
  const since = Date.now() - NEW_DAYS * 86_400_000;
  const fresh = featured.filter((p) => Date.parse(p.publishedAt) >= since).map((p) => p.id);
  return (
    <>
      <h1 className="visually-hidden">{brand.name}</h1>
      {featured.length ? <FeaturedCarousel items={featured} fresh={fresh} /> : null}
      <main className="wrap home-main">
        {empty ? <p className="sub">公開中の作品はまだありません。</p> : null}
        {sections.map((x) => <Section key={x.id} id={x.id} title={x.title} items={x.items} />)}
        {casts.length ? (
          <section className="section" aria-labelledby="casts">
            <SectionHead id="casts" title="キャスト" />
            <CastShelf casts={casts} />
          </section>
        ) : null}
        <MarumieSection />
      </main>
    </>
  );
}

type Items = Parameters<typeof Shelf>[0]["items"];

function Section({ id, title, items }: { id: string; title: string; items: Items }) {
  if (!items.length) return null;
  return (
    <section className="section" aria-labelledby={id}>
      <SectionHead id={id} title={title} />
      <Shelf items={items} label={title} tall={id === "s-写真集"} />
    </section>
  );
}
