import { brandFromEnv } from "@mimii/domain";
import type { ReactNode } from "react";

const brand = brandFromEnv(process.env);
export const metadata = { title: `${brand.name}（${brand.nameKana}）`, description: brand.tagline };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja">
      <body style={{ background: "#14131C", color: "#F4F1FA", fontFamily: "system-ui, sans-serif", margin: 0 }}>{children}</body>
    </html>
  );
}
