"use client";
import { useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { safeNext, sendCode, verifyCode, webAuthConfigured } from "./auth";
import { Ja } from "./Ja";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESEND_SECONDS = 60;

/** A01 on the web: email one-time code (same account as the app). */
export function LoginForm() {
  const next = safeNext(useSearchParams().get("next"));
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"email" | "code">("email");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const addr = email.trim();
    if (!EMAIL.test(addr)) return setError("メールアドレスの形式を確認してください。");
    setBusy(true);
    setError(null);
    const r = await sendCode(addr);
    setBusy(false);
    if (!r.ok) return setError(r.reason === "rate_limited" ? "送信回数の上限に達しました。しばらく待ってから再送してください。" : "コードを送信できませんでした。時間をおいて再試行してください。");
    setStep("code");
    setWait(RESEND_SECONDS);
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (!/^\d{6,10}$/.test(code.trim())) return setError("メールに届いた数字のコードを入力してください。");
    setBusy(true);
    setError(null);
    const r = await verifyCode(email.trim(), code.trim());
    setBusy(false);
    if (!r.ok) return setError("コードが正しくないか、有効期限が切れています。再送してお試しください。");
    window.location.assign(next);
  }

  if (!webAuthConfigured) {
    return (
      <div className="panel">
        <h1 className="page-title">ログイン</h1>
        <p className="note warn">認証サーバーが設定されていません（NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY）。docs/local-dev.md を参照してください。</p>
      </div>
    );
  }

  return (
    <div className="panel roomy">
      <h1 className="page-title">ログイン</h1>
      {step === "email" ? (
        <form onSubmit={send} style={{ display: "grid", gap: 16 }} noValidate>
          <p className="sub" style={{ fontSize: 14 }}><Ja>メールアドレスに確認コードを送ります。初めての方はそのまま登録になります。アプリと同じアカウントです。</Ja></p>
          <div className="field">
            <label htmlFor="email">メールアドレス</label>
            <input id="email" className="input" type="email" autoComplete="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="mail@example.com" required />
          </div>
          <div className="cta"><button className="btn" type="submit" disabled={busy}>{busy ? "送信中…" : "コードを送信"}</button></div>
        </form>
      ) : (
        <form onSubmit={verify} style={{ display: "grid", gap: 16 }} noValidate>
          <p className="sub" style={{ fontSize: 14 }}><span style={{ overflowWrap: "anywhere" }}>{email.trim()}</span> <Ja>に届いたコードを入力してください。</Ja></p>
          <div className="field">
            <label htmlFor="code">確認コード</label>
            <input id="code" className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={10} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} placeholder="123456" required />
          </div>
          <div className="cta"><button className="btn" type="submit" disabled={busy}>{busy ? "確認中…" : "ログイン"}</button></div>
          {/* small actions as text buttons (rule 2, W24) */}
          <div className="text-actions">
            <button className="btn-text" type="button" disabled={wait > 0 || busy} onClick={() => void send()}>{wait > 0 ? `再送（${wait}秒後）` : "コードを再送"}</button>
            <button className="btn-text" type="button" onClick={() => { setStep("email"); setCode(""); setError(null); }}>メールアドレスを変更</button>
          </div>
        </form>
      )}
      {error ? <p className="error" role="alert">{error}</p> : null}
      <p className="sub"><Ja>ログインすると</Ja><a className="nowrap" href="/legal/terms" style={{ textDecoration: "underline" }}>利用規約</a>と<a className="nowrap" href="/legal/privacy" style={{ textDecoration: "underline" }}>プライバシーポリシー</a><Ja>に同意したものとみなします。</Ja></p>
    </div>
  );
}
