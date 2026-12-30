import { BONUS_KIND_LABEL, bonusSummary, formatDuration, jacketTone, KIND_LABEL, type ProductDetail } from "@mimii/domain";
import type { CSSProperties } from "react";
import { Art } from "../components";
import { Ja } from "./Ja";
import { ChapterList } from "./ChapterList";
import { ProductActions } from "./ProductActions";

/**
 * The product page body (W01). Rendered on the server for store products, and in the browser for a
 * card-only product the signed-in visitor owns (OwnedProduct, ADR-0040 §10).
 */
export function ProductBody({ p, gift }: { p: ProductDetail; gift: boolean }) {
  const tags = [...new Set(p.tracks.flatMap((t) => t.tags))];
  const photoSaveNote = p.fileDownload.photos ? "（写真のファイルも保存できます）" : "（オンラインで表示・保存はできません）";

  // the page-top glow (ADR-0042 §2): accent behind an image, else the work's jacketTone glow colour
  const glow = (p.artworkUrl ? { "--glow": "var(--accent)" } : { "--glow": jacketTone(p.title).glow }) as unknown as CSSProperties;
  const length = p.kind === "photobook" ? null : `合計${formatDuration(p.durationMs)}`;
  const rows: [string, string][] = [
    ["収録", [p.kind === "photobook" ? null : `${p.tracks.length}本`, p.photobook ? `${p.photobook.pageCount}ページ` : null].filter(Boolean).join("・")],
    ...(p.bonuses.length ? [["購入特典", bonusSummary(p.bonuses)] as [string, string]] : []),
    ...(gift && p.purchasable ? [["プレゼント", "贈れます"] as [string, string]] : []),
    ...(p.fileDownload.audio || p.fileDownload.photos ? [["ファイルの保存", "購入後にできます"] as [string, string]] : []),
  ];

  return (
    <>
      <div className="page-glow" style={glow} aria-hidden="true" />
      <section className="hero product-hero">
        <div className="hero-in">
          <div className={`hero-art${p.kind === "photobook" ? " tall" : ""}`}><Art src={p.artworkUrl} alt={p.kind === "photobook" ? `${p.title}の表紙（見本の写真）` : `${p.title}のジャケット`} seed={p.title} kind={p.kind} /></div>
          <div className="hero-meta">
            {/* the kind once, in Japanese (W19) */}
            <h1><Ja>{p.title}</Ja></h1>
            <a className="cast-name" href={`/casts/${p.cast.slug}`}>{p.cast.name}</a>
            <p className="meta-line">
              <span>{KIND_LABEL[p.kind]}</span>
              {p.photobook ? <><span className="dot" /><span>{`${p.photobook.pageCount}ページ`}</span></> : null}
              {length ? <><span className="dot" /><span>{`${p.tracks.length}本`}</span><span className="dot" /><span>{length}</span></> : null}
            </p>
            {/* W18: preview, price and purchase sit with the title (no gap across the page on PC) */}
            <ProductActions
              product={{ id: p.id, slug: p.slug, title: p.title, kind: p.kind, previewUrl: p.previewUrl, purchasable: p.purchasable, price: p.webPrice?.amount ?? null, trackIds: p.tracks.map((t) => t.id) }}
              gift={gift}
            />
            <div className="product-info stack">
              {p.description ? <p className="desc"><Ja>{p.description}</Ja></p> : null}
              <dl className="kv-panel glass">
                {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
              </dl>
              {tags.length ? <ul className="chips" aria-label="タグ">{tags.map((t) => <li key={t}>{t}</li>)}</ul> : null}
            </div>
          </div>
        </div>
      </section>

      <div className="body-wash">
        <main className="wrap" style={{ paddingTop: 32 }}>
          {p.photobook ? (
            <section className="section" aria-labelledby="photobook">
              <h2 id="photobook">写真集</h2>
              <p className="sub">{p.kind === "photobook"
                ? `デジタル写真集（${p.photobook.pageCount}ページ）です。音声は含まれません。購入後はライブラリで閲覧できます${photoSaveNote}。`
                : `デジタル写真集（${p.photobook.pageCount}ページ）と、下の音声がセットになっています。購入後はライブラリで閲覧できます${photoSaveNote}。`}</p>
              {p.photobook.samples.length ? (
                <ul className="photo-samples" aria-label={`見本 ${p.photobook.samples.length}枚`}>
                  {p.photobook.samples.map((s) => (
                    <li key={s.url}>
                      <img src={s.url} alt={s.alt} width={s.width} height={s.height} loading="lazy" decoding="async" />
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="sub">見本は購入前に確認いただくための一部です。写真の無断転載・複製・AI 学習への利用は禁止されています。</p>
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

          {/* W21: a single (one track) has no track table: the title, length and tags above say it all */}
          {p.kind === "photobook" || (p.kind === "short" && p.tracks.length === 1) ? null : <section className="section" aria-labelledby="tracks">
            <h2 id="tracks">{p.photobook ? "収録音声" : "収録内容"}</h2>
            <div className="track-panel glass">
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
            {p.kind === "story" ? <p className="sub">セットの収録内容は発売時に確定し、後から変わりません。シングルをお持ちの場合も差額の精算はありません。</p> : null}
          </section>}

          {p.tracks.some((t) => t.chapters) ? (
            <section className="section" aria-labelledby="breakdown" style={{ maxWidth: 720 }}>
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
        </main>
      </div>
    </>
  );
}
