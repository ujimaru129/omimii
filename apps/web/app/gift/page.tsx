import { brandFromEnv } from "@mimii/domain";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { type AppLinks, GiftReceive } from "../../src/client/GiftReceive";
import { readDeps } from "../../src/deps";

export const dynamic = "force-dynamic";

const https = (v: string | undefined) => (v && /^https:\/\/[^\s"<>]+$/.test(v) ? v : null);
const word = (v: string | undefined) => (v && /^[a-z][a-z0-9._-]{1,100}$/i.test(v) ? v : null);

/**
 * Link previews (LINE, other apps) see only this: no product, no sender, no message. The token is in
 * the "#" part, which crawlers never receive. iOS Safari shows the app banner (open / get) when
 * APPLE_APP_STORE_ID is set.
 */
export function generateMetadata(): Metadata {
  const brand = brandFromEnv(process.env).name;
  const appId = word(process.env.APPLE_APP_STORE_ID);
  return {
    title: "プレゼントが届いています",
    description: `${brand}のプレゼントです。リンクを開いて受け取ってください。`,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
    openGraph: { title: `${brand}からのプレゼント`, description: "リンクを開いて受け取ってください。", type: "website" },
    ...(appId ? { itunes: { appId } } : {}),
  };
}

/** The recipient's page (ADR-0032). */
export default function GiftPage() {
  if (readDeps().giftsEnabled !== true) notFound();
  const links: AppLinks = {
    appStoreUrl: https(process.env.APP_STORE_URL),
    playStoreUrl: https(process.env.PLAY_STORE_URL),
    androidPackage: word(process.env.ANDROID_PACKAGE),
    appScheme: word(process.env.APP_SCHEME),
  };
  return (
    <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
      <GiftReceive links={links} />
    </main>
  );
}
