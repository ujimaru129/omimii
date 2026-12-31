import { brandFromEnv } from "@mimii/domain";
import type { Metadata } from "next";
import { type ReactNode, Suspense } from "react";
import { AdminShell } from "../../src/client/admin/AdminShell";
// The CMS keeps the A+ night look (ADR-0042): Inter for latin letters and numbers next to Noto Sans JP.
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "./admin.css";

export const metadata: Metadata = { title: "CMS", robots: { index: false, follow: false } };

/** Operator CMS. Authorization happens on the server for every /api/v1/admin call. */
export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <AdminShell brand={brandFromEnv(process.env).name}>
      <Suspense>{children}</Suspense>
    </AdminShell>
  );
}
