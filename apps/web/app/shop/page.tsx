import { formatYen } from "@mimii/domain";
import { loadShopItems, shopEnabled, WEB_CLIENT } from "@mimii/server";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Art } from "../../src/components";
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
    <main className="wrap" style={{ paddingTop: 40 }}>
      <section className="section">
        <p className="eyebrow">SHOP</p>
        <h1 style={{ fontSize: 34 }}>ショップ</h1>
        <p className="sub">キャストのグッズと、ハズレなしのオンラインくじ。<a href="/shop/orders" style={{ textDecoration: "underline" }}>ご注文の確認</a></p>
      </section>
      {[{ label: "オンラインくじ", list: lotteries }, { label: "グッズ", list: goods }].map((g) => g.list.length ? (
        <section key={g.label} className="section" aria-label={g.label}>
          <h2>{g.label}</h2>
          <ul className="grid">
            {g.list.map((i) => (
              <li key={i.id}>
                <a className="tile" href={`/shop/${i.slug}`}>
                  <Art src={i.imageUrl} alt="" seed={i.title} label={i.kind === "lottery" ? "Lottery" : "Goods"} />
                  <span className="t">{i.title}</span>
                  <span className="s">{`${formatYen(i.priceJpy)}${i.kind === "lottery" ? "／1回" : ""}・${SHOP_STATUS_LABEL[i.status]}`}</span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      ) : null)}
      {items.length === 0 ? <p className="sub">販売中の商品はまだありません。</p> : null}
    </main>
  );
}
