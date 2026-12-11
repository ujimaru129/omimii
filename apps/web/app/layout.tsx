import { brandFromEnv } from "@mimii/domain";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

const brand = brandFromEnv(process.env);

export const metadata: Metadata = {
  title: { default: `${brand.name}（${brand.nameKana}）｜${brand.tagline}`, template: `%s｜${brand.name}` },
  description: brand.tagline,
  applicationName: brand.name,
  ...(process.env.WEB_BASE_URL ? { metadataBase: new URL(process.env.WEB_BASE_URL) } : {}),
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <header className="header">
          <a href="/" className="brand">{brand.name}</a>
          <span className="sub">{brand.nameKana}</span>
        </header>
        {children}
        <footer>
          <p>{`© ${brand.name}`}</p>
          <p>利用規約・プライバシーポリシー・特定商取引法に基づく表記（準備中）</p>
        </footer>
      </body>
    </html>
  );
}
