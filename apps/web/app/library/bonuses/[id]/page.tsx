import { isUuid } from "@mimii/domain";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BonusViewer } from "../../../../src/client/Bonuses";
import { readDeps } from "../../../../src/deps";

// Feature flags are read per request (not at build time): an OFF feature is a 404.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "購入特典", robots: { index: false } };

/** Buyer's purchase bonuses (FEATURE_BONUS_CONTENT; ADR-0022). Access is decided by the API. */
export default async function BonusPage({ params }: { params: Promise<{ id: string }> }) {
  if (readDeps().bonusEnabled !== true) notFound();
  const id = (await params).id;
  if (!isUuid(id)) notFound();
  return <BonusViewer id={id} />;
}
