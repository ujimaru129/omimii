import { isUuid } from "@mimii/domain";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PhotobookViewer } from "../../../../src/client/Photobooks";
import { readDeps } from "../../../../src/deps";

// Feature flags are read per request (not at build time): an OFF feature is a 404.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "写真集", robots: { index: false } };

/** Buyer's photobook viewer (PREMIUM, FEATURE_PHOTOBOOK_VIEWER; ADR-0018). Access is decided by the API. */
export default async function PhotobookPage({ params }: { params: Promise<{ id: string }> }) {
  if (readDeps().photobookEnabled !== true) notFound();
  const id = (await params).id;
  if (!isUuid(id)) notFound();
  return <PhotobookViewer id={id} />;
}
