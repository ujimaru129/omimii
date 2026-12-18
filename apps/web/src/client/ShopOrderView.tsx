"use client";
import { formatYen, isUuid, type ShopOrderListResponse, type ShopOrderView } from "@mimii/domain";
import { useEffect, useState } from "react";
import { FULFILMENT_LABEL, ORDER_STATUS_LABEL } from "../shop";
import { api, ApiError } from "./api";
import { useAuth } from "./auth";
import { clearPaidCart } from "./cart";

const DELAYS = [800, 1500, 2000, 3000, 3000, 5000, 5000, 8000, 8000, 10000, 10000, 15000];

/**
 * Stripe success_url for goods / lotteries. Coming back here proves nothing: it shows "確認中" until
 * the server has verified the payment, then the order — and for a lottery, what was drawn.
 */
export function ShopOrderDetail({ orderId }: { orderId: string }) {
  const { ready, signedIn } = useAuth();
  const [order, setOrder] = useState<ShopOrderView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [slow, setSlow] = useState(false);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    if (!ready) return;
    if (!signedIn) return setError("ログインが必要です。購入したアカウントでログインすると確認できます。");
    if (!isUuid(orderId)) return setError("このご注文は見つかりませんでした。");
    let live = true;
    (async () => {
      for (let i = 0; i <= DELAYS.length && live; i++) {
        try {
          const o = await api<ShopOrderView>("GET", `/v1/shop/orders/${orderId}`);
          if (!live) return;
          setOrder(o);
          if (o.status !== "pending") return;
        } catch (e) {
          if (e instanceof ApiError && e.status === 404) return live && setError("このご注文は見つかりませんでした。購入したアカウントでログインしているか確認してください。");
        }
        const d = DELAYS[i];
        if (d === undefined) break;
        await new Promise((r) => setTimeout(r, d));
      }
      if (live) setSlow(true);
    })();
    return () => { live = false; };
  }, [ready, signedIn, orderId]);

  // Bought from the cart and paid: those items leave the cart on this browser.
  useEffect(() => {
    if (order?.cart && order.status === "paid") clearPaidCart(order.cart.cartId, order.cart.orders.map((o) => o.itemId));
  }, [order]);

  if (error) return <div className="panel"><p>{error}</p></div>;
  if (!order || order.status === "pending") {
    return (
      <div className="center" aria-live="polite">
        <div className="spinner" />
        <h1 style={{ fontSize: 28 }}>お支払いを確認しています</h1>
        <p className="sub">{slow ? "確認に時間がかかっています。お支払いが済んでいれば、このあとご注文の一覧に表示されます。二重に支払う必要はありません。" : "数秒で完了します。このページを閉じないでください。"}</p>
        {slow ? <a className="btn ghost" href="/shop/orders">ご注文の一覧へ</a> : null}
      </div>
    );
  }

  const lottery = order.item.kind === "lottery";
  return (
    <div className="panel">
      <p className="eyebrow">{ORDER_STATUS_LABEL[order.status]}</p>
      <h1 style={{ fontSize: 28 }}>{order.item.title}</h1>
      {lottery && order.status === "paid" && order.draws.length > 0 ? (
        revealed ? (
          <section aria-live="polite">
            <h2 style={{ fontSize: 20 }}>{`結果（${order.quantity}回${order.draws.some((d) => d.lastOne) ? "＋ラストワン賞" : ""}）`}</h2>
            <ul className="draws">
              {order.draws.map((d) => (
                <li key={d.seq} className={d.revoked ? "revoked" : undefined}>
                  {d.imageUrl ? <img src={d.imageUrl} alt="" width={64} height={64} /> : <span className="draw-ph" aria-hidden="true" />}
                  <span>{d.lastOne ? <span className="sub">ラストワン賞（箱の最後の1回）</span> : null}<b className="rank">{d.rankLabel}</b><span>{d.title}</span>{d.revoked ? <span className="sub">（返金済み）</span> : null}</span>
                </li>
              ))}
            </ul>
            {order.draws.some((d) => d.digital && !d.revoked) ? <a className="btn" href="/shop/prizes">当たった景品を開く</a> : null}
          </section>
        ) : (
          <button className="btn" type="button" onClick={() => setRevealed(true)}>{`結果を見る（${order.quantity}回）`}</button>
        )
      ) : null}
      {order.status === "needs_support" ? <p className="note warn">お支払いを確認しましたが、在庫の確保が間に合わなかったなどの理由で、担当者が確認しています。返金を含めてメールでご連絡します。</p> : null}
      <dl className="kv">
        <dt>{lottery ? "回数" : "数量"}</dt><dd>{order.quantity}</dd>
        <dt>お支払い金額</dt><dd>{formatYen(order.amount)}</dd>
        {order.fulfilment !== "none" ? <><dt>発送</dt><dd>{`${FULFILMENT_LABEL[order.fulfilment]}${order.fulfilment === "to_ship" && order.shipsNote ? `（${order.shipsNote}）` : ""}`}</dd></> : null}
        {order.tracking ? <><dt>配送</dt><dd><Tracking t={order.tracking} /></dd></> : null}
        {order.shipTo ? <><dt>お届け先</dt><dd>{`〒${order.shipTo.postalCode} ${order.shipTo.address} ${order.shipTo.name} 様`}</dd></> : null}
        <dt>注文番号</dt><dd className="sub">{order.orderId}</dd>
      </dl>
      {order.cart ? (
        <section aria-label="まとめてお支払いしたご注文">
          <h2 style={{ fontSize: 18 }}>まとめてお支払いしたご注文</h2>
          <ul className="cart">
            {order.cart.orders.map((o) => (
              <li key={o.orderId}>
                {o.orderId === order.orderId ? <b>{`${o.title} × ${o.quantity}（このご注文）`}</b> : <a href={`/shop/orders/${o.orderId}`} style={{ textDecoration: "underline" }}>{`${o.title} × ${o.quantity}`}</a>}
              </li>
            ))}
          </ul>
          <p className="sub">{`合計 ${formatYen(order.cart.amount)}（送料 ${formatYen(order.cart.shippingJpy)} を含みます。送料はまとめて1回）。原則として1つの荷物でお届けします。`}</p>
        </section>
      ) : null}
      <a className="btn ghost" href="/shop/orders">ご注文の一覧</a>
    </div>
  );
}

/** Carrier, tracking number (copy) and the carrier's own tracking page (B40). */
function Tracking({ t }: { t: NonNullable<ShopOrderView["tracking"]> }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    if (!t.number) return;
    void navigator.clipboard.writeText(t.number).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <span>
      {t.carrierLabel}
      {t.number ? <>{" "}<span style={{ fontVariantNumeric: "tabular-nums", letterSpacing: "0.04em" }}>{t.number}</span>{" "}<button type="button" className="btn ghost small" onClick={copy}>{copied ? "コピーしました" : "番号をコピー"}</button></> : null}
      {t.trackingPage ? <>{" "}<a href={t.trackingPage} target="_blank" rel="noopener noreferrer">{`${t.carrierLabel}の追跡ページ`}</a></> : null}
    </span>
  );
}

/** The user's shop orders (account → ショップのご注文). */
export function ShopOrderList() {
  const { ready, signedIn } = useAuth();
  const [orders, setOrders] = useState<ShopOrderView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!ready || !signedIn) return;
    api<ShopOrderListResponse>("GET", "/v1/shop/orders").then((r) => setOrders(r.orders)).catch(() => setError("読み込めませんでした。"));
  }, [ready, signedIn]);
  if (!ready) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (!signedIn) return <div className="panel"><p>ログインしていません。</p><a className="btn" href="/login?next=%2Fshop%2Forders">ログイン</a></div>;
  if (error) return <p className="note warn">{error}</p>;
  if (!orders) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  return (
    <section className="section">
      <h1 style={{ fontSize: 32 }}>ショップのご注文</h1>
      {orders.length === 0 ? <p className="sub">ご注文はまだありません。</p> : (
        <ul className="order-list">
          {orders.map((o) => (
            <li key={o.orderId}>
              <a href={`/shop/orders/${o.orderId}`}>
                <b>{o.item.title}</b>
                <span className="sub">{`${new Date(o.createdAt).toLocaleDateString("ja-JP")}・${formatYen(o.amount)}・${ORDER_STATUS_LABEL[o.status]}${o.fulfilment !== "none" ? `・${FULFILMENT_LABEL[o.fulfilment]}` : ""}`}</span>
                {o.draws.length ? <span className="sub">{o.draws.map((d) => d.rankLabel).join("・")}</span> : null}
              </a>
            </li>
          ))}
        </ul>
      )}
      <a className="btn ghost" href="/shop/prizes">当たったデジタル景品</a>
    </section>
  );
}
