import type { ReactNode } from "react";

export const metadata = { title: process.env.BRAND_NAME ?? "mimii." };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ja">
      <body style={{ background: "#14131C", color: "#F4F1FA", fontFamily: "system-ui, sans-serif", margin: 0 }}>{children}</body>
    </html>
  );
}
