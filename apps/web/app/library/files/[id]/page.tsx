import type { Metadata } from "next";
import { FileDownloads } from "../../../../src/client/Files";

export const metadata: Metadata = { title: "ファイルの保存", robots: { index: false } };

/** Buyer's file downloads (FEATURE_FILE_DOWNLOAD; ADR-0023). Access is decided by the API. */
export default async function FilesPage({ params }: { params: Promise<{ id: string }> }) {
  return <FileDownloads id={(await params).id} />;
}
