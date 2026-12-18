import { featureFlagsFromEnv } from "@mimii/domain";
import type { Metadata } from "next";
import { AccountView } from "../../src/client/AccountView";

export const metadata: Metadata = { title: "アカウント", robots: { index: false } };

export default function AccountPage() {
  const flags = featureFlagsFromEnv(process.env);
  const shop = flags.shopGoods || flags.shopLottery;
  return (
    <main className="wrap narrow" style={{ paddingTop: 48 }}>
      <AccountView shop={shop} gifts={flags.gifts} email={flags.emailNotices && (shop || flags.gifts)} />
    </main>
  );
}
