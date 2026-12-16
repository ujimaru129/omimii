import type { Metadata } from "next";
import { ShopOrderList } from "../../../src/client/ShopOrderView";

export const metadata: Metadata = { title: "ショップのご注文", robots: { index: false } };

export default function ShopOrdersPage() {
  return (
    <main className="wrap narrow" style={{ paddingTop: 48 }}>
      <ShopOrderList />
    </main>
  );
}
