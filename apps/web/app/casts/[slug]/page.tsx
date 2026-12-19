import { featureFlagsFromEnv } from "@mimii/domain";
import { loadCast } from "@mimii/server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Ja } from "../../../src/client/Ja";
import { Art, ProductGrid, SectionHead } from "../../../src/components";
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

/** Cast page (share target of C01). Only on-sale works are listed. */
export default async function CastPage({ params }: Props) {
  const c = await load((await params).slug);
  if (!c) notFound();
  return (
    <div>
      <div className="page-glow" aria-hidden="true" />
      <section className="hero">
        <div className="hero-in">
          <div className="hero-art round-art"><Art src={c.imageUrl} alt={`${c.name}の写真`} seed={c.name} round /></div>
          <div className="hero-meta">
            <h1><Ja>{c.name}</Ja></h1>
            <p className="meta-line"><span>キャスト</span><span className="dot" /><span>{`${c.products.length}作品`}</span></p>
          </div>
        </div>
      </section>
      <div className="body-wash">
        <main className="wrap" style={{ paddingTop: 24 }}>
          {c.bio ? <p className="desc" style={{ maxWidth: 720 }}><Ja>{c.bio}</Ja></p> : null}
          <section className="section" aria-labelledby="works">
            <SectionHead id="works" title="作品" />
            <ProductGrid items={c.products} />
          </section>
        </main>
      </div>
    </div>
  );
}
