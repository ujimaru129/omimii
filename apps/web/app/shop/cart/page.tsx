import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ShopCartView } from "../../../src/client/ShopCartView";
import { readDeps } from "../../../src/deps";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "カート", robots: { index: false } };

/** Goods cart (B41). 404 while FEATURE_SHOP_GOODS is off. */
export default function ShopCartPage() {
  if (readDeps().shopGoodsEnabled !== true) notFound();
  return (
    <main className="wrap proc" style={{ maxWidth: 760, paddingTop: 48 }}>
      <h1 className="page-title">カート</h1>
      <ShopCartView />
    </main>
  );
}
