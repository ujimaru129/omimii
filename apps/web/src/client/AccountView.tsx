"use client";
import { useState } from "react";
import { signOut, useAuth } from "./auth";

/** Minimal account page. 退会 is done in the app (re-authentication flow, T26). */
export function AccountView({ shop = false, gifts = false }: { shop?: boolean; gifts?: boolean }) {
  const { ready, signedIn, email } = useAuth();
  const [busy, setBusy] = useState(false);
  if (!ready) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (!signedIn) {
    return (
      <div className="panel">
        <h1 style={{ fontSize: 32 }}>アカウント</h1>
        <p>ログインしていません。</p>
        <a className="btn" href="/login?next=%2Faccount">ログイン</a>
      </div>
    );
  }
  return (
    <div className="panel">
      <h1 style={{ fontSize: 32 }}>アカウント</h1>
      <dl className="kv"><dt>メールアドレス</dt><dd>{email}</dd></dl>
      <a className="btn" href="/library">ライブラリ</a>
      {shop ? <a className="btn ghost" href="/shop/orders">ショップのご注文</a> : null}
      {gifts ? <a className="btn ghost" href="/gifts">送ったプレゼント</a> : null}
      <button
        className="btn ghost"
        type="button"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await signOut();
          window.location.assign("/");
        }}
      >
        ログアウト
      </button>
      <p className="sub">退会はアプリのマイページから行えます（本人確認のためメールのコードを再入力します）。購入の記録は会計上の法定保存のため、個人を特定できない形で保存されます。</p>
      <p className="sub"><a href="/legal/contact" style={{ textDecoration: "underline" }}>お問い合わせ</a></p>
    </div>
  );
}
