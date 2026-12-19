import type { Metadata } from "next";
import { Suspense } from "react";
import { LoginForm } from "../../src/client/LoginForm";

export const metadata: Metadata = { title: "ログイン", robots: { index: false } };

export default function LoginPage() {
  return (
    <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
      <Suspense>
        <LoginForm />
      </Suspense>
    </main>
  );
}
