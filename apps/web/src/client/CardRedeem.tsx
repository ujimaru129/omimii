"use client";
import {
  CARD_STATE_TEXT, type CardCheckResponse, type CardRedeemResponse, type CardState, type GiftProduct, formatCardCode, normalizeCardCode,
} from "@mimii/domain";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Art } from "../components";
import { Icon } from "../icons";
import { api, ApiError, errorText } from "./api";
import { signOut, useAuth } from "./auth";
import { type AppLinks, Received } from "./GiftReceive";
import { Ja } from "./Ja";
import { formatDateJa } from "./ui";

// The code stays in this tab only (sessionStorage), so it survives the sign-in round trip but leaves the
// address bar: a screenshot or a shared address does not carry it. It never goes into a URL path or query.
const KEY = "card-code";

function takeCode(): string | null {
  const fromHash = normalizeCardCode(decodeURIComponent(window.location.hash.replace(/^#/, "")));
  if (window.location.hash) window.history.replaceState(null, "", window.location.pathname);
  if (fromHash) {
    sessionStorage.setItem(KEY, fromHash);
    return fromHash;
  }
  return sessionStorage.getItem(KEY);
}

type View =
  | { kind: "loading" }
  | { kind: "enter"; error: string | null }
  | { kind: "card"; card: CardCheckResponse }
  | { kind: "received"; product: GiftProduct }
  | { kind: "error"; message: string };

const HEADING: Record<Exclude<CardState, "ready" | "redeemed_by_you">, string> = {
  already_owned: "この作品はもうお持ちです",
  used: "使用済みのカードです",
  void: "このカードは使えません",
  expired: "有効期限が切れています",
  not_available: "まだ受け取れません",
  not_found: "シリアルコードが見つかりません",
};

function cardErrorText(e: unknown): string {
  if (e instanceof ApiError && e.status === 429) return "試した回数が多すぎます。しばらく時間をおいてから、もう一度お試しください。";
  return errorText(e);
}

/**
 * /redeem — a download card (ADR-0040). The QR on the card opens this page with the code after "#";
 * the code can also be typed. Receiving happens here on the Web; the app shows the work in the library
 * of the same account (the app itself never asks for a code).
 */
export function CardRedeem({ links }: { links: AppLinks }) {
  const { ready, signedIn, email } = useAuth();
  const [code, setCode] = useState<string | null>(null);
  const [view, setView] = useState<View>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const [typed, setTyped] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => setCode(takeCode() ?? ""), []);
  const shown = useRef(false);
  useEffect(() => {
    if (view.kind === "loading") return;
    if (shown.current) heading.current?.focus();
    shown.current = true;
  }, [view.kind]);

  useEffect(() => {
    if (!ready || code === null) return;
    if (!code) return setView((v) => (v.kind === "enter" ? v : { kind: "enter", error: null }));
    let live = true;
    api<CardCheckResponse>("POST", "/v1/cards/check", { code })
      .then((c) => {
        if (!live) return;
        if (c.state === "redeemed_by_you" && c.product) setView({ kind: "received", product: c.product });
        else setView({ kind: "card", card: c });
      })
      .catch((e) => live && setView({ kind: "error", message: cardErrorText(e) }));
    return () => { live = false; };
  }, [ready, signedIn, code, round]);

  function submit(e: FormEvent) {
    e.preventDefault();
    const c = normalizeCardCode(typed);
    if (!c) return setView({ kind: "enter", error: "シリアルコードは英数字16文字です（ハイフンはあってもなくても大丈夫です）。" });
    sessionStorage.setItem(KEY, c);
    setView({ kind: "loading" });
    setCode(c);
    setRound((n) => n + 1);
  }

  function another() {
    sessionStorage.removeItem(KEY);
    setTyped("");
    setCode("");
    setView({ kind: "enter", error: null });
  }

  async function receive() {
    if (!code) return;
    setBusy(true);
    try {
      const r = await api<CardRedeemResponse>("POST", "/v1/cards/redeem", { code });
      if ((r.outcome === "redeemed" || r.outcome === "redeemed_by_you") && r.product) {
        sessionStorage.removeItem(KEY);
        setView({ kind: "received", product: r.product });
      } else {
        setRound((n) => n + 1);
      }
    } catch (e) {
      setView({ kind: "error", message: cardErrorText(e) });
    }
    setBusy(false);
  }

  async function switchAccount() {
    await signOut();
    window.location.assign("/login?next=%2Fredeem");
  }

  if (view.kind === "loading") return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (view.kind === "received") return <Received product={view.product} links={links} email={email} headingRef={heading} title="作品を受け取りました" />;
  if (view.kind === "error") {
    return (
      <div className="panel">
        <h1 className="gift-h" ref={heading} tabIndex={-1}>カードを確認できませんでした</h1>
        <p className="note warn" role="alert">{view.message}</p>
        <div className="cta"><button className="btn ghost" type="button" onClick={() => { setView({ kind: "loading" }); setRound((n) => n + 1); }}>もう一度読み込む</button></div>
      </div>
    );
  }
  if (view.kind === "enter") {
    return (
      <div className="panel">
        <h1 className="gift-h" ref={heading} tabIndex={-1}>シリアルコードの入力</h1>
        <p><Ja>ダウンロードカードに書かれた16文字のシリアルコードを入力してください。</Ja></p>
        <form className="redeem-form" onSubmit={submit} noValidate>
          <label htmlFor="card-code">シリアルコード</label>
          <input id="card-code" className="input redeem-code" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" autoCapitalize="characters"
            spellCheck={false} inputMode="text" placeholder="XXXX-XXXX-XXXX-XXXX" aria-describedby={view.error ? "card-code-error" : undefined} aria-invalid={view.error ? true : undefined} />
          {view.error ? <p id="card-code-error" className="error" role="alert">{view.error}</p> : null}
          <div className="cta"><button className="btn" type="submit">確認する</button></div>
        </form>
      </div>
    );
  }

  const c = view.card;
  const typedCode = code ? formatCardCode(code) : "";
  if (c.state !== "ready" || !c.product) {
    const state = c.state === "ready" || c.state === "redeemed_by_you" ? "not_found" : c.state;
    return (
      <div className="panel">
        <h1 className="gift-h" ref={heading} tabIndex={-1}><Ja>{HEADING[state]}</Ja></h1>
        {c.product ? <CardProduct product={c.product} /> : null}
        <p><Ja>{CARD_STATE_TEXT[state]}</Ja></p>
        {state === "not_found" && typedCode ? <p className="sub">{`入力したシリアルコード：${typedCode}`}</p> : null}
        {/* W08: one width for the buttons, the main one on top */}
        <div className="cta">
          {state === "already_owned" ? <a className="btn" href="/library">ライブラリを見る</a> : null}
          <button className={state === "already_owned" ? "btn ghost" : "btn"} type="button" onClick={another}>別のシリアルコードを入力する</button>
          {/* W59: the text says "お問い合わせください": give the way there */}
          {state === "used" || state === "void" ? <a className="btn ghost" href="/legal/contact">お問い合わせ</a> : null}
        </div>
      </div>
    );
  }
  return (
    <div className="panel">
      <h1 className="gift-h" ref={heading} tabIndex={-1}>このカードで受け取れます</h1>
      <CardProduct product={c.product} />
      {!signedIn ? (
        <>
          <p><Ja>受け取るにはログインしてください。初めての方は、メールアドレスに届くコードを入力するだけで登録できます。受け取った作品は、同じアカウントでログインしたアプリでも見られます。</Ja></p>
          <div className="cta"><a className="btn" href="/login?next=%2Fredeem">ログインして受け取る</a></div>
        </>
      ) : (
        <>
          {email ? <p className="sub" style={{ overflowWrap: "anywhere" }}>{`受け取るアカウント：${email}`}</p> : null}
          <div className="cta">
            <button className="btn" type="button" disabled={busy} onClick={() => void receive()}>
              <Icon name="check" size={18} />{busy ? "受け取っています…" : "受け取る"}
            </button>
            <button className="btn ghost" type="button" disabled={busy} onClick={() => void switchAccount()}>別のアカウントで受け取る</button>
          </div>
          <p className="sub"><Ja>受け取るとカードは使用済みになり、ほかのアカウントでは使えません。受け取る前に</Ja><a className="nowrap" href="/legal/terms" style={{ textDecoration: "underline" }}>利用規約</a><Ja>をご確認ください。</Ja></p>
        </>
      )}
      {c.expiresAt ? <p className="sub">{`有効期限：${formatDateJa(c.expiresAt)}`}</p> : null}
    </div>
  );
}

function CardProduct({ product }: { product: GiftProduct }) {
  return (
    <div className="gift-item">
      <Art src={product.artworkUrl} alt="" seed={product.title} kind={product.kind} />
      <div style={{ display: "grid", gap: 2, minWidth: 0 }}>
        <b><Ja>{product.title}</Ja></b>
        <span className="sub"><Ja>{product.castName}</Ja></span>
      </div>
    </div>
  );
}
