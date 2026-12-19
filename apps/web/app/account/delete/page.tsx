import type { Metadata } from "next";
import { DeleteAccountView } from "../../../src/client/DeleteAccountView";

// Linked from the stores (Google Play's account deletion URL) and from the account page.
export const metadata: Metadata = { title: "アカウントの削除（退会）" };

export default function DeleteAccountPage() {
  return (
    <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
      <DeleteAccountView />
    </main>
  );
}
