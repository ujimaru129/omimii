import { brandFromEnv } from "@mimii/domain";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { GiftSentView } from "../../../src/client/GiftSent";
import { readDeps } from "../../../src/deps";

export const dynamic = "force-dynamic";
// The page shows the gift link: no referrer to anything it links to.
export const metadata: Metadata = { title: "プレゼント", robots: { index: false }, referrer: "no-referrer" };

/** After Stripe (success_url) and from the list: the link and how to send it. */
export default async function GiftSentPage({ params }: { params: Promise<{ id: string }> }) {
  if (readDeps().giftsEnabled !== true) notFound();
  return (
    <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
      <GiftSentView orderId={(await params).id} brandName={brandFromEnv(process.env).name} />
    </main>
  );
}
