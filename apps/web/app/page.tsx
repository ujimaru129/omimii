import { brandFromEnv, featureFlagsFromEnv, KIND_LABEL } from "@mimii/domain";
import { queryCasts, queryCatalog } from "@mimii/server";
import { FeaturedCarousel } from "../src/client/FeaturedCarousel";
import { HomeIntro } from "../src/client/HomeIntro";
import { CastShelf, ProductRow, SectionHead, Shelf } from "../src/components";
import { readDeps } from "../src/deps";

export const dynamic = "force-dynamic";

const brand = brandFromEnv(process.env);

/** How many of the newest works the carousel at the top shows. */
const FEATURED = 8;

/**
 * Storefront top ("glass layers", ADR-0046 §2): the tagline, the newest works as a carousel over their
 * blurred cover with a glass card about the middle one, jump chips to the sections, then rows of square
 * cards (新着 / シングル / セット / 写真集), ロング as a list of small squares, and キャスト.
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
    { id: "s-10分以内で聴ける", title: "10分以内で聴ける", chip: KIND_LABEL.short, items: short.items },
    { id: "s-まとめて聴けるセット", title: "まとめて聴けるセット", chip: KIND_LABEL.story, items: story.items },
    { id: "s-眠る前に", title: "眠る前に", chip: KIND_LABEL.sleep, items: sleep.items },
    { id: "s-写真集", title: "写真集", chip: "写真集", items: photobooks },
  ];
  const chips = [...sections.filter((x) => x.chip && x.items.length).map((x) => ({ href: `#${x.id}`, label: x.chip as string })), ...(casts.length ? [{ href: "#casts", label: "キャスト" }] : [])];
  const featured = latest.items.slice(0, FEATURED);
  return (
    <>
      <section className="home-top">
        <div className="home-top-in">
          {/* the tagline stays on one line (brand rule): no <Ja>; its size follows the width (globals.css .tagline) */}
          <h1 className="tagline">{brand.tagline}</h1>
          {/* W17: signed in, the line points to the library instead of repeating the sign-in wording */}
          <HomeIntro />
        </div>
        {featured.length ? <FeaturedCarousel items={featured} /> : null}
      </section>
      <main className="wrap" style={{ paddingTop: 16 }}>
        {empty ? <p className="sub">公開中の作品はまだありません。</p> : null}
        {chips.length > 1 ? (
          <nav className="home-chips" aria-label="ジャンル">
            <ul className="jump">{chips.map((c) => <li key={c.href}><a className="chip press" href={c.href}>{c.label}</a></li>)}</ul>
          </nav>
        ) : null}
        {sections.map((x) => (x.id === "s-眠る前に" ? <ListSection key={x.id} id={x.id} title={x.title} items={x.items} /> : <Section key={x.id} id={x.id} title={x.title} items={x.items} />))}
        {casts.length ? (
          <section className="section" aria-labelledby="casts">
            <SectionHead id="casts" title="キャスト" />
            <CastShelf casts={casts} />
          </section>
        ) : null}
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

/** A section as a list of small squares (ADR-0042: 一覧の行 48px). */
function ListSection({ id, title, items }: { id: string; title: string; items: Items }) {
  if (!items.length) return null;
  return (
    <section className="section" aria-labelledby={id}>
      <SectionHead id={id} title={title} />
      <ul className="list-rows" aria-label={title}>
        {items.map((p) => <li key={p.id}><ProductRow p={p} /></li>)}
      </ul>
    </section>
  );
}
