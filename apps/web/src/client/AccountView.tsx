"use client";
import type { EmailSettings } from "@mimii/domain";
import { useEffect, useState } from "react";
import { api, errorText } from "./api";
import { signOut, useAuth } from "./auth";

/** Order e-mails (ADR-0033): one switch, on by default. Only service messages about the user's own orders. */
function EmailNotices({ shop, gifts }: { shop: boolean; gifts: boolean }) {
  const [s, setS] = useState<EmailSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    setLoadError(null);
    api<EmailSettings>("GET", "/v1/account/email-settings").then(
      (r) => live && setS(r),
      (e) => live && setLoadError(errorText(e)),
    );
    return () => { live = false; };
  }, [round]);
  if (loadError) {
    return (
      <section className="mail-pref" aria-labelledby="mail-pref-h">
        <h2 id="mail-pref-h">メールのお知らせ</h2>
        <p className="error" role="alert">{`設定を読み込めませんでした。${loadError}`}</p>
        <button className="btn ghost small" type="button" onClick={() => setRound((n) => n + 1)}>もう一度読み込む</button>
      </section>
    );
  }
  if (!s) return null;
  const when = shop && gifts
    ? "商品の発送や、贈ったプレゼントが受け取られた・戻ってきたとき"
    : shop ? "ご注文の商品を発送したとき" : "贈ったプレゼントが受け取られた・戻ってきたとき";
  return (
    <section className="mail-pref" aria-labelledby="mail-pref-h">
      <h2 id="mail-pref-h">メールのお知らせ</h2>
      <label className="switch-row">
        <input
          type="checkbox"
          role="switch"
          checked={s.updates}
          disabled={busy || !s.hasAddress}
          onChange={async (e) => {
            const updates = e.target.checked;
            setBusy(true);
            setError(null);
            try {
              setS(await api<EmailSettings>("PUT", "/v1/account/email-settings", { updates }));
            } catch (err) {
              setError(errorText(err));
            } finally {
              setBusy(false);
            }
          }}
        />
        <span>ご注文のお知らせをメールで受け取る</span>
      </label>
      {s.hasAddress
        ? <p className="sub">{when}にお知らせします。アプリの通知が届いたときはメールは送りません。広告のメールは送りません。</p>
        : <p className="sub">このアカウントにはメールアドレスがないため、メールのお知らせは選べません。</p>}
      {error ? <p className="error" role="alert">{error}</p> : null}
    </section>
  );
}

/** Minimal account page. 退会 is done in the app (re-authentication flow, T26). */
export function AccountView({ shop = false, gifts = false, email: emailNotices = false }: { shop?: boolean; gifts?: boolean; email?: boolean }) {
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
      {emailNotices ? <EmailNotices shop={shop} gifts={gifts} /> : null}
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
      <p className="sub"><a href="/account/delete" style={{ textDecoration: "underline" }}>アカウントの削除（退会）</a>：本人確認のためメールのコードを入力します。アプリのマイページからもできます。</p>
      <p className="sub"><a href="/legal/contact" style={{ textDecoration: "underline" }}>お問い合わせ</a></p>
    </div>
  );
}
