"use client";
import {
  formatYen, GIFT_CARD_LABEL, GIFT_CHECKOUT_EXPIRES_MINUTES, GIFT_STATE_LABEL, type GiftCard, type GiftProduct, giftShareText, isUuid, lineShareUrl, type SentGift,
} from "@mimii/domain";
import { useEffect, useRef, useState } from "react";
import { Art } from "../components";
import { Icon } from "../icons";
import { api, ApiError } from "./api";
import { useAuth } from "./auth";
import { giftErrorText } from "./GiftForm";

const date = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("ja-JP", { year: "numeric", month: "long", day: "numeric" }) : "—");

/** The card as the recipient sees it. */
export function GiftCardView({ card, senderName, message, product }: { card: GiftCard; senderName: string | null; message: string | null; product: GiftProduct }) {
  return (
    <div className="gift-card">
      <div className="gift-card-head"><Icon name="gift" size={20} />{card === "simple" ? "プレゼント" : GIFT_CARD_LABEL[card]}</div>
      <b style={{ fontSize: 18 }}>{senderName ? `${senderName}さんからのプレゼント` : "プレゼントが届いています"}</b>
      {message ? <p className="gift-card-msg">{message}</p> : null}
      <div className="gift-item">
        <Art src={product.artworkUrl} alt="" seed={product.title} />
        <div style={{ display: "grid", gap: 2, minWidth: 0 }}>
          <b>{product.title}</b>
          <span className="sub">{product.castName}</span>
        </div>
      </div>
    </div>
  );
}

/** /gifts — the gifts this account sent. */
export function GiftList() {
  const { ready, signedIn } = useAuth();
  const [items, setItems] = useState<SentGift[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    api<{ items: SentGift[] }>("GET", "/v1/gifts/sent").then((r) => live && setItems(r.items)).catch((e) => live && setError(giftErrorText(e)));
    return () => { live = false; };
  }, [signedIn]);
  if (!ready) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (!signedIn) return <div className="panel"><p>ログインすると、送ったプレゼントを確認できます。</p><a className="btn" href="/login?next=%2Fgifts">ログイン</a></div>;
  if (error) return <p className="error" role="alert">{error}</p>;
  if (!items) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (items.length === 0) return <p className="sub">まだプレゼントを送っていません。作品ページの「プレゼントする」から贈れます。</p>;
  return (
    <ul className="rows">
      {items.map((g) => (
        <li key={g.orderId}>
          <a className="row" href={`/gifts/${g.orderId}`}>
            <Art src={g.product.artworkUrl} alt="" seed={g.product.title} />
            <span style={{ display: "grid", gap: 2, minWidth: 0 }}>
              <b>{g.product.title}</b>
              <span className="sub">{`${date(g.createdAt)}・${GIFT_STATE_LABEL[g.state]}`}</span>
            </span>
            <span className="sub">{g.amount == null ? "" : formatYen(g.amount)}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Poll schedule (ms) while the payment is being confirmed, as on the purchase confirmation page. */
const DELAYS = [800, 1500, 2000, 3000, 3000, 5000, 5000, 8000, 8000, 10000, 10000, 15000];

/**
 * /gifts/:id — after Stripe and from the list. Returning from Stripe proves nothing: the server
 * verifies the payment; the link appears only once it has.
 */
/** Short headings for the gift page (the list uses the longer GIFT_STATE_LABEL). */
const SENT_HEADING: Record<SentGift["state"], string> = {
  unpaid: "お支払いを確認しています",
  ready: "リンクができました",
  claimed: "受け取られました",
  returned: "プレゼントが戻ってきました",
  expired: "受け取りの期限が過ぎました",
  canceling: "取り消しました",
  kept: "ライブラリに入れました",
  refunded: "返金しました",
  closed: "お支払いは完了していません",
  on_hold: "確認中です",
};

export function GiftSentView({ orderId, brandName }: { orderId: string; brandName: string }) {
  const { ready, signedIn } = useAuth();
  const [g, setG] = useState<SentGift | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [round, setRound] = useState(0);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (!ready || !signedIn) return;
    if (!isUuid(orderId)) return setError("プレゼントが見つかりません。");
    let live = true;
    setSlow(false);
    setChecking(true);
    (async () => {
      // The last failure is kept: if no answer ever came, it is shown with a retry instead of a spinner.
      let lastError: string | null = null;
      for (let i = 0; i <= DELAYS.length && live; i++) {
        try {
          const r = await api<SentGift>("GET", `/v1/gifts/sent/${orderId}`);
          if (!live) return;
          setG(r);
          setError(null);
          lastError = null;
          if (r.state !== "unpaid") return setChecking(false);
        } catch (e) {
          if (!live) return;
          if (e instanceof ApiError && e.status === 404) {
            setChecking(false);
            return setError("このプレゼントは見つかりませんでした。贈ったアカウントでログインしているか確認してください。");
          }
          if (e instanceof ApiError && e.status === 401) {
            setChecking(false);
            return setError("ログインの有効期限が切れました。もう一度ログインしてください。");
          }
          lastError = giftErrorText(e);
        }
        const d = DELAYS[i];
        if (d === undefined) break;
        await new Promise((r) => setTimeout(r, d));
      }
      if (!live) return;
      setChecking(false);
      if (lastError) setError(lastError);
      setSlow(true);
    })();
    return () => { live = false; };
  }, [ready, signedIn, orderId, round]);

  // A new state gets a new heading: move focus there so it is announced.
  const state = g?.state;
  const shownState = useRef<string | null>(null);
  useEffect(() => {
    if (!state) return;
    if (shownState.current && shownState.current !== state) heading.current?.focus();
    shownState.current = state;
  }, [state]);

  async function act(action: "reissue" | "cancel" | "keep", confirmText: string) {
    if (!window.confirm(confirmText)) return;
    setBusy(true);
    setError(null);
    setCopied(false);
    setNotice(null);
    try {
      const next = await api<SentGift>("POST", `/v1/gifts/sent/${orderId}/${action}`, {});
      setG(next);
      if (action === "reissue") {
        setNotice("新しいリンクを作りました。これまでのリンクは使えません。");
        heading.current?.focus();
      }
    } catch (e) {
      setError(giftErrorText(e));
    }
    setBusy(false);
  }

  if (!ready) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (!signedIn) return <div className="panel"><p>贈ったアカウントでログインしてください。</p><a className="btn" href={`/login?next=${encodeURIComponent(`/gifts/${orderId}`)}`}>ログイン</a></div>;
  if (!g) {
    if (error) {
      return (
        <div className="panel">
          <h1 className="gift-h">プレゼントを表示できませんでした</h1>
          <p className="note warn" role="alert">{error}</p>
          {checking ? null : <button className="btn ghost" type="button" onClick={() => { setError(null); setRound((r) => r + 1); }}>もう一度読み込む</button>}
        </div>
      );
    }
    return <div className="center" aria-live="polite"><div className="spinner" /><h1 className="gift-h">読み込んでいます</h1></div>;
  }

  // A closed payment screen is canceled by Stripe after GIFT_CHECKOUT_EXPIRES_MINUTES; after ~10 minutes
  // an unpaid gift is more likely abandoned than slow, so the text says nothing is charged.
  const oldUnpaid = g.state === "unpaid" && Date.now() - new Date(g.createdAt).getTime() > 10 * 60_000;

  const share = g.link ? giftShareText(brandName, g.senderName, g.link) : null;
  return (
    <div className="panel">
      <h1 className="gift-h" ref={heading} tabIndex={-1}>{SENT_HEADING[g.state]}</h1>
      <GiftCardView card={g.card} senderName={g.senderName} message={g.message} product={g.product} />

      {g.state === "unpaid" ? (
        <div aria-live="polite">
          {oldUnpaid ? (
            <p>{`お支払いがまだ確認できていません。お支払いの途中で画面を閉じた場合は、およそ${GIFT_CHECKOUT_EXPIRES_MINUTES}分で自動的に取り消され、料金はかかりません。お支払いが完了していれば、数分以内にリンクができます。`}</p>
          ) : slow ? (
            <p>お支払いの確認に時間がかかっています。お支払いが完了していれば、数分以内にリンクができます。二重に支払う必要はありません。</p>
          ) : <p className="sub">お支払いが確認できると、ここに受け取り用のリンクができます。</p>}
          {slow || oldUnpaid ? (
            <button className="btn" type="button" disabled={checking} onClick={() => { setError(null); setRound((r) => r + 1); }}>
              {checking ? "確認しています…" : "もう一度確認する"}
            </button>
          ) : null}
        </div>
      ) : null}

      {g.state === "ready" && g.link && share ? (
        <>
          <p>このリンクを相手に送ってください。リンクを開いてログインした人が受け取れます。受け取られるまで、リンクは他の人に見せないでください。</p>
          <div className="gift-actions">
            <a className="btn" href={lineShareUrl(share)} target="_blank" rel="noopener noreferrer">LINEで送る</a>
            {typeof navigator !== "undefined" && "share" in navigator ? (
              <button className="btn ghost" type="button" onClick={() => void navigator.share({ text: share }).catch(() => undefined)}>ほかのアプリで送る</button>
            ) : null}
            <button className="btn ghost" type="button" onClick={() => void navigator.clipboard.writeText(share).then(() => setCopied(true), () => setCopied(false))}>
              {copied ? "コピーしました" : "リンクをコピー"}
            </button>
          </div>
          {notice ? <p className="note" role="status">{notice}</p> : null}
          <p className="sub" id="gift-link-label">受け取り用のリンク</p>
          <p className="gift-link" aria-describedby="gift-link-label">{g.link}</p>
          <p className="sub">{`受け取り期限：${date(g.expiresAt)}`}</p>
        </>
      ) : null}

      {g.state === "claimed" ? <p>{`${date(g.claimedAt)}に受け取られました。`}</p> : null}
      {g.state === "returned" ? <p>相手がすでにこの作品を持っていたため、プレゼントが戻ってきました。ご自分のライブラリに入れるか、取り消して返金を受けられます。</p> : null}
      {g.state === "expired" ? <p>受け取りの期限が過ぎました。ご自分のライブラリに入れるか、取り消して返金を受けられます。</p> : null}
      {g.state === "canceling" ? <p>取り消しを受け付けました。カード会社を通じて返金します（反映まで数日かかることがあります）。</p> : null}

      <dl className="kv">
        <dt>金額</dt><dd>{g.amount == null ? "—" : formatYen(g.amount)}</dd>
        <dt>お支払い日</dt><dd>{date(g.paidAt)}</dd>
        <dt>注文番号</dt><dd>{g.orderId}</dd>
      </dl>

      <div className="gift-actions">
        {g.state === "ready" ? (
          <button className="btn ghost small" type="button" disabled={busy}
            onClick={() => void act("reissue", "新しいリンクを作ります。これまでのリンクは使えなくなります。よろしいですか？")}>リンクを作り直す</button>
        ) : null}
        {g.state === "returned" || g.state === "expired" ? (
          <button className="btn small" type="button" disabled={busy}
            onClick={() => void act("keep", "このプレゼントをご自分のライブラリに入れます。入れた後は返金できません。よろしいですか？")}>自分のライブラリに入れる</button>
        ) : null}
        {g.state === "ready" || g.state === "returned" || g.state === "expired" ? (
          <button className="btn ghost small" type="button" disabled={busy}
            onClick={() => void act("cancel", "プレゼントを取り消して返金を申し込みます。リンクは使えなくなります。よろしいですか？")}>取り消して返金を受ける</button>
        ) : null}
      </div>
      {error ? <p className="error" role="alert">{error}</p> : null}
      <a className="sub" href="/gifts">送ったプレゼントの一覧</a>
    </div>
  );
}
