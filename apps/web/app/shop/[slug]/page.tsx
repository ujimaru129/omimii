import { formatOdds, formatYen, lotteryOdds } from "@mimii/domain";
import { loadShopItems, shopEnabled, WEB_CLIENT } from "@mimii/server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { ShopBuyPanel } from "../../../src/client/ShopBuyPanel";
import { Art, tintVars } from "../../../src/components";
import { readDeps } from "../../../src/deps";
import { SHOP_STATUS_LABEL } from "../../../src/shop";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ slug: string }> };

const load = cache(async (slug: string) => {
  const deps = readDeps();
  if (!shopEnabled(deps)) return null;
  return (await loadShopItems(deps, WEB_CLIENT, slug))[0] ?? null;
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const i = await load((await params).slug);
  if (!i) return { title: "商品が見つかりません", robots: { index: false } };
  return { title: i.title, description: i.description.slice(0, 120) || i.title, alternates: { canonical: `/shop/${i.slug}` } };
}

/**
 * Goods / lottery page. Lotteries show every prize with what is left: the odds of the next draw are
 * exactly those counts (the server draws from what is left, ADR-0031).
 */
export default async function ShopItemPage({ params }: Props) {
  const i = await load((await params).slug);
  if (!i) notFound();
  const odds = lotteryOdds(i.prizes);
  const physical = i.kind === "goods" || i.lotteryMode === "physical";
  return (
    <div style={tintVars(i.title)}>
      <section className="hero">
        <div className="hero-in">
          <div className="hero-art"><Art src={i.imageUrl} alt={`${i.title}の画像`} seed={i.title} className="shadow" /></div>
          <div className="hero-meta">
            <p className="eyebrow">{i.kind === "lottery" ? (i.lotteryMode === "digital" ? "オンラインくじ（デジタル景品）" : "オンラインくじ") : "グッズ"}</p>
            <h1>{i.title}</h1>
            <p className="meta-line">
              {i.cast ? <><a href={`/casts/${i.cast.slug}`}>{i.cast.name}</a><span className="dot" /></> : null}
              <span>{`${formatYen(i.priceJpy)}（税込）${i.kind === "lottery" ? "／1回" : ""}`}</span>
              <span className="dot" />
              <span>{SHOP_STATUS_LABEL[i.status]}</span>
            </p>
          </div>
        </div>
      </section>
      <div className="body-wash">
        <main className="wrap" style={{ paddingTop: 24 }}>
          <ShopBuyPanel item={{ id: i.id, slug: i.slug, title: i.title, kind: i.kind, lotteryMode: i.lotteryMode, priceJpy: i.priceJpy, shippingJpy: i.shippingJpy, maxPerOrder: i.maxPerOrder, stockLeft: i.stockLeft, status: i.status, shipsNote: i.shipsNote }} />

          {i.description ? <section className="section" style={{ maxWidth: 720 }}><p style={{ color: "var(--sub)", fontSize: 16, whiteSpace: "pre-wrap" }}>{i.description}</p></section> : null}

          {i.kind === "lottery" ? (
            <section className="section" aria-labelledby="prizes" style={{ maxWidth: 760 }}>
              <h2 id="prizes">景品と残り</h2>
              <p className="sub">{`ハズレはありません。1回ごとに、下の景品のどれか1つが必ず当たります。確率は残りの数のとおりです（いま残り${i.prizes.reduce((s, p) => s + p.quantityLeft, 0)}個）。`}</p>
              <div className="prize-wrap"><table className="prize-table">
                <thead><tr><th scope="col">賞</th><th scope="col">景品</th><th scope="col">残り／総数</th><th scope="col">次の1回で当たる確率</th></tr></thead>
                <tbody>
                  {i.prizes.map((p) => (
                    <tr key={p.id} aria-disabled={p.quantityLeft === 0 || undefined}>
                      <th scope="row">{p.rankLabel}</th>
                      <td>
                        <span className="prize-cell">
                          {p.imageUrl ? <img src={p.imageUrl} alt="" width={48} height={48} loading="lazy" /> : null}
                          <span><b>{p.title}</b>{p.digital ? <span className="sub">{` デジタル（${p.digitalKind === "wallpaper" ? "壁紙" : p.digitalKind === "video" ? "動画" : "ボイス"}）`}</span> : null}{p.description ? <span className="sub" style={{ display: "block" }}>{p.description}</span> : null}</span>
                        </span>
                      </td>
                      <td>{`${p.quantityLeft}／${p.quantityTotal}`}</td>
                      <td>{formatOdds(odds.get(p.id) ?? 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
              {i.notes ? <p className="note" style={{ whiteSpace: "pre-wrap" }}>{i.notes}</p> : null}
              <p className="sub" style={{ fontSize: 12 }}>景品の組み合わせによる特典（いわゆるコンプリート特典）はありません。購入手続き中の分も箱の中に数えています（お支払いがなければ戻ります）。</p>
            </section>
          ) : null}

          <section className="section" aria-labelledby="terms" style={{ maxWidth: 720 }}>
            <h2 id="terms">お届けと返品</h2>
            <dl className="kv">
              {physical ? <><dt>送料</dt><dd>{`${formatYen(i.shippingJpy)}（1回のご注文ごと・税込）`}</dd></> : null}
              {physical ? <><dt>発送</dt><dd>{i.shipsNote || "ご注文から2週間以内に発送します"}</dd></> : null}
              {physical ? <><dt>お届け先</dt><dd>日本国内のみ。住所は Stripe の決済画面で入力します。</dd></> : null}
              {!physical ? <><dt>お渡し</dt><dd>お支払いの確認後すぐ。ショップの「当たった景品」で、アプリとこのサイトで開けます。</dd></> : null}
              <dt>返品・キャンセル</dt><dd>{physical
                ? "お客様のご都合による返品・交換はお受けしていません。届いた商品に破損・不良・誤配送があった場合は、到着から7日以内にお問い合わせください。交換または返金します。"
                : "デジタル景品のため、お支払い後の返品・キャンセルはお受けしていません。表示と異なる場合や不具合はお問い合わせください。"}</dd>
            </dl>
            <p className="sub"><a href="/legal/tokushoho" style={{ textDecoration: "underline" }}>特定商取引法に基づく表記</a></p>
          </section>
        </main>
      </div>
    </div>
  );
}
