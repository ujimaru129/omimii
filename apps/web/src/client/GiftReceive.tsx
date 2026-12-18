"use client";
import { GIFT_CLAIM_TEXT, type GiftClaimResponse, type GiftOpenResponse, type GiftProduct, giftTokenFromHash, isPhotobookKind } from "@mimii/domain";
import { useEffect, useState } from "react";
import { Icon } from "../icons";
import { api } from "./api";
import { useAuth } from "./auth";
import { giftErrorText } from "./GiftForm";
import { GiftCardView } from "./GiftSent";

/** The app's store pages and how to open it on Android; all optional (set by the operator). */
export interface AppLinks {
  appStoreUrl: string | null;
  playStoreUrl: string | null;
  androidPackage: string | null;
  appScheme: string | null;
}

// The token stays in this tab only (sessionStorage), so it survives the sign-in round trip but is
// removed from the address bar: a screenshot or a copied address does not carry it.
const KEY = "gift-token";

function takeToken(): string | null {
  const fromHash = giftTokenFromHash(window.location.hash);
  if (fromHash) {
    sessionStorage.setItem(KEY, fromHash);
    window.history.replaceState(null, "", window.location.pathname);
    return fromHash;
  }
  return sessionStorage.getItem(KEY);
}

type View =
  | { kind: "loading" }
  | { kind: "nolink" }
  | { kind: "open"; gift: GiftOpenResponse }
  | { kind: "received"; product: GiftProduct }
  | { kind: "returned" }
  | { kind: "error"; message: string };

/**
 * /gift — the recipient's page (ADR-0032). Receiving happens here on the Web, never in the app; the
 * app then shows the product in the library of the same account.
 */
export function GiftReceive({ links }: { links: AppLinks }) {
  const { ready, signedIn } = useAuth();
  const [token, setToken] = useState<string | null>(null);
  const [view, setView] = useState<View>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);

  useEffect(() => setToken(takeToken() ?? ""), []);

  useEffect(() => {
    if (!ready || token === null) return;
    if (!token) return setView({ kind: "nolink" });
    let live = true;
    api<GiftOpenResponse>("POST", "/v1/gifts/open", { token })
      .then((g) => {
        if (!live) return;
        if (g.state === "claimed_by_you" && g.product) setView({ kind: "received", product: g.product });
        else setView({ kind: "open", gift: g });
      })
      .catch((e) => live && setView({ kind: "error", message: giftErrorText(e) }));
    return () => { live = false; };
  }, [ready, signedIn, token, round]);

  async function receive() {
    if (!token) return;
    setBusy(true);
    try {
      const r = await api<GiftClaimResponse>("POST", "/v1/gifts/claim", { token });
      if (r.outcome === "claimed" && r.product) {
        setView({ kind: "received", product: r.product });
      } else if (r.outcome !== "claimed") {
        setView({ kind: "error", message: GIFT_CLAIM_TEXT[r.outcome] });
      }
    } catch (e) {
      setView({ kind: "error", message: giftErrorText(e) });
    }
    setBusy(false);
  }

  async function sendBack() {
    if (!token || !window.confirm("このプレゼントを送り主に戻します。よろしいですか？")) return;
    setBusy(true);
    try {
      const r = await api<{ outcome: string }>("POST", "/v1/gifts/return", { token });
      if (r.outcome === "returned") {
        sessionStorage.removeItem(KEY);
        setView({ kind: "returned" });
      } else {
        setRound((n) => n + 1);
      }
    } catch (e) {
      setView({ kind: "error", message: giftErrorText(e) });
    }
    setBusy(false);
  }

  if (view.kind === "loading") return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (view.kind === "nolink") {
    return (
      <div className="panel">
        <h1 className="gift-h">リンクが見つかりません</h1>
        <p>届いたメッセージのリンクを、もう一度そのまま開いてください。リンクの「#」から後ろが欠けていると開けません。</p>
      </div>
    );
  }
  if (view.kind === "error") {
    return (
      <div className="panel">
        <p className="note warn" role="alert">{view.message}</p>
        <button className="btn ghost" type="button" onClick={() => setRound((n) => n + 1)}>もう一度読み込む</button>
      </div>
    );
  }
  if (view.kind === "returned") {
    return (
      <div className="panel">
        <h1 className="gift-h">送り主に戻しました</h1>
        <p>送り主には、プレゼントが戻ったことが表示されます。</p>
      </div>
    );
  }
  if (view.kind === "received") return <Received product={view.product} links={links} />;

  const g = view.gift;
  // Opened again after receiving it: the same screen as right after receiving.
  if (g.state === "claimed_by_you" && g.product) return <Received product={g.product} links={links} />;
  if (g.state !== "ready" || !g.product || !g.card) {
    const state = g.state === "ready" || g.state === "claimed_by_you" ? "not_found" : g.state;
    return (
      <div className="panel">
        <h1 className="gift-h">{CLOSED_HEADING[state]}</h1>
        {g.product && g.card ? <GiftCardView card={g.card} senderName={g.senderName} message={g.message} product={g.product} /> : null}
        <p>{GIFT_CLAIM_TEXT[state]}</p>
        {state === "own_gift" ? <a className="btn ghost" href="/gifts">送ったプレゼントを見る</a> : <a className="btn ghost" href="/">トップへ</a>}
      </div>
    );
  }
  return (
    <div className="panel">
      <h1 className="gift-h">プレゼントが届いています</h1>
      <GiftCardView card={g.card} senderName={g.senderName} message={g.message} product={g.product} />
      {!signedIn ? (
        <>
          <p>受け取るにはログインしてください。初めての方は、メールアドレスに届くコードを入力するだけで登録できます。受け取った作品は、同じアカウントでログインしたアプリでも見られます。</p>
          <a className="btn block" href="/login?next=%2Fgift"><Icon name="gift" size={18} />ログインして受け取る</a>
        </>
      ) : g.alreadyOwned ? (
        <>
          <p className="note">この作品はすでにお持ちです。送り主に戻すと、送り主が自分のライブラリに入れるか返金を受けられます。</p>
          <button className="btn block" type="button" disabled={busy} onClick={() => void sendBack()}>送り主に戻す</button>
        </>
      ) : (
        <button className="btn block" type="button" disabled={busy} onClick={() => void receive()}>
          <Icon name="gift" size={18} />{busy ? "受け取っています…" : "受け取る"}
        </button>
      )}
      {g.expiresAt ? <p className="sub">{`受け取り期限：${new Date(g.expiresAt).toLocaleDateString("ja-JP", { year: "numeric", month: "long", day: "numeric" })}`}</p> : null}
    </div>
  );
}

/** Headings for a link that cannot be received (any more). */
const CLOSED_HEADING: Record<Exclude<GiftOpenResponse["state"], "ready" | "claimed_by_you">, string> = {
  already_claimed: "受け取り済みのプレゼントです",
  own_gift: "あなたが贈ったプレゼントです",
  not_ready: "まだ受け取れません",
  expired: "受け取りの期限が過ぎています",
  unavailable: "このプレゼントは受け取れません",
  link_replaced: "このリンクは使えなくなりました",
  not_found: "プレゼントが見つかりません",
};

function Received({ product, links }: { product: GiftProduct; links: AppLinks }) {
  // Only the store for this phone: iPhone → App Store; Android → open the app (Play Store if missing).
  const [platform, setPlatform] = useState<"ios" | "android" | "other">("other");
  useEffect(() => {
    const ua = navigator.userAgent;
    setPlatform(/Android/i.test(ua) ? "android" : /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? "ios" : "other");
  }, []);
  const android = platform === "android";
  const photobook = isPhotobookKind(product.kind);
  // Android: Chrome opens the app if it is installed, else the Play Store page (intent URL fallback).
  const intent = android && links.androidPackage && links.appScheme
    ? `intent://library#Intent;scheme=${links.appScheme};package=${links.androidPackage};${links.playStoreUrl ? `S.browser_fallback_url=${encodeURIComponent(links.playStoreUrl)};` : ""}end`
    : null;
  return (
    <div className="center" aria-live="polite">
      <div className="check" aria-hidden="true">✓</div>
      <h1 className="gift-h">プレゼントを受け取りました</h1>
      <p className="sub" style={{ fontSize: 15 }}>{`「${product.title}」をライブラリに追加しました。`}</p>
      <a className="btn" href={photobook ? `/library/photobooks/${product.id}` : "/library"}>{photobook ? "写真集を見る" : <><Icon name="play" size={18} />ライブラリで聴く</>}</a>
      {(links.appStoreUrl && platform !== "android") || (links.playStoreUrl && platform !== "ios") || intent ? (
        <div className="panel" style={{ textAlign: "left", maxWidth: 520 }}>
          <b>アプリでも見られます</b>
          <p className="sub">アプリで、いまと同じメールアドレスでログインしてください。ライブラリに入っています。</p>
          <div className="gift-actions">
            {intent ? <a className="btn small" href={intent}>アプリで開く</a> : null}
            {links.appStoreUrl && platform !== "android" ? <a className="btn ghost small" href={links.appStoreUrl} rel="noopener noreferrer">App Store</a> : null}
            {links.playStoreUrl && platform !== "ios" && !intent ? <a className="btn ghost small" href={links.playStoreUrl} rel="noopener noreferrer">Google Play</a> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
