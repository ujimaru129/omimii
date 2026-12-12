import { brandFromEnv } from "@mimii/domain";
import type { Metadata } from "next";
import { type ReactNode, Suspense } from "react";
import { AdminShell } from "../../src/client/admin/AdminShell";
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
