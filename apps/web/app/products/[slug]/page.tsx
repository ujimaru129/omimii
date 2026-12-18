import { BONUS_KIND_LABEL, bonusSummary, formatDuration, itemLengthLabel, KIND_LABEL, KIND_LABEL_EN } from "@mimii/domain";
import { loadProduct } from "@mimii/server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ChapterList } from "../../../src/client/ChapterList";
import { ProductActions } from "../../../src/client/ProductActions";
import { Art } from "../../../src/components";
import { readDeps } from "../../../src/deps";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };
const load = cache((slug: string) => loadProduct(readDeps(), slug, null));

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const p = await load((await params).slug);
  if (!p) return { title: "作品が見つかりません", robots: { index: false } };
  const description = p.description ?? (p.kind === "photobook" && p.photobook
    ? `${p.cast.name}のデジタル写真集（写真${p.photobook.photoCount}枚）。見本の写真があります。`
    : p.photobook
    ? `${p.cast.name}の${KIND_LABEL[p.kind]}（写真${p.photobook.photoCount}枚・音声${p.tracks.length}本・合計${formatDuration(p.durationMs)}）。見本の写真と試聴があります。`
    : `${p.cast.name}の${KIND_LABEL[p.kind]}音声作品（${p.tracks.length}本・合計${formatDuration(p.durationMs)}）。無料で試聴できます。`);
  return {
    title: `${p.title}（${p.cast.name}）`,
    description,
    alternates: { canonical: `/products/${p.slug}` },
    openGraph: { title: p.title, description, type: "website", ...(p.artworkUrl ? { images: [p.artworkUrl] } : {}) },
  };
}

/**
 * W01 Web商品: SEO page with preview, price and track list. The preview is the independent short
 * file. Purchase goes to the confirmation page (/purchase/:slug) and then Stripe Checkout.
 */
export default async function ProductPage({ params }: Props) {
  const p = await load((await params).slug);
  if (!p) notFound();
  const tags = [...new Set(p.tracks.flatMap((t) => t.tags))];
  const photoSaveNote = p.fileDownload.photos ? "（写真のファイルも保存できます）" : "（オンラインで表示・保存はできません）";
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
    <div>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }} />
      <section className="hero">
        <div className="hero-in">
          <div className="hero-art"><Art src={p.artworkUrl} alt={p.kind === "photobook" ? `${p.title}の表紙（見本の写真）` : `${p.title}のジャケット`} seed={p.title} label={KIND_LABEL_EN[p.kind]} caption={p.cast.name} meta={itemLengthLabel({ kind: p.kind, durationMs: p.durationMs, photoCount: p.photobook?.photoCount })} /></div>
          <div className="hero-meta">
            <p className="eyebrow"><span className="en red" aria-hidden="true">{KIND_LABEL_EN[p.kind]}</span><span>{KIND_LABEL[p.kind]}</span></p>
            <h1>{p.title}</h1>
            <p className="meta-line">
              <a href={`/casts/${p.cast.slug}`}>{p.cast.name}</a>
              <span className="dot" />
              {p.photobook ? <span>{`写真${p.photobook.photoCount}枚`}</span> : null}
              {p.kind === "photobook" ? null : (
                <>
                  {p.photobook ? <span className="dot" /> : null}
                  <span>{`${p.tracks.length}本`}</span>
                  <span className="dot" />
                  <span>{`合計${formatDuration(p.durationMs)}`}</span>
                </>
              )}
            </p>
          </div>
        </div>
      </section>

      <div className="body-wash">
        <ProductActions
          product={{ id: p.id, slug: p.slug, title: p.title, kind: p.kind, previewUrl: p.previewUrl, purchasable: p.purchasable, price: p.webPrice?.amount ?? null, trackIds: p.tracks.map((t) => t.id) }}
          gift={readDeps().giftsEnabled === true}
        />
        <main className="wrap" style={{ paddingTop: 24 }}>
          {p.description || tags.length ? (
            <section className="section" style={{ maxWidth: 720 }}>
              {p.description ? <p style={{ color: "var(--sub)", fontSize: 16 }}>{p.description}</p> : null}
              {tags.length ? <ul className="chips" aria-label="タグ">{tags.map((t) => <li key={t}>{`#${t}`}</li>)}</ul> : null}
            </section>
          ) : null}

          {p.photobook ? (
            <section className="section" aria-labelledby="photobook">
              <h2 id="photobook">写真集</h2>
              <p className="sub">{p.kind === "photobook"
                ? `デジタル写真集（${p.photobook.photoCount}枚）です。音声は含まれません。購入後はライブラリで閲覧できます${photoSaveNote}。`
                : `デジタル写真集 ${p.photobook.photoCount}枚と、下の音声がセットになっています。購入後はライブラリで閲覧できます${photoSaveNote}。`}</p>
              {p.photobook.samples.length ? (
                <ul className="photo-samples" aria-label={`見本 ${p.photobook.samples.length}枚`}>
                  {p.photobook.samples.map((s) => (
                    <li key={s.url}>
                      <img src={s.url} alt={s.alt} width={s.width} height={s.height} loading="lazy" decoding="async" />
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="sub" style={{ fontSize: 12 }}>見本は購入前に確認いただくための一部です。写真の無断転載・複製・AI 学習への利用は禁止されています。</p>
            </section>
          ) : null}

          {p.bonuses.length ? (
            <section className="section" aria-labelledby="bonuses" style={{ maxWidth: 720 }}>
              <h2 id="bonuses">購入特典</h2>
              <p className="sub">{`この作品を購入した方全員に、次の特典がつきます（${bonusSummary(p.bonuses)}）。壁紙は端末に保存できます。ボイス・動画はアプリとこのサイトでの再生のみです。`}</p>
              <ul className="bonus-teasers">
                {p.bonuses.map((b, i) => <li key={i}><span className="chip">{BONUS_KIND_LABEL[b.kind]}</span><span>{b.title}</span></li>)}
              </ul>
              <a className="btn ghost small" href={`/library/bonuses/${p.id}`}>購入済みの方：特典を開く</a>
            </section>
          ) : null}

          {p.fileDownload.audio || p.fileDownload.photos ? (
            <section className="section" aria-labelledby="file-download" style={{ maxWidth: 720 }}>
              <h2 id="file-download">ファイルの保存</h2>
              <p className="sub">{`この作品は、購入後にこのサイトのライブラリから${[p.fileDownload.audio ? "音声（AAC）" : null, p.fileDownload.photos ? "写真" : null].filter(Boolean).join("と")}のファイルを保存できます（アプリ・Web のどちらで購入した場合も）。${p.fileDownload.photos ? "写真には購入者ごとの識別情報が含まれます。" : ""}`}</p>
              <a className="btn ghost small" href={`/library/files/${p.id}`}>購入済みの方：ファイルを保存する</a>
            </section>
          ) : null}

          {p.kind === "photobook" ? null : <section className="section" aria-labelledby="tracks">
            <h2 id="tracks">{p.photobook ? "収録音声" : "収録内容"}</h2>
            <div>
              <div className="track-head" aria-hidden="true"><span style={{ textAlign: "right" }}>#</span><span>タイトル</span><span /><span>時間</span></div>
              <ol className="tracks">
                {p.tracks.map((t) => (
                  <li key={t.id} className="track">
                    <span className="n">{t.position}</span>
                    <span className="ti"><b>{t.title}</b><span className="sub">{t.tags.map((x) => `#${x}`).join(" ")}</span></span>
                    <span />
                    <span className="d">{formatDuration(t.durationMs)}</span>
                  </li>
                ))}
              </ol>
            </div>
            {p.kind === "story" ? <p className="sub">セットの収録内容は発売時に確定し、後から変わりません。単品をお持ちの場合も差額の精算はありません。</p> : null}
          </section>}

          {p.tracks.some((t) => t.chapters) ? (
            <section className="section" aria-labelledby="breakdown" style={{ maxWidth: 720 }}>
              <h2 id="breakdown">内訳</h2>
              {p.tracks.map((t) => (t.chapters ? (
                <div key={t.id}>
                  {p.tracks.length > 1 ? <h3 style={{ fontSize: 15, margin: "12px 0 4px" }}>{t.title}</h3> : null}
                  <ChapterList chapters={t.chapters} durationMs={t.durationMs} />
                </div>
              ) : null))}
              {p.kind === "sleep" ? <p className="sub">購入後はプレイヤーでチャプターごとに頭出しできます。スリープタイマー（15〜90 分・曲の終わり）と組み合わせて使えます。</p> : null}
            </section>
          ) : null}
        </main>
      </div>
    </div>
  );
}
