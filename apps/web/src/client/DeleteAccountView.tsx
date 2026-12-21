"use client";
import { useState } from "react";
import { api, errorText } from "./api";
import { sendCode, signOut, useAuth, verifyCode } from "./auth";
import { Ja } from "./Ja";

/**
 * /account/delete — account deletion on the Web, the same as the app's 退会 (T26). Also the page the
 * stores ask for: anyone can read how to delete an account without installing the app.
 * The API requires a sign-in within the last 5 minutes, so a fresh e-mail code is asked first.
 */
const DELETED = ["メールアドレスとプロフィール", "Like したキャスト・再生の位置・プレイリスト・お知らせの設定", "オフライン再生・表示の権利（端末のダウンロードは使えなくなります）"];
const KEPT = "購入・返金の記録（会計上の法定保存のため、個人を特定できない形にして保存します）";

type Step = "explain" | "code" | "done";

export function DeleteAccountView() {
  const { ready, signedIn, email } = useAuth();
  const [step, setStep] = useState<Step>("explain");
  const [agree, setAgree] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function requestCode() {
    if (!email) return;
    setBusy(true);
    setError(null);
    const r = await sendCode(email, { create: false });
    setBusy(false);
    if (!r.ok) return setError(r.reason === "rate_limited" ? "送信回数の上限に達しました。しばらく待ってからもう一度お試しください。" : "コードを送れませんでした。");
    setStep("code");
  }

  async function confirmDelete() {
    if (!email) return;
    setBusy(true);
    setError(null);
    try {
      const r = await verifyCode(email, code.trim());
      if (!r.ok) throw new Error("コードが正しくないか、有効期限が切れています。");
      await api("DELETE", "/v1/account");
      await signOut();
      setStep("done");
    } catch (e) {
      setError(e instanceof Error && !("status" in e) ? e.message : errorText(e));
    } finally {
      setBusy(false);
    }
  }

  if (step === "done") {
    return (
      <div className="panel" aria-live="polite">
        <h1 className="gift-h">退会しました</h1>
        <p>ご利用ありがとうございました。このブラウザからもログアウトしました。アプリでログインしている端末も、次に開いたときにログアウトされます。</p>
        <p className="sub">App Store・Google Play の購入の履歴は、各ストアに残ります。</p>
        <div className="cta"><a className="btn ghost" href="/">ホームへ</a></div>
      </div>
    );
  }

  return (
    <div className="panel">
      <h1 className="gift-h"><Ja>アカウントの削除（退会）</Ja></h1>
      <p><Ja>退会すると、アカウントと次の情報を削除します。購入した作品は再生・閲覧できなくなり、同じメールアドレスで登録し直しても購入は引き継がれません。退会は取り消せません。</Ja></p>
      <h2 style={{ fontSize: 18 }}>削除するもの</h2>
      <ul>{DELETED.map((t) => <li key={t}><Ja>{t}</Ja></li>)}</ul>
      <h2 style={{ fontSize: 18 }}>保存するもの</h2>
      <p><Ja>{KEPT}</Ja></p>
      <p className="sub"><Ja>退会しても、App Store・Google Play で支払った代金は返金されません（ストアの返金の手続きとは別です）。アプリからは、「Me」タブの「退会」でも同じ手続きができます。</Ja></p>

      {!ready ? <div className="spinner" aria-label="読み込み中" /> : !signedIn ? (
        <>
          <p>退会するアカウントでログインしてください。</p>
          <div className="cta"><a className="btn" href="/login?next=%2Faccount%2Fdelete">ログイン</a></div>
        </>
      ) : step === "explain" ? (
        <>
          <p className="sub">{`退会するアカウント：${email ?? ""}`}</p>
          <label className="switch-row">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
            <span>上の内容を確認しました</span>
          </label>
          <div className="cta">
            <button className="btn" type="button" disabled={!agree || busy} onClick={() => void requestCode()}>
              {busy ? "送っています…" : "本人確認のコードを送る"}
            </button>
          </div>
        </>
      ) : (
        <>
          <label htmlFor="del-code">{`本人確認のため、${email ?? ""} に届いた6桁のコードを入力してください。`}</label>
          <input id="del-code" className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={10}
            value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
          <div className="cta">
            <button className="btn danger" type="button" disabled={code.length < 6 || busy} onClick={() => void confirmDelete()}>
              {busy ? "退会しています…" : "退会する"}
            </button>
          </div>
        </>
      )}
      {error ? <p className="error" role="alert">{error}</p> : null}
      <p className="sub"><a href="/legal/contact" style={{ textDecoration: "underline" }}>ログインできない場合はお問い合わせ</a></p>
    </div>
  );
}
