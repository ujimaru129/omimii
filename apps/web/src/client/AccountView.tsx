"use client";
import type { EmailSettings } from "@mimii/domain";
import { type ReactNode, useEffect, useState } from "react";
import { api, errorText } from "./api";
import { signOut, useAuth } from "./auth";
import { Ja } from "./Ja";
import { LoginPrompt } from "./ui";

/** A row of Me: 15px text and a chevron (ADR-0048 §5). */
function Row({ href, label, value }: { href: string; label: string; value?: string }) {
  return (
    <li>
      <a className="group-row" href={href}>
        <span>{label}</span>
        <span className="val">
          {value ? <span>{value}</span> : null}
          <svg className="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </span>
      </a>
    </li>
  );
}

/** 「このサイトについて」: help and the legal pages (also for signed-out visitors). */
function AboutGroup() {
  return (
    <section className="group" aria-labelledby="me-about">
      <h2 className="group-label" id="me-about">このサイトについて</h2>
      <ul className="group-rows">
        <Row href="/legal/contact" label="ヘルプ・お問い合わせ" />
        <Row href="/legal/terms" label="利用規約" />
        <Row href="/legal/privacy" label="プライバシーポリシー" />
        <Row href="/legal/tokushoho" label="特定商取引法に基づく表記" />
      </ul>
    </section>
  );
}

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
        <h2 id="mail-pref-h" className="group-label">メールのお知らせ</h2>
        <p className="error" role="alert">{`設定を読み込めませんでした。${loadError}`}</p>
        <button className="btn-text" type="button" style={{ justifySelf: "start" }} onClick={() => setRound((n) => n + 1)}>もう一度読み込む</button>
      </section>
    );
  }
  if (!s) return null;
  const when = shop && gifts
    ? "商品の発送や、贈ったプレゼントが受け取られた・戻ってきたとき"
    : shop ? "ご注文の商品を発送したとき" : "贈ったプレゼントが受け取られた・戻ってきたとき";
  return (
    <section className="mail-pref" aria-labelledby="mail-pref-h">
      <h2 id="mail-pref-h" className="group-label">メールのお知らせ</h2>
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

/**
 * Me (ADR-0048 §5): 「Me」 30px and who is signed in, then grouped rows (this site's pages, MARUMIE,
 * about), the order e-mail switch, and 「ログアウト」 as a white plate with danger text at the end.
 * 退会 is a quiet link under it (re-authentication flow, T26). `marumie`: the MARUMIE rows (server).
 */
export function AccountView({ shop = false, gifts = false, email: emailNotices = false, cards = false, marumie = null }: { shop?: boolean; gifts?: boolean; email?: boolean; cards?: boolean; marumie?: ReactNode }) {
  const { ready, signedIn, email } = useAuth();
  const [busy, setBusy] = useState(false);
  if (!ready) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  const marumieGroup = marumie ? (
    <section className="group" aria-labelledby="me-marumie">
      <h2 className="group-label" id="me-marumie">MARUMIE</h2>
      {marumie}
    </section>
  ) : null;
  if (!signedIn) {
    return (
      <>
        <h1 className="screen-title">Me</h1>
        <LoginPrompt next="/account" reason="ログインすると、メールアドレスやご注文のお知らせの設定を確認できます。" />
        {cards ? <p className="sub"><Ja>ダウンロードカードをお持ちの方は</Ja><a href="/redeem" style={{ textDecoration: "underline" }}>シリアルコードを入力</a><Ja>してください。</Ja></p> : null}
        {marumieGroup}
        <AboutGroup />
      </>
    );
  }
  return (
    <>
      <div className="stack-sm">
        <h1 className="screen-title">Me</h1>
        <p className="me-who">{`ログイン中・${email ?? ""}`}</p>
      </div>
      <section className="group" aria-labelledby="me-site">
        <h2 className="group-label" id="me-site">このサイト</h2>
        <ul className="group-rows">
          <Row href="/library" label="ライブラリ" />
          {shop ? <Row href="/shop/orders" label="ショップのご注文" /> : null}
          {gifts ? <Row href="/gifts" label="送ったプレゼント" /> : null}
          {/* W61: a way to the download card page for anyone who could not scan the QR code */}
          {cards ? <Row href="/redeem" label="シリアルコードを入力" /> : null}
        </ul>
      </section>
      {emailNotices ? <EmailNotices shop={shop} gifts={gifts} /> : null}
      {marumieGroup}
      <AboutGroup />
      <div className="stack-sm">
        <button
          className="btn-plate"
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
        <p className="sub"><a href="/account/delete" style={{ textDecoration: "underline" }}>アカウントの削除（退会）</a>：本人確認のためメールのコードを入力します。アプリの「Me」タブからもできます。</p>
      </div>
    </>
  );
}
