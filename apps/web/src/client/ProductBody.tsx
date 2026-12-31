import { BONUS_KIND_LABEL, bonusSummary, formatDuration, KIND_LABEL, type ProductDetail } from "@mimii/domain";
import type { ReactNode } from "react";
import { artGroundCss, pageColor } from "../art-color";
import { Art } from "../components";
import { Icon } from "../icons";
import { Ja } from "./Ja";
import { ChapterList } from "./ChapterList";
import { ProductActions } from "./ProductActions";

/**
 * The product page body (W01, ADR-0048 §5): the page takes the colour of the work's artwork; the artwork
 * the full width of a phone, melting into that colour, then the title, cast and kind in the middle,
 * 「試聴する」 and 「¥550 で購入」, the description, the tracks and the facts. On a PC the artwork stays
 * on the left and the rest is on the right. `more`: the cast's other works (server only).
 * Rendered on the server for store products, and in the browser for a card-only product the signed-in
 * visitor owns (OwnedProduct, ADR-0040 §10).
 */
export function ProductBody({ p, gift, more }: { p: ProductDetail; gift: boolean; more?: ReactNode }) {
  const tags = [...new Set(p.tracks.flatMap((t) => t.tags))];
  const photoSaveNote = p.fileDownload.photos ? "（写真のファイルも保存できます）" : "（オンラインで表示・保存はできません）";
  const tall = p.kind === "photobook";
  const samples = p.photobook?.samples ?? [];
  const meta = [
    KIND_LABEL[p.kind],
    p.photobook ? `${p.photobook.pageCount}ページ` : null,
    p.kind === "photobook" ? null : p.tracks.length > 1 ? `${p.tracks.length}本` : null,
    p.kind === "photobook" ? null : formatDuration(p.durationMs),
  ].filter((x): x is string => !!x);
  const rows: [string, string][] = [
    ...(p.photobook ? [["ページ", `${p.photobook.pageCount}ページ`] as [string, string]] : []),
    ...(p.kind === "photobook" ? [] : [["収録", `音声 ${p.tracks.length}本・合計${formatDuration(p.durationMs)}`] as [string, string]]),
    ...(p.bonuses.length ? [["購入特典", bonusSummary(p.bonuses)] as [string, string]] : []),
    ...(gift && p.purchasable ? [["プレゼント", "贈れます"] as [string, string]] : []),
    ...(p.photobook ? [["端末に保存", p.fileDownload.photos ? "購入後にできます" : "できません"] as [string, string]] : []),
    ...(p.fileDownload.audio ? [["音声ファイルの保存", "購入後にできます"] as [string, string]] : []),
  ];
  const trackList = !(p.kind === "photobook" || (p.kind === "short" && p.tracks.length === 1));

  return (
    <div className="art-page">
      {/* the work's colour as the page ground (always "#RRGGBB", from the server or the jacketTone fallback) */}
      <style dangerouslySetInnerHTML={{ __html: artGroundCss(pageColor(p)) }} />
      <div className="ap-layout">
        <div className="ap-hero">
          <div className={tall ? "ap-art tall" : "ap-art"}>
            <Art src={p.artworkUrl} alt={tall ? `${p.title}の表紙（見本の写真）` : `${p.title}のジャケット`} seed={p.title} kind={p.kind} />
          </div>
          <a className="over-btn ap-back" href="/" aria-label="Home に戻る"><Icon name="left" size={22} /></a>
        </div>
        <main className="ap-main">
          <div className="ap-head">
            {/* the kind once, in Japanese (W19) */}
            <h1><Ja>{p.title}</Ja></h1>
            <a className="ap-cast" href={`/casts/${p.cast.slug}`}>{p.cast.name}</a>
            <p className="ap-meta">{meta.map((m, i) => <span key={m}>{i ? `・ ${m}` : m}</span>)}</p>
          </div>
          <div className="ap-body">
            <ProductActions
              product={{ id: p.id, slug: p.slug, title: p.title, kind: p.kind, previewUrl: p.previewUrl, purchasable: p.purchasable, price: p.webPrice?.amount ?? null, trackIds: p.tracks.map((t) => t.id) }}
              gift={gift}
              samplesHref={samples.length ? "#samples" : null}
            />
            {p.description ? <p className="ap-desc"><Ja>{p.description}</Ja></p> : null}

            {p.photobook ? (
              <section className="ap-section" aria-labelledby="samples">
                <h2 id="samples">サンプル</h2>
                {samples.length ? (
                  <ul className="ap-samples" aria-label={`見本 ${samples.length}枚`}>
                    {samples.map((s) => (
                      <li key={s.url}>
                        <img src={s.url} alt={s.alt} width={s.width} height={s.height} loading="lazy" decoding="async" />
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p className="sub">{p.kind === "photobook"
                  ? `デジタル写真集（${p.photobook.pageCount}ページ）です。音声は含まれません。購入後はライブラリで閲覧できます${photoSaveNote}。`
                  : `デジタル写真集（${p.photobook.pageCount}ページ）と、下の音声がセットになっています。購入後はライブラリで閲覧できます${photoSaveNote}。`}</p>
                <p className="sub">見本は購入前に確認いただくための一部です。写真の無断転載・複製・AI 学習への利用は禁止されています。</p>
              </section>
            ) : null}

            {/* W21: a single (one track) has no track list: the title, length and tags above say it all */}
            {trackList ? (
              <section className="ap-section" aria-labelledby="tracks">
                <h2 id="tracks">{p.photobook ? "収録音声" : "収録内容"}</h2>
                <ol className="ap-tracks">
                  {p.tracks.map((t) => (
                    <li key={t.id}>
                      <span className="n">{t.position}</span>
                      <span className="ti"><span>{t.title}</span>{t.tags.length ? <span className="sub">{t.tags.map((x) => `#${x}`).join(" ")}</span> : null}</span>
                      <span className="d">{formatDuration(t.durationMs)}</span>
                    </li>
                  ))}
                </ol>
                {p.kind === "story" ? <p className="sub">セットの収録内容は発売時に確定し、後から変わりません。シングルをお持ちの場合も差額の精算はありません。</p> : null}
              </section>
            ) : null}

            <dl className="ap-rows">
              {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
            </dl>
            {tags.length && !trackList ? <ul className="chips" aria-label="タグ">{tags.map((t) => <li key={t}>{t}</li>)}</ul> : null}

            {p.bonuses.length ? (
              <section className="ap-section" aria-labelledby="bonuses">
                <h2 id="bonuses">購入特典</h2>
                <p className="sub">{`この作品を購入した方全員に、次の特典がつきます（${bonusSummary(p.bonuses)}）。壁紙は端末に保存できます。ボイス・動画はアプリとこのサイトでの再生のみです。`}</p>
                <ul className="bonus-teasers">
                  {p.bonuses.map((b, i) => <li key={i}><span className="chip">{BONUS_KIND_LABEL[b.kind]}</span><span>{b.title}</span></li>)}
                </ul>
                <a className="btn ghost small" href={`/library/bonuses/${p.id}`}>購入済みの方：特典を開く</a>
              </section>
            ) : null}

            {p.fileDownload.audio || p.fileDownload.photos ? (
              <section className="ap-section" aria-labelledby="file-download">
                <h2 id="file-download">ファイルの保存</h2>
                <p className="sub">{`この作品は、購入後にこのサイトのライブラリから${[p.fileDownload.audio ? "音声（AAC）" : null, p.fileDownload.photos ? "写真" : null].filter(Boolean).join("と")}のファイルを保存できます（アプリ・Web のどちらで購入した場合も）。${p.fileDownload.photos ? "写真には購入者ごとの識別情報が含まれます。" : ""}`}</p>
                <a className="btn ghost small" href={`/library/files/${p.id}`}>購入済みの方：ファイルを保存する</a>
              </section>
            ) : null}

            {p.tracks.some((t) => t.chapters) ? (
              <section className="ap-section" aria-labelledby="breakdown">
                <h2 id="breakdown">内訳</h2>
                {p.tracks.map((t) => (t.chapters ? (
                  <div key={t.id}>
                    {p.tracks.length > 1 ? <h3 style={{ fontSize: 14, margin: "12px 0 4px" }}>{t.title}</h3> : null}
                    <ChapterList chapters={t.chapters} durationMs={t.durationMs} />
                  </div>
                ) : null))}
                {p.kind === "sleep" ? <p className="sub">購入後はプレイヤーでチャプターごとに頭出しできます。スリープタイマー（15〜90分・曲の終わり）と組み合わせて使えます。</p> : null}
              </section>
            ) : null}
          </div>
        </main>
      </div>
      {more ? <div className="ap-more">{more}</div> : null}
    </div>
  );
}
