import { featureFlagsFromEnv } from "@mimii/domain";
import type { Metadata } from "next";
import { AccountView } from "../../src/client/AccountView";

export const metadata: Metadata = { title: "アカウント", robots: { index: false } };
// Feature flags are read at request time, not frozen into the build.
export const dynamic = "force-dynamic";

export default function AccountPage() {
  const flags = featureFlagsFromEnv(process.env);
  const shop = flags.shopGoods || flags.shopLottery;
  return (
    <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
      <AccountView shop={shop} gifts={flags.gifts} email={flags.emailNotices && (shop || flags.gifts)} cards={flags.downloadCards} />
    </main>
  );
}
