"use client";
import { birthYears, formatYen, type ShopBuyerStatus, type ShopItemView, shopMinorLimitNote, shopReturnSummary } from "@mimii/domain";
import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api";
import { useAuth } from "./auth";
import { addToCart } from "./cart";
import { Ja } from "./Ja";
import { LoginPrompt } from "./ui";

type Props = {
  item: Pick<ShopItemView, "id" | "slug" | "title" | "kind" | "lotteryMode" | "priceJpy" | "shippingJpy" | "maxPerOrder" | "stockLeft" | "status" | "shipsNote">;
};

export function shopErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 0) return e.message;
    if (e.status === 401) return "ログインの有効期限が切れました。もう一度ログインしてください。";
    if (e.reason === "sold_out") return "残りが足りません。数を減らすか、しばらくしてからもう一度お試しください（購入手続き中の分が戻ることがあります）。";
    if (e.reason === "too_many_open_orders") return "購入手続き中のご注文が3件あります。お支払いを済ませるか、45分ほど待ってからお試しください。";
    if (e.reason === "checkout_closed") return "この購入手続きは終了しました。ページを読み込み直してください。";
    if (e.reason === "age_required") return "くじを引く前に、生年月を登録してください。";
    if (e.reason === "minor_limit") return "今月のくじの上限を超えるため、購入できません（18歳未満の方の上限）。回数を減らすか、来月までお待ちください。";
    if (e.reason === "age_locked") return "生年月はすでに登録されています。誤りがあるときはお問い合わせ窓口にご連絡ください。";
    if (e.reason === "not_for_sale" || e.status === 409) return "この商品は現在販売していません。";
    if (e.status === 429) return "操作が続いたため、少し待ってからお試しください。";
    if (e.status === 503) return "お支払いのサービスにつながりません。少し待ってからお試しください。";
  }
  return "うまくいきませんでした。もう一度お試しください。";
}

/** Quantity + total + hand-off to Stripe Checkout. The server recomputes every amount. */
export function ShopBuyPanel({ item: i }: Props) {
  const { ready, signedIn } = useAuth();
  const max = Math.max(1, Math.min(i.maxPerOrder, i.stockLeft));
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [buyer, setBuyer] = useState<ShopBuyerStatus | null>(null);
  const [buyerError, setBuyerError] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  // One key per quantity on this visit: double clicks reuse the same checkout.
  const keys = useMemo(() => new Map<number, string>(), []);
  const keyFor = (q: number) => {
    let k = keys.get(q);
    if (!k) {
      k = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random()}`;
      keys.set(q, k);
    }
    return k;
  };
  const physical = i.kind === "goods" || i.lotteryMode === "physical";
  const lottery = i.kind === "lottery";
  const total = i.priceJpy * qty + (physical ? i.shippingJpy : 0);
  // Lotteries: the birth month first, and the monthly cap for minors (B37). The server checks both.
  useEffect(() => {
    if (!lottery || !ready || !signedIn) return;
    api<ShopBuyerStatus>("GET", "/v1/shop/buyer").then(setBuyer, () => setBuyerError(true));
  }, [lottery, ready, signedIn]);
  const overLimit = buyer?.remainingJpy != null && total > buyer.remainingJpy;

  if (i.status !== "on_sale") {
    return <div className="panel"><p>{i.status === "upcoming" ? "販売開始前です。" : i.status === "sold_out" ? "完売しました。" : "販売は終了しました。"}</p></div>;
  }
  if (!ready) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (!signedIn) {
    return <LoginPrompt next={`/shop/${i.slug}`} reason={lottery ? "くじを引くには、ログインしてください。当たった景品はそのアカウントで開けます。" : "購入するには、ログインしてください。ご注文の状況はそのアカウントで確認できます。"} />;
  }

  if (lottery && !buyer) {
    return buyerError
      ? <div className="panel"><p className="note warn">読み込めませんでした。ページを読み込み直してください。</p></div>
      : <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  }
  if (lottery && buyer && !buyer.birthMonth) return <BirthMonthForm onDone={setBuyer} />;

  async function pay() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ url: string; orderId: string }>("POST", "/v1/shop/checkout", { itemId: i.id, quantity: qty, idempotencyKey: keyFor(qty) });
      window.location.assign(r.url);
    } catch (e) {
      setError(shopErrorText(e));
      setBusy(false);
    }
  }

  return (
    <div className="panel" style={{ maxWidth: 560 }}>
      <label className="qty">
        <span>{lottery ? "回数" : "数量"}</span>
        <select value={qty} onChange={(e) => setQty(Number(e.target.value))} disabled={busy}>
          {Array.from({ length: max }, (_, n) => n + 1).map((n) => <option key={n} value={n}>{lottery ? `${n}回` : `${n}点`}</option>)}
        </select>
        <span className="sub">{lottery ? `1回のご注文で${i.maxPerOrder}回まで` : `1回のご注文で${i.maxPerOrder}点まで`}</span>
      </label>
      <dl className="kv">
        <dt>{lottery ? "くじ代" : "商品代"}</dt><dd>{`${formatYen(i.priceJpy)} × ${qty}`}</dd>
        {physical ? <><dt>送料</dt><dd>{formatYen(i.shippingJpy)}</dd></> : null}
        <dt>お支払い金額</dt><dd><span className="price">{formatYen(total)}</span> <span className="sub">税込</span></dd>
        <dt>支払方法</dt><dd>クレジットカード等（Stripe のお支払い画面で選択）</dd>
        {physical ? <><dt>お届け</dt><dd>{`${i.shipsNote || "ご注文から2週間以内に発送"}・住所はお支払い画面で入力`}</dd></> : <><dt>お渡し</dt><dd>お支払いの確認後すぐ</dd></>}
        <dt>返品・キャンセル</dt><dd>{shopReturnSummary(i.kind, physical)}</dd>
      </dl>
      {lottery ? (
        <label className="agree">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>景品はランダムに決まり、選べないことと、上の返品・キャンセルの条件を確認しました。</span>
        </label>
      ) : null}
      {buyer?.minor && buyer.remainingJpy != null ? (
        <p className={overLimit ? "note warn" : "sub"} role={overLimit ? "alert" : undefined}>
          {`今月くじに使えるのは、あと${formatYen(buyer.remainingJpy)}です（18歳未満の方の上限${formatYen(buyer.monthlyLimitJpy ?? 0)}／月）。`}
          {overLimit ? "回数を減らしてください。" : ""}
        </p>
      ) : null}
      <div className="cta">
        <button className="btn" type="button" disabled={busy || (lottery && !agreed) || overLimit} onClick={pay}>
          {busy ? "お支払い画面へ移動しています…" : lottery ? `${qty}回引く（お支払いへ）` : "購入手続きへ"}
        </button>
        {!lottery ? (
          <button className="btn ghost" type="button" disabled={busy} onClick={() => {
            const r = addToCart(i.id, qty, Math.min(i.maxPerOrder, i.stockLeft));
            setAdded(r === "full" ? "カートがいっぱいです（10種類まで）。" : r === "capped" ? `カートに入れました（1回のご注文で${i.maxPerOrder}点までのため、数を調整しました）。` : "カートに入れました。");
          }}>カートに入れる</button>
        ) : null}
      </div>
      {added ? <p className="sub" role="status">{added} <a className="nowrap" href="/shop/cart" style={{ textDecoration: "underline" }}>カートを見る</a><Ja>（ほかのグッズと送料1回でまとめて購入できます）</Ja></p> : null}
      {error ? <p className="note warn" role="alert">{error}</p> : null}
      <p className="sub"><Ja>{`購入手続きを始めると、45分間${lottery ? "くじ" : "在庫"}を確保します。お支払いがなければ自動で戻ります。`}</Ja></p>
    </div>
  );
}

/** Before the first lottery: the buyer's birth year and month, declared once (B37). */
function BirthMonthForm({ onDone }: { onDone: (s: ShopBuyerStatus) => void }) {
  const [year, setYear] = useState("");
  const [month, setMonth] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      onDone(await api<ShopBuyerStatus>("PUT", "/v1/shop/buyer", { birthMonth: `${year}-${month.padStart(2, "0")}` }));
    } catch (e) {
      setError(e instanceof ApiError && e.status === 400 ? "生年月を確認してください。" : shopErrorText(e));
      setBusy(false);
    }
  }
  return (
    <div className="panel" style={{ maxWidth: 560 }}>
      <h2>生年月の登録</h2>
      <p>くじを引く前に、生まれた年と月を登録してください。</p>
      <p className="sub">{shopMinorLimitNote()}登録した生年月は変更できません（誤りはお問い合わせ窓口へ）。くじの上限の確認のためだけに使います。</p>
      <div className="btn-row">
        <label className="qty">
          <span>年</span>
          <select value={year} onChange={(e) => setYear(e.target.value)} disabled={busy}>
            <option value="">選択</option>
            {birthYears().map((y) => <option key={y} value={y}>{`${y}年`}</option>)}
          </select>
        </label>
        <label className="qty">
          <span>月</span>
          <select value={month} onChange={(e) => setMonth(e.target.value)} disabled={busy}>
            <option value="">選択</option>
            {Array.from({ length: 12 }, (_, n) => n + 1).map((m) => <option key={m} value={m}>{`${m}月`}</option>)}
          </select>
        </label>
      </div>
      <div className="cta"><button className="btn" type="button" disabled={busy || !year || !month} onClick={save}>{busy ? "登録しています…" : "登録して続ける"}</button></div>
      {error ? <p className="note warn" role="alert">{error}</p> : null}
    </div>
  );
}
