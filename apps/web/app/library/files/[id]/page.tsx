import { isUuid } from "@mimii/domain";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { FileDownloads } from "../../../../src/client/Files";
import { readDeps } from "../../../../src/deps";

// Feature flags are read per request (not at build time): an OFF feature is a 404.
export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "ファイルの保存", robots: { index: false } };

/** Buyer's file downloads (FEATURE_FILE_DOWNLOAD; ADR-0023). Access is decided by the API. */
export default async function FilesPage({ params }: { params: Promise<{ id: string }> }) {
  if (readDeps().fileDownloadEnabled !== true) notFound();
  const id = (await params).id;
  if (!isUuid(id)) notFound();
  return <FileDownloads id={id} />;
}
