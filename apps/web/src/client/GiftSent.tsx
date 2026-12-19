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
import { Ja } from "./Ja";
import { EmptyState, formatDateJa as date, LoginPrompt, Tag, type TagTone } from "./ui";

/** Gift states as tags (W52): received = done; came back / expired / on hold need the sender = caution. */
const GIFT_TONE: Record<SentGift["state"], TagTone> = {
  unpaid: "neutral", ready: "neutral", claimed: "done", returned: "caution", expired: "caution",
  canceling: "neutral", kept: "done", refunded: "neutral", closed: "neutral", on_hold: "caution",
};
/** States where the sender has to choose (keep it or get a refund). */
const NEEDS_ACTION = new Set<SentGift["state"]>(["returned", "expired"]);

/** The card as the recipient sees it. */
export function GiftCardView({ card, senderName, message, product }: { card: GiftCard; senderName: string | null; message: string | null; product: GiftProduct }) {
  return (
    <div className="gift-card">
      <div className="gift-card-head"><Icon name="gift" size={20} />{card === "simple" ? "プレゼント" : GIFT_CARD_LABEL[card]}</div>
      <b style={{ fontSize: 18 }}><Ja>{senderName ? `${senderName}さんからのプレゼント` : "プレゼントが届いています"}</Ja></b>
      {message ? <p className="gift-card-msg"><Ja>{message}</Ja></p> : null}
      <div className="gift-item">
        <Art src={product.artworkUrl} alt="" seed={product.title} kind={product.kind} />
        <div style={{ display: "grid", gap: 2, minWidth: 0 }}>
          <b><Ja>{product.title}</Ja></b>
          <span className="sub"><Ja>{product.castName}</Ja></span>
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
  if (!signedIn) return <LoginPrompt next="/gifts" reason="送ったプレゼントの受け取り状況は、贈ったアカウントでログインすると確認できます。" />;
  if (error) return <p className="note warn" role="alert">{error}</p>;
  if (!items) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (items.length === 0) return <EmptyState text="まだプレゼントを送っていません。作品ページの「プレゼントする」から贈れます。" href="/" action="作品を探す" />;
  return (
    <ul className="rows">
      {items.map((g) => (
        <li key={g.orderId}>
          <a className="row" href={`/gifts/${g.orderId}`}>
            <Art src={g.product.artworkUrl} alt="" seed={g.product.title} kind={g.product.kind} />
            <span style={{ display: "grid", gap: 4, minWidth: 0 }}>
              <b>{g.product.title}</b>
              <span className="row-meta">
                <Tag tone={GIFT_TONE[g.state]}>{GIFT_STATE_LABEL[g.state]}</Tag>
                <span>{date(g.createdAt)}</span>
              </span>
              {NEEDS_ACTION.has(g.state) ? <span className="sub" style={{ color: "var(--text)" }}><Ja>ライブラリに入れるか、返金を受けるかを選んでください。</Ja></span> : null}
            </span>
            <span className="sub nowrap">{g.amount == null ? "" : formatYen(g.amount)}</span>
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
  if (!signedIn) return <LoginPrompt level={1} next={`/gifts/${orderId}`} reason="贈ったアカウントでログインすると、プレゼントの状況と受け取り用のリンクを確認できます。" />;
  if (!g) {
    if (error) {
      return (
        <div className="panel">
          <h1 className="gift-h">プレゼントを表示できませんでした</h1>
          <p className="note warn" role="alert">{error}</p>
          {checking ? null : <div className="cta"><button className="btn ghost" type="button" onClick={() => { setError(null); setRound((r) => r + 1); }}>もう一度読み込む</button></div>}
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
      <h1 className="gift-h" ref={heading} tabIndex={-1}><Ja>{SENT_HEADING[g.state]}</Ja></h1>
      <GiftCardView card={g.card} senderName={g.senderName} message={g.message} product={g.product} />

      {g.state === "unpaid" ? (
        <div aria-live="polite">
          {oldUnpaid ? (
            <p>{`お支払いがまだ確認できていません。お支払いの途中で画面を閉じた場合は、およそ${GIFT_CHECKOUT_EXPIRES_MINUTES}分で自動的に取り消され、料金はかかりません。お支払いが完了していれば、数分以内にリンクができます。`}</p>
          ) : slow ? (
            <p>お支払いの確認に時間がかかっています。お支払いが完了していれば、数分以内にリンクができます。二重に支払う必要はありません。</p>
          ) : <p className="sub">お支払いが確認できると、ここに受け取り用のリンクができます。</p>}
          {slow || oldUnpaid ? (
            <div className="cta" style={{ marginTop: 16 }}>
              <button className="btn" type="button" disabled={checking} onClick={() => { setError(null); setRound((r) => r + 1); }}>
                {checking ? "確認しています…" : "もう一度確認する"}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {g.state === "ready" && g.link && share ? (
        <>
          <p><Ja>このリンクを相手に送ってください。リンクを開いてログインした人が受け取れます。受け取られるまで、リンクは他の人に見せないでください。</Ja></p>
          {/* W53: the main ways to send on top, one width */}
          <div className="cta">
            <a className="btn" href={lineShareUrl(share)} target="_blank" rel="noopener noreferrer">LINEで送る</a>
            <button className="btn ghost" type="button" onClick={() => void navigator.clipboard.writeText(share).then(() => setCopied(true), () => setCopied(false))}>
              {copied ? "コピーしました" : "リンクをコピー"}
            </button>
            {typeof navigator !== "undefined" && "share" in navigator ? (
              <button className="btn ghost" type="button" onClick={() => void navigator.share({ text: share }).catch(() => undefined)}>ほかのアプリで送る</button>
            ) : null}
          </div>
          {notice ? <p className="note" role="status">{notice}</p> : null}
          <p className="sub" id="gift-link-label">受け取り用のリンク</p>
          <p className="gift-link" aria-describedby="gift-link-label">{g.link}</p>
          <p className="sub">{`受け取り期限：${date(g.expiresAt)}`}</p>
        </>
      ) : null}

      {g.state === "claimed" ? <p><Ja>{`${date(g.claimedAt)}に受け取られました。`}</Ja></p> : null}
      {g.state === "returned" ? <p className="note caution"><Ja>相手がすでにこの作品を持っていたため、プレゼントが戻ってきました。ご自分のライブラリに入れるか、取り消して返金を受けられます。</Ja></p> : null}
      {g.state === "expired" ? <p className="note caution"><Ja>受け取りの期限が過ぎました。ご自分のライブラリに入れるか、取り消して返金を受けられます。</Ja></p> : null}
      {g.state === "canceling" ? <p><Ja>取り消しを受け付けました。カード会社を通じて返金します（反映まで数日かかることがあります）。</Ja></p> : null}

      <dl className="kv">
        <dt>金額</dt><dd>{g.amount == null ? "—" : formatYen(g.amount)}</dd>
        <dt>お支払い日</dt><dd>{date(g.paidAt)}</dd>
        <dt>注文番号</dt><dd>{g.orderId}</dd>
      </dl>

      {g.state === "ready" ? (
        <div className="cta">
          <button className="btn ghost" type="button" disabled={busy}
            onClick={() => void act("reissue", "新しいリンクを作ります。これまでのリンクは使えなくなります。よろしいですか？")}>リンクを作り直す</button>
        </div>
      ) : null}
      {g.state === "returned" || g.state === "expired" ? (
        <div className="cta">
          <button className="btn" type="button" disabled={busy}
            onClick={() => void act("keep", "このプレゼントをご自分のライブラリに入れます。入れた後は返金できません。よろしいですか？")}>自分のライブラリに入れる</button>
        </div>
      ) : null}
      {error ? <p className="error" role="alert">{error}</p> : null}
      {/* money goes back: a danger button, apart and below the others, confirmed before it runs (rule 2, W53) */}
      {g.state === "ready" || g.state === "returned" || g.state === "expired" ? (
        <div className="danger-zone">
          <div className="cta">
            <button className="btn danger" type="button" disabled={busy}
              onClick={() => void act("cancel", "プレゼントを取り消して返金を申し込みます。リンクは使えなくなります。よろしいですか？")}>取り消して返金を受ける</button>
          </div>
          <p className="sub"><Ja>受け取られる前なら、取り消して全額を返金します。</Ja></p>
        </div>
      ) : null}
      <a className="sub" href="/gifts" style={{ textDecoration: "underline", justifySelf: "start" }}>送ったプレゼントの一覧</a>
    </div>
  );
}
