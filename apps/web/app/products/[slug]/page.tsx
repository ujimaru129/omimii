import { formatDuration, formatYen, KIND_LABEL } from "@mimii/domain";
import { loadProduct } from "@mimii/server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { Art } from "../../../src/components";
import { readDeps } from "../../../src/deps";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };
const load = cache((slug: string) => loadProduct(readDeps(), slug, null));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const p = await load((await params).slug);
  if (!p) return { title: "作品が見つかりません", robots: { index: false } };
  const description = p.description ?? `${p.cast.name}の${KIND_LABEL[p.kind]}音声作品（${p.tracks.length}本・合計${formatDuration(p.durationMs)}）。無料で試聴できます。`;
  return {
    title: `${p.title}（${p.cast.name}）`,
    description,
    alternates: { canonical: `/products/${p.slug}` },
    openGraph: { title: p.title, description, type: "website", ...(p.artworkUrl ? { images: [p.artworkUrl] } : {}) },
  };
}

/**
 * W01 Web商品: SEO page with preview, price and track list. The preview is the independent short
 * file. Buying on the web needs login + Stripe Checkout (sprint 4), so the CTA is disabled and says so.
 */
export default async function ProductPage({ params }: Props) {
  const p = await load((await params).slug);
  if (!p) notFound();
  const tags = [...new Set(p.tracks.flatMap((t) => t.tags))];
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.title,
    ...(p.artworkUrl ? { image: p.artworkUrl } : {}),
    ...(p.description ? { description: p.description } : {}),
    brand: { "@type": "Person", name: p.cast.name },
    ...(p.webPrice && p.purchasable
      ? { offers: { "@type": "Offer", price: p.webPrice.amount, priceCurrency: "JPY", availability: "https://schema.org/InStock" } }
      : {}),
  };

  return (
    <main className="wrap">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <article className="product">
        <Art src={p.artworkUrl} alt={`${p.title}のジャケット`} />
        <div style={{ display: "grid", gap: 16 }}>
          <h1>{p.title}</h1>
          <a href={`/casts/${p.cast.slug}`} style={{ color: "var(--accent)" }}>{p.cast.name}</a>
          <p className="sub" style={{ margin: 0 }}>{`${KIND_LABEL[p.kind]}・${p.tracks.length}本・合計${formatDuration(p.durationMs)}`}</p>
          {tags.length ? <ul className="tags" aria-label="タグ">{tags.map((t) => <li key={t}>{`#${t}`}</li>)}</ul> : null}
          {p.description ? <p style={{ margin: 0 }}>{p.description}</p> : null}

          {p.previewUrl ? (
            <div className="card">
              <span>無料試聴</span>
              <audio controls preload="none" src={p.previewUrl} aria-label={`${p.title}の試聴`} style={{ width: "100%" }} />
            </div>
          ) : null}

          <div className="card">
            {p.webPrice ? (
              <p style={{ margin: 0 }}>
                <span className="price">{formatYen(p.webPrice.amount)}</span> <span className="sub">（税込）</span>
              </p>
            ) : null}
            {p.purchasable ? (
              <>
                <span className="btn" role="button" aria-disabled="true">購入（準備中）</span>
                <span className="sub">Web での購入（ログイン・Stripe 決済）は準備中です。購入した作品はアプリと同じアカウントで再生できるようになります。</span>
              </>
            ) : (
              <span className="btn" role="button" aria-disabled="true">現在販売していません</span>
            )}
            {p.kind === "story" ? <span className="sub">セットの収録内容は発売時に確定し、後から変わりません。単品をお持ちの場合も差額の精算はありません。</span> : null}
          </div>

          <section className="card" aria-labelledby="tracks">
            <h2 id="tracks" style={{ fontSize: 16 }}>収録内容</h2>
            <ol className="tracks">
              {p.tracks.map((t) => (
                <li key={t.id}>
                  <span className="sub">{t.position}</span>
                  <span>{t.title}</span>
                  <span className="sub">{formatDuration(t.durationMs)}</span>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </article>
    </main>
  );
}
