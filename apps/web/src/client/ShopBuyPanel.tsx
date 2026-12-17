"use client";
import { formatYen, type ShopItemView, shopReturnSummary } from "@mimii/domain";
import { useMemo, useState } from "react";
import { api, ApiError } from "./api";
import { useAuth } from "./auth";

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
    if (e.reason === "not_for_sale" || e.status === 409) return "この商品は現在販売していません。";
    if (e.status === 429) return "操作が続いたため、少し待ってからお試しください。";
    if (e.status === 503) return "決済サービスにつながりません。少し待ってからお試しください。";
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

  if (i.status !== "on_sale") {
    return <div className="panel"><p>{i.status === "upcoming" ? "販売開始前です。" : i.status === "sold_out" ? "完売しました。" : "販売は終了しました。"}</p></div>;
  }
  if (!ready) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (!signedIn) {
    return (
      <div className="panel">
        <p>{lottery ? "くじを引くにはログインが必要です。" : "購入にはログインが必要です。"}</p>
        <a className="btn" href={`/login?next=${encodeURIComponent(`/shop/${i.slug}`)}`}>ログインして続ける</a>
      </div>
    );
  }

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
        <dt>支払方法</dt><dd>クレジットカード等（Stripe の決済画面で選択）</dd>
        {physical ? <><dt>お届け</dt><dd>{`${i.shipsNote || "ご注文から2週間以内に発送"}・住所は決済画面で入力`}</dd></> : <><dt>お渡し</dt><dd>お支払いの確認後すぐ</dd></>}
        <dt>返品・キャンセル</dt><dd>{shopReturnSummary(i.kind, physical)}</dd>
      </dl>
      {lottery ? (
        <label className="agree">
          <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
          <span>景品はランダムに決まり、選べないことと、上の返品・キャンセルの条件を確認しました。</span>
        </label>
      ) : null}
      <button className="btn" type="button" disabled={busy || (lottery && !agreed)} onClick={pay}>
        {busy ? "決済画面へ移動しています…" : lottery ? `${qty}回引く（決済へ）` : "購入手続きへ"}
      </button>
      {error ? <p className="note warn" role="alert">{error}</p> : null}
      <p className="sub">購入手続きを始めると、45分間{lottery ? "くじ" : "在庫"}を確保します。お支払いがなければ自動で戻ります。</p>
    </div>
  );
}
