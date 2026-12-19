import { isUuid } from "@mimii/domain";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ShopOrderDetail } from "../../../../src/client/ShopOrderView";
import { readDeps } from "../../../../src/deps";

// Feature flags are read per request (not at build time): an OFF feature is a 404.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ご注文の確認", robots: { index: false } };

export default async function ShopOrderPage({ params }: { params: Promise<{ id: string }> }) {
  if (readDeps().shopGoodsEnabled !== true && readDeps().shopLotteryEnabled !== true) notFound();
  const id = (await params).id;
  if (!isUuid(id)) notFound();
  return (
    <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
      <ShopOrderDetail orderId={id} />
    </main>
  );
}
