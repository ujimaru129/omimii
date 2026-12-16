import type { Metadata } from "next";
import { ShopOrderDetail } from "../../../../src/client/ShopOrderView";

export const metadata: Metadata = { title: "ご注文の確認", robots: { index: false } };

export default async function ShopOrderPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <main className="wrap narrow" style={{ paddingTop: 48 }}>
      <ShopOrderDetail orderId={(await params).id} />
    </main>
  );
}
