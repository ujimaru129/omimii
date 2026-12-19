"use client";
import { formatYen, isUuid, type ShopOrderListResponse, type ShopOrderStatus, type ShopOrderView } from "@mimii/domain";
import { useEffect, useState } from "react";
import { Art } from "../components";
import { FULFILMENT_LABEL, ORDER_STATUS_LABEL } from "../shop";
import { api, ApiError } from "./api";
import { useAuth } from "./auth";
import { clearPaidCart } from "./cart";
import { Ja } from "./Ja";
import { EmptyState, formatDateJa, LoginPrompt, NoImage, Tag, type TagTone } from "./ui";

/** Status tags (rule 4): done = lime, waiting on us / on hold = yellow, the rest gray. Red only for errors. */
const ORDER_TONE: Record<ShopOrderStatus, TagTone> = { pending: "neutral", paid: "done", closed: "neutral", refunded: "neutral", needs_support: "caution" };
const FULFILMENT_TONE: Record<keyof typeof FULFILMENT_LABEL, TagTone> = { none: "neutral", to_ship: "neutral", hold: "caution", shipped: "done", canceled: "neutral" };

function OrderTags({ o }: { o: ShopOrderView }) {
  return (
    <span className="tags">
      <Tag tone={ORDER_TONE[o.status]}>{ORDER_STATUS_LABEL[o.status]}</Tag>
      {o.fulfilment !== "none" && o.status === "paid" ? <Tag tone={FULFILMENT_TONE[o.fulfilment]}>{FULFILMENT_LABEL[o.fulfilment]}</Tag> : null}
    </span>
  );
}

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
    if (!signedIn) return;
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

  if (ready && !signedIn) return <LoginPrompt level={1} next={`/shop/orders/${orderId}`} reason="購入したアカウントでログインすると、ご注文を確認できます。" />;
  if (error) {
    return (
      <div className="panel">
        <h1 className="page-title">ご注文が見つかりません</h1>
        <p><Ja>{error}</Ja></p>
        <div className="cta"><a className="btn" href="/shop/orders">ご注文の一覧</a></div>
      </div>
    );
  }
  if (!order || order.status === "pending") {
    return (
      <div className="center" aria-live="polite">
        <div className="spinner" />
        <h1 className="page-title">お支払いを確認しています</h1>
        <p className="sub">{slow ? "確認に時間がかかっています。お支払いが済んでいれば、このあとご注文の一覧に表示されます。二重に支払う必要はありません。" : "数秒で完了します。このページを閉じないでください。"}</p>
        {slow ? <div className="cta"><a className="btn ghost" href="/shop/orders">ご注文の一覧へ</a></div> : null}
      </div>
    );
  }

  const lottery = order.item.kind === "lottery";
  const hasDraws = lottery && order.status === "paid" && order.draws.length > 0;
  const openPrizes = hasDraws && revealed && order.draws.some((d) => d.digital && !d.revoked);
  return (
    <div className="panel">
      {/* the status first, as tags (W35) */}
      <OrderTags o={order} />
      <div style={{ display: "grid", gridTemplateColumns: "72px minmax(0, 1fr)", gap: 16, alignItems: "center" }}>
        <Art src={order.item.imageUrl} alt="" seed={order.item.title} />
        <h1 className="page-title"><Ja>{order.item.title}</Ja></h1>
      </div>
      {hasDraws ? (
        revealed ? (
          <section className="stack" aria-live="polite" aria-labelledby="draws-h" style={{ marginTop: 16 }}>
            <h2 id="draws-h">{`結果（${order.quantity}回${order.draws.some((d) => d.lastOne) ? "＋ラストワン賞" : ""}）`}</h2>
            <ul className="draws">
              {order.draws.map((d) => (
                <li key={d.seq} className={d.revoked ? "revoked" : undefined}>
                  {d.imageUrl ? <img src={d.imageUrl} alt="" width={64} height={64} /> : <NoImage className="draw-ph" />}
                  <span>{d.lastOne ? <span className="sub">ラストワン賞（箱の最後の1回）</span> : null}<b className="rank">{d.rankLabel}</b><span><Ja>{d.title}</Ja></span>{d.revoked ? <span className="sub">（返金済み）</span> : null}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <div className="cta"><button className="btn" type="button" onClick={() => setRevealed(true)}>{`結果を見る（${order.quantity}回）`}</button></div>
        )
      ) : null}
      {order.status === "needs_support" ? <p className="note caution">お支払いを確認しましたが、在庫の確保が間に合わなかったなどの理由で、担当者が確認しています。返金を含めてメールでご連絡します。</p> : null}
      <dl className="kv">
        <dt>{lottery ? "回数" : "数量"}</dt><dd>{order.quantity}</dd>
        <dt>お支払い金額</dt><dd>{formatYen(order.amount)}</dd>
        {order.fulfilment !== "none" ? <><dt>発送</dt><dd>{`${FULFILMENT_LABEL[order.fulfilment]}${order.fulfilment === "to_ship" && order.shipsNote ? `（${order.shipsNote}）` : ""}`}</dd></> : null}
        {order.tracking ? <><dt>配送</dt><dd><Tracking t={order.tracking} /></dd></> : null}
        {order.shipTo ? <><dt>お届け先</dt><dd>{`〒${order.shipTo.postalCode} ${order.shipTo.address} ${order.shipTo.name} 様`}</dd></> : null}
        <dt>注文番号</dt><dd className="sub">{order.orderId}</dd>
      </dl>
      {order.cart ? (
        <section className="stack" aria-labelledby="cart-orders-h" style={{ marginTop: 16 }}>
          <h2 id="cart-orders-h" style={{ fontSize: 18 }}>まとめてお支払いしたご注文</h2>
          <ul className="cart" style={{ margin: 0 }}>
            {order.cart.orders.map((o) => (
              <li key={o.orderId}>
                {o.orderId === order.orderId ? <b>{`${o.title} × ${o.quantity}（このご注文）`}</b> : <a href={`/shop/orders/${o.orderId}`} style={{ textDecoration: "underline" }}>{`${o.title} × ${o.quantity}`}</a>}
              </li>
            ))}
          </ul>
          <p className="sub"><Ja>{`合計${formatYen(order.cart.amount)}（送料${formatYen(order.cart.shippingJpy)}を含みます。送料はまとめて1回）。原則として1つの荷物でお届けします。`}</Ja></p>
        </section>
      ) : null}
      <div className="cta" style={{ marginTop: 16 }}>
        {openPrizes ? <a className="btn" href="/shop/prizes">当たった景品を開く</a> : null}
        <a className="btn ghost" href="/shop/orders">ご注文の一覧</a>
      </div>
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
  // W34: the carrier and number on one line; the copy button and the carrier's page on the next
  return (
    <span className="tracking">
      <span><span className="nowrap">{t.carrierLabel}</span>{t.number ? <>{" "}<span className="tracking-no">{t.number}</span></> : null}</span>
      {t.number || t.trackingPage ? (
        <span className="text-actions">
          {t.number ? <button type="button" className="btn-text" onClick={copy}>{copied ? "コピーしました" : "番号をコピー"}</button> : null}
          {t.trackingPage ? <a className="btn-text" href={t.trackingPage} target="_blank" rel="noopener noreferrer"><Ja>{`${t.carrierLabel}の追跡ページ`}</Ja></a> : null}
        </span>
      ) : null}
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
  const head = <h1 className="page-title">ショップのご注文</h1>;
  if (!ready) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  // W32: the same heading before and after sign-in
  if (!signedIn) return <>{head}<LoginPrompt next="/shop/orders" reason="ご注文の状況は、購入したアカウントでログインすると確認できます。" /></>;
  if (error) return <>{head}<p className="note warn" role="alert">{error}</p></>;
  if (!orders) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  return (
    <section className="stack">
      {head}
      {orders.length === 0 ? <EmptyState text="ご注文はまだありません。" href="/shop" action="ショップを見る" /> : (
        <ul className="order-list">
          {orders.map((o) => (
            <li key={o.orderId}>
              <a href={`/shop/orders/${o.orderId}`}>
                <span className="t"><Ja>{o.item.title}</Ja></span>
                <span className="row-meta">
                  <OrderTags o={o} />
                  <span>{formatDateJa(o.createdAt)}</span>
                  <span>{formatYen(o.amount)}</span>
                </span>
                {o.draws.length ? <span className="sub">{o.draws.map((d) => d.rankLabel).join("・")}</span> : null}
              </a>
            </li>
          ))}
        </ul>
      )}
      <div className="cta"><a className="btn ghost" href="/shop/prizes">当たったデジタル景品</a></div>
    </section>
  );
}
