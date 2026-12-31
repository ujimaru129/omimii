import { formatYen } from "@mimii/domain";
import { loadShopItems, shopEnabled, WEB_CLIENT } from "@mimii/server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Ja } from "../../src/client/Ja";
import { EmptyState, Tag } from "../../src/client/ui";
import { Art, SectionHead } from "../../src/components";
import { readDeps } from "../../src/deps";
import { SHOP_STATUS_LABEL } from "../../src/shop";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ショップ（グッズ・くじ）", alternates: { canonical: "/shop" } };

/** Goods and box lotteries (ADR-0031). 404 while FEATURE_SHOP_GOODS / FEATURE_SHOP_LOTTERY are off. */
export default async function ShopPage() {
  const deps = readDeps();
  if (!shopEnabled(deps)) notFound();
  const items = await loadShopItems(deps, WEB_CLIENT);
  const lotteries = items.filter((i) => i.kind === "lottery");
  const goods = items.filter((i) => i.kind === "goods");
  return (
    <main className="wrap shop-top">
      {/* browsing page top: the heading; ご注文の確認 is its own link (W29) */}
      <section className="section">
        <div className="title-row">
          <h1 className="screen-title">Shop</h1>
          <a className="head-link" href="/shop/orders">ご注文の確認</a>
        </div>
        <p className="sub"><Ja>キャストのグッズと、ハズレなしのオンラインくじ。</Ja></p>
      </section>
      {[{ id: "shop-lottery", label: "オンラインくじ", list: lotteries }, { id: "shop-goods", label: "グッズ", list: goods }].map((g) => g.list.length ? (
        <section key={g.id} className="section" aria-labelledby={g.id}>
          <SectionHead id={g.id} title={g.label} />
          <ul className="grid">
            {g.list.map((i) => (
              <li key={i.id}>
                <a className="tile" href={`/shop/${i.slug}`}>
                  <Art src={i.imageUrl} alt="" seed={i.title} />
                  <span className="t"><Ja>{i.title}</Ja></span>
                  <span className="s">{`${formatYen(i.priceJpy)}${i.kind === "lottery" ? "／1回" : ""}`}</span>
                  {i.status === "on_sale" ? null : <Tag>{SHOP_STATUS_LABEL[i.status]}</Tag>}
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null)}
      {items.length === 0 ? <EmptyState text="販売中の商品はまだありません。" href="/" action="作品を見る" /> : null}
    </main>
  );
}
