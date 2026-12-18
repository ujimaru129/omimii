import { brandFromEnv, featureFlagsFromEnv } from "@mimii/domain";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { AuthProvider } from "../src/client/auth";
import { HeaderNav } from "../src/client/HeaderNav";
// One weight (ADR-0030): Noto Sans JP for text, Jost for short English labels (both OFL).
import "@fontsource/noto-sans-jp/400.css";
import "@fontsource/jost/latin-400.css";
import "./globals.css";

const brand = brandFromEnv(process.env);

export const metadata: Metadata = {
  title: { default: `${brand.name}（${brand.nameKana}）｜${brand.tagline}`, template: `%s｜${brand.name}` },
  description: brand.tagline,
  applicationName: brand.name,
  ...(process.env.WEB_BASE_URL ? { metadataBase: new URL(process.env.WEB_BASE_URL) } : {}),
};
export const viewport: Viewport = { themeColor: "#F8F6EF", colorScheme: "light" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <AuthProvider>
          <a className="visually-hidden" href="#main">本文へ移動</a>
          <header className="header">
            <a href="/" className="brand" aria-label={`${brand.name} トップ`}>
              {/* The wordmark is an image asset (like the app icon); the name read out comes from configuration. */}
              <img className="wordmark" src="/brand/wordmark.svg" alt="" width={83} height={22} />
            </a>
            <HeaderNav shop={featureFlagsFromEnv(process.env).shopGoods || featureFlagsFromEnv(process.env).shopLottery} />
          </header>
          <div id="main">{children}</div>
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
