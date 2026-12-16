import type { Metadata } from "next";
import { ShopPrizes } from "../../../src/client/ShopPrizes";

export const metadata: Metadata = { title: "当たったデジタル景品", robots: { index: false } };

export default function ShopPrizesPage() {
  return (
    <main className="wrap" style={{ paddingTop: 48 }}>
      <ShopPrizes />
    </main>
  );
}
