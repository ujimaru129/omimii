import { brandFromEnv, featureFlagsFromEnv } from "@mimii/domain";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { AuthProvider } from "../src/client/auth";
import { HeaderNav, TabBar } from "../src/client/HeaderNav";
// A paper (ADR-0048): Noto Sans JP only (OFL), 400 / 500 / 700. The CMS adds Inter in app/admin/layout.tsx.
import "@fontsource/noto-sans-jp/400.css";
import "@fontsource/noto-sans-jp/500.css";
import "@fontsource/noto-sans-jp/700.css";
import "./globals.css";

const brand = brandFromEnv(process.env);

export const metadata: Metadata = {
  title: { default: `${brand.name}（${brand.nameKana}）｜${brand.tagline}`, template: `%s｜${brand.name}` },
  description: brand.tagline,
  applicationName: brand.name,
  ...(process.env.WEB_BASE_URL ? { metadataBase: new URL(process.env.WEB_BASE_URL) } : {}),
};
// the store is paper (ADR-0048): the browser chrome matches the ground
export const viewport: Viewport = { themeColor: "#F7F6F3", colorScheme: "light" };

export default function RootLayout({ children }: { children: ReactNode }) {
  const flags = featureFlagsFromEnv(process.env);
  const shop = flags.shopGoods || flags.shopLottery;
  return (
    <html lang="ja">
      <body>
        <AuthProvider>
          <a className="visually-hidden" href="#main">本文へ移動</a>
          <header className="header">
            <a href="/" className="brand" aria-label={`${brand.name} トップ`}>
              {/* The wordmark is an image asset (like the app icon); the name read out comes from configuration. */}
              <img className="wordmark on-paper" src="/brand/wordmark-ink.svg" alt="" width={68} height={18} />
              <img className="wordmark on-dark" src="/brand/wordmark.svg" alt="" width={68} height={18} />
            </a>
            <HeaderNav shop={shop} />
          </header>
          <div id="main">{children}</div>
          <TabBar shop={shop} />
          <footer className="site">
            <nav aria-label="規約など">
              <a href="/legal/terms">利用規約</a>
              <a href="/legal/privacy">プライバシーポリシー</a>
              <a href="/legal/tokushoho">特定商取引法に基づく表記</a>
              <a href="/legal/contact">お問い合わせ</a>
            </nav>
            <p>{`© ${brand.name}（${brand.nameKana}）`}</p>
          </footer>
        </AuthProvider>
      </body>
    </html>
  );
}
