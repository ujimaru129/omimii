import type { Metadata } from "next";
import { PhotobookViewer } from "../../../../src/client/Photobooks";

export const metadata: Metadata = { title: "写真集", robots: { index: false } };

/** Buyer's photobook viewer (PREMIUM, FEATURE_PHOTOBOOK_VIEWER; ADR-0018). Access is decided by the API. */
export default async function PhotobookPage({ params }: { params: Promise<{ id: string }> }) {
  return <PhotobookViewer id={(await params).id} />;
}
