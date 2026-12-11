import type { Metadata } from "next";
import { LibraryView } from "../../src/client/LibraryView";

export const metadata: Metadata = { title: "ライブラリ", robots: { index: false } };

export default function LibraryPage() {
  return <LibraryView />;
}
