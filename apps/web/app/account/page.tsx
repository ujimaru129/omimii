import type { Metadata } from "next";
import { AccountView } from "../../src/client/AccountView";

export const metadata: Metadata = { title: "アカウント", robots: { index: false } };

export default function AccountPage() {
  return (
    <main className="wrap narrow" style={{ paddingTop: 48 }}>
      <AccountView />
    </main>
  );
}
