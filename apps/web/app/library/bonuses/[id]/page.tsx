import type { Metadata } from "next";
import { BonusViewer } from "../../../../src/client/Bonuses";

export const metadata: Metadata = { title: "購入特典", robots: { index: false } };

/** Buyer's purchase bonuses (FEATURE_BONUS_CONTENT; ADR-0022). Access is decided by the API. */
export default async function BonusPage({ params }: { params: Promise<{ id: string }> }) {
  return <BonusViewer id={(await params).id} />;
}
