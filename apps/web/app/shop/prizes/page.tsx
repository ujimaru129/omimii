import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ShopPrizes } from "../../../src/client/ShopPrizes";
import { readDeps } from "../../../src/deps";

// Feature flags are read per request (not at build time): an OFF feature is a 404.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "当たったデジタル景品", robots: { index: false } };

export default function ShopPrizesPage() {
  if (readDeps().shopLotteryEnabled !== true || readDeps().bonusEnabled !== true) notFound();
  return (
    <main className="wrap" style={{ paddingTop: 48 }}>
      <ShopPrizes />
    </main>
  );
}
