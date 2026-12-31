import { featureFlagsFromEnv } from "@mimii/domain";
import type { Metadata } from "next";
import { AccountView } from "../../src/client/AccountView";
import { MarumieList, marumieLinks } from "../../src/Marumie";

export const metadata: Metadata = { title: "Me", robots: { index: false } };
// Feature flags are read at request time, not frozen into the build.
export const dynamic = "force-dynamic";

/** Me (ADR-0048 §5): the account, grouped rows, MARUMIE (§6), this site, and sign out. */
export default function AccountPage() {
  const flags = featureFlagsFromEnv(process.env);
  const shop = flags.shopGoods || flags.shopLottery;
  const marumie = marumieLinks().length ? <MarumieList label="MARUMIE" /> : null;
  return (
    <main className="wrap narrow me">
      <AccountView shop={shop} gifts={flags.gifts} email={flags.emailNotices && (shop || flags.gifts)} cards={flags.downloadCards} marumie={marumie} />
    </main>
  );
}
