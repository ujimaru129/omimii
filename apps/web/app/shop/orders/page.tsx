import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ShopOrderList } from "../../../src/client/ShopOrderView";
import { readDeps } from "../../../src/deps";

// Feature flags are read per request (not at build time): an OFF feature is a 404.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ショップのご注文", robots: { index: false } };

export default function ShopOrdersPage() {
  if (readDeps().shopGoodsEnabled !== true && readDeps().shopLotteryEnabled !== true) notFound();
  return (
    <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
      <ShopOrderList />
    </main>
  );
}
