import { featureFlagsFromEnv } from "@mimii/domain";
import { loadCast } from "@mimii/server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Ja } from "../../../src/client/Ja";
import { Icon } from "../../../src/icons";
import { Art, SectionHead, Shelf } from "../../../src/components";
import { readDeps } from "../../../src/deps";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };
const load = cache((slug: string) => {
  const { db, previewBaseUrl } = readDeps();
  return loadCast(db, slug, null, { premium: featureFlagsFromEnv(process.env).photobookViewer, sampleBaseUrl: previewBaseUrl });
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const c = await load((await params).slug);
  if (!c) return { title: "キャストが見つかりません", robots: { index: false } };
  return {
    title: c.name,
    description: c.bio ?? `${c.name}の音声作品一覧`,
    alternates: { canonical: `/casts/${c.slug}` },
    openGraph: { title: c.name, ...(c.imageUrl ? { images: [c.imageUrl] } : {}) },
  };
}

/**
 * Cast page (share target of C01, ADR-0048 §5): the photo the full width of a phone (square), the name,
 * the number of works and the profile, then the works as shelves: 音声 and 写真集 (upright covers).
 * On a PC the photo and the name sit side by side. Only on-sale works are listed.
 */
export default async function CastPage({ params }: Props) {
  const c = await load((await params).slug);
  if (!c) notFound();
  const voice = c.products.filter((p) => p.kind !== "photobook" && p.kind !== "premium");
  const photo = c.products.filter((p) => p.kind === "photobook" || p.kind === "premium");
  return (
    <div className="cast-page">
      <div className="cast-top">
        <div className="cast-photo"><Art src={c.imageUrl} alt={`${c.name}の写真`} seed={c.name} round /></div>
        <a className="over-btn cast-back" href="/" aria-label="Home に戻る"><Icon name="left" size={22} /></a>
        <div className="cast-info">
          <div>
            <h1><Ja>{c.name}</Ja></h1>
            <p className="count">{`作品 ${c.products.length}`}</p>
          </div>
          {c.bio ? <p className="cast-bio"><Ja>{c.bio}</Ja></p> : null}
        </div>
      </div>
      <main className="wrap cast-works">
        {!c.products.length ? <p className="sub">公開中の作品はまだありません。</p> : null}
        {voice.length ? (
          <section className="section" aria-labelledby="works-voice">
            <SectionHead id="works-voice" title="音声" />
            <Shelf items={voice} label="音声" />
          </section>
        ) : null}
        {photo.length ? (
          <section className="section" aria-labelledby="works-photo">
            <SectionHead id="works-photo" title="写真集" />
            <Shelf items={photo} label="写真集" tall />
          </section>
        ) : null}
      </main>
    </div>
  );
}
