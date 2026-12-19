import type { Metadata } from "next";
import { Suspense } from "react";
import { ConfirmingView } from "../../../src/client/ConfirmingView";

export const metadata: Metadata = { title: "購入の確認", robots: { index: false } };

export default function ConfirmingPage() {
  return (
    <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
      <Suspense>
        <ConfirmingView />
      </Suspense>
    </main>
  );
}
