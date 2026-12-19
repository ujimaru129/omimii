import { brandFromEnv, featureFlagsFromEnv } from "@mimii/domain";
import { queryCasts, queryCatalog } from "@mimii/server";
import { Ja } from "../src/client/Ja";
import { CastShelf, SectionHead, Shelf } from "../src/components";
import { readDeps } from "../src/deps";

export const dynamic = "force-dynamic";

const brand = brandFromEnv(process.env);

/** Storefront top: shelves (新着 / シングル / セット / ロング / 写真集) and キャスト. */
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
  return (
    <>
      <section className="hero home-hero">
        <div className="hero-in" style={{ display: "grid", gap: 16 }}>
          {/* the tagline stays on one line (brand rule): no <Ja>; the English label sits beside it, or below when narrow.
              W13: on phones it is sized to fill the column (globals.css, .home-hero), with more room around it */}
          <div className="title-row">
            <h1 className="tagline">{brand.tagline}</h1>
            <span className="en" aria-hidden="true">Voice &amp; Photo</span>
          </div>
          <p className="sub" style={{ fontSize: 15, maxWidth: 640 }}><Ja>キャストの声で過ごす、10分以内のひととき。まずは無料の試聴からどうぞ。購入した作品は、ログインしたアカウントのライブラリでいつでも聴けます。</Ja></p>
        </div>
      </section>
      <main className="wrap" style={{ paddingTop: 8 }}>
        {empty ? <p className="sub">公開中の作品はまだありません。</p> : null}
        <Section title="新着" en="New release" items={latest.items} />
        <Section title="10分以内で聴ける" en="Single" items={short.items} />
        <Section title="まとめて聴けるセット" en="Set" items={story.items} />
        <Section title="眠る前に" en="Sleep" items={sleep.items} />
        <Section title="写真集" en="Photobook" items={photobooks} />
        {casts.length ? (
          <section className="section" aria-labelledby="casts">
            <SectionHead id="casts" title="キャスト" en="Cast" />
            <CastShelf casts={casts} />
          </section>
        ) : null}
      </main>
    </>
  );
}

function Section({ title, en, items }: { title: string; en: string; items: Parameters<typeof Shelf>[0]["items"] }) {
  if (!items.length) return null;
  const id = `s-${title}`;
  return (
    <section className="section" aria-labelledby={id}>
      <SectionHead id={id} title={title} en={en} />
      <Shelf items={items} label={title} />
    </section>
  );
}
