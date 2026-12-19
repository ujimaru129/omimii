import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { GiftList } from "../../src/client/GiftSent";
import { readDeps } from "../../src/deps";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "送ったプレゼント", robots: { index: false } };

export default function GiftsPage() {
  if (readDeps().giftsEnabled !== true) notFound();
  return (
    <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
      <h1 className="page-title">送ったプレゼント</h1>
      <GiftList />
    </main>
  );
}
