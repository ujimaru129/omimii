"use client";
import { formatYen, GIFT_CARD_LABEL, GIFT_CHECKOUT_EXPIRES_MINUTES, GIFT_EXPIRY_DAYS, GIFT_MESSAGE_MAX, GIFT_SENDER_NAME_MAX, GiftCard } from "@mimii/domain";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "../icons";
import { api, ApiError, errorText } from "./api";
import { useAuth } from "./auth";
import { Ja } from "./Ja";
import { LoginPrompt } from "./ui";

type Props = { product: { id: string; slug: string; title: string; kind: string; purchasable: boolean; price: number | null } };

export function giftErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.reason === "gift_limit") return "一度に贈れるプレゼントの上限に達しました。受け取られるのを待つか、時間をおいてお試しください。";
    if (e.reason === "too_many_open_orders") return `お支払いが終わっていないプレゼントがあります。閉じたお支払い画面は${GIFT_CHECKOUT_EXPIRES_MINUTES}分ほどで取り消されます。その後にお試しください。`;
    if (e.reason === "gift_state") return "このプレゼントは今の状態では操作できません。画面を読み込み直してください。";
    if (e.reason === "already_owned") return "この作品はすでにお持ちです。プレゼントを取り消すと返金されます。";
    if (e.reason === "not_for_sale") return "この作品は現在販売していません。";
    if (e.status === 400) return "入力内容を確認してください。";
  }
  return errorText(e);
}

/**
 * Gift checkout (ADR-0032). The last screen before payment shows what 特商法 requires (item, price,
 * payment, delivery, cancellation) and how a gift differs from a purchase. Card payment only.
 */
export function GiftForm({ product: p }: Props) {
  const { ready, signedIn, email } = useAuth();
  const [card, setCard] = useState<GiftCard>("thanks");
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idempotencyKey = useMemo(() => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random()}`), []);
  // Coming back from the payment screen with the browser's back button can restore this page as it was
  // (busy): make the button usable again.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) setBusy(false); };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  if (!ready) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (!signedIn) {
    return <LoginPrompt next={`/gift/new/${p.slug}`} reason="贈ったプレゼントの受け取り状況は、ログインしたアカウントで確認できます。" />;
  }
  if (!p.purchasable || p.price == null) return <p className="note warn">この作品は現在販売していません。</p>;
  const price = p.price;

  async function pay() {
    const sender = name.trim();
    if (!sender) return setError("送り主の名前を入力してください（相手に表示されます）。");
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ url: string; orderId: string }>("POST", "/v1/gifts", {
        productId: p.id, idempotencyKey, senderName: sender, card, ...(message.trim() ? { message } : {}),
      });
      window.location.assign(r.url);
    } catch (e) {
      setError(giftErrorText(e));
      setBusy(false);
    }
  }

  return (
    <div className="panel">
      <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend style={{ marginBottom: 8, fontSize: 14 }}>カードの種類</legend>
        <div className="chips" role="radiogroup">
          {GiftCard.options.map((c) => (
            <label key={c} className={`chip${card === c ? " on" : ""}`}>
              <input type="radio" name="card" value={c} checked={card === c} onChange={() => setCard(c)} className="visually-hidden" />
              {GIFT_CARD_LABEL[c]}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="field">
        <label htmlFor="gift-name">送り主の名前（相手に表示されます）</label>
        <input id="gift-name" className="input" value={name} maxLength={GIFT_SENDER_NAME_MAX} onChange={(e) => setName(e.target.value)} placeholder="ニックネームでも大丈夫です" autoComplete="nickname" />
      </div>
      <div className="field">
        <label htmlFor="gift-message">{`メッセージ（任意・${GIFT_MESSAGE_MAX}文字まで）`}</label>
        <textarea id="gift-message" className="input" rows={4} style={{ paddingTop: 10, paddingBottom: 10 }} value={message} maxLength={GIFT_MESSAGE_MAX}
          onChange={(e) => setMessage(e.target.value)} />
        <span className="sub" aria-live="polite">{`${message.length}/${GIFT_MESSAGE_MAX}`}</span>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 16 }}>
        <span>お支払い金額</span>
        <span><span className="price">{formatYen(price)}</span> <span className="sub">税込</span></span>
      </div>
      <dl className="kv">
        <dt>商品</dt><dd>{`${p.title}（1点・プレゼント用。${p.kind === "photobook" ? "デジタル写真集" : p.kind === "premium" ? "デジタル写真集とデジタル音声" : "デジタル音声"}）`}</dd>
        <dt>支払方法</dt><dd>クレジットカード（Stripe のお支払い画面で入力）</dd>
        <dt>支払時期</dt><dd>お支払い画面で支払いを完了した時点</dd>
        <dt>お渡し方法</dt><dd>お支払いの後に受け取り用のリンクができます。LINE などで相手に送ってください。相手がリンクを開き、ログインして「受け取る」を押した時点で、相手のライブラリに追加されます（相手がすでに持っている場合は受け取れず、戻ってきます）。</dd>
        <dt>受け取り期限</dt><dd>{`お支払いから${GIFT_EXPIRY_DAYS}日。期限までに受け取られなかった場合や、相手がすでに持っていて戻ってきた場合は、ご自分のライブラリに入れるか、取り消して返金を受けられます。`}</dd>
        <dt>取り消し・返金</dt><dd>受け取られる前なら取り消して全額返金します。受け取られた後は、法令で認められる場合を除き返金できません。</dd>
        <dt>アカウント</dt><dd>{email ?? "ログイン中"}</dd>
      </dl>
      <div className="cta">
        <button className="btn" type="button" onClick={() => void pay()} disabled={busy}>
          <Icon name="lock" size={18} />{busy ? "お支払い画面を準備中…" : `${formatYen(price)}を支払ってプレゼントする`}
        </button>
      </div>
      {error ? <p className="error" role="alert">{error}</p> : null}
      <p className="sub">
        <Ja>ボタンを押すと Stripe のお支払い画面に移動します。カード情報は当サービスでは保存しません。</Ja>
        <Ja>購入の前に</Ja><a className="nowrap" href="/legal/terms" style={{ textDecoration: "underline" }}>利用規約</a>と<a href="/legal/tokushoho" style={{ textDecoration: "underline" }}><Ja>特定商取引法に基づく表記</Ja></a><Ja>をご確認ください。</Ja>
      </p>
    </div>
  );
}
