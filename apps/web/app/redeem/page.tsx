import { brandFromEnv, featureFlagsFromEnv } from "@mimii/domain";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CardRedeem } from "../../src/client/CardRedeem";
import type { AppLinks } from "../../src/client/GiftReceive";

export const dynamic = "force-dynamic";

const https = (v: string | undefined) => (v && /^https:\/\/[^\s"<>]+$/.test(v) ? v : null);
const word = (v: string | undefined) => (v && /^[a-z][a-z0-9._-]{1,100}$/i.test(v) ? v : null);

/** The code is in the "#" part: crawlers, logs and the Referer never see it. */
export function generateMetadata(): Metadata {
  const brand = brandFromEnv(process.env).name;
  return {
    title: "ダウンロードカード",
    description: `${brand}のダウンロードカードで作品を受け取るページです。`,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

/** Download cards (ADR-0040): redeemed here on the Web only. */
export default function RedeemPage() {
  if (!featureFlagsFromEnv(process.env).downloadCards) notFound();
  const links: AppLinks = {
    appStoreUrl: https(process.env.APP_STORE_URL),
    playStoreUrl: https(process.env.PLAY_STORE_URL),
    androidPackage: word(process.env.ANDROID_PACKAGE),
    appScheme: word(process.env.APP_SCHEME),
  };
  return (
    <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
      <CardRedeem links={links} />
    </main>
  );
}
