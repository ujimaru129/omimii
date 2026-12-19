"use client";
import { formatYen, SHOP_CART_MAX_LINES, shopCartShipping, type ShopItemView, shopReturnSummary } from "@mimii/domain";
import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "./api";
import { useAuth } from "./auth";
import { readCart, useCart, writeCart } from "./cart";
import { Ja } from "./Ja";
import { shopErrorText } from "./ShopBuyPanel";
import { EmptyState } from "./ui";

/**
 * The goods cart (B41): one payment and one shipping fee (the highest among the items) for several
 * goods. The list shows the server's current prices and stock; checkout recomputes everything.
 */
export function ShopCartView() {
  const { ready, signedIn } = useAuth();
  const lines = useCart();
  const [items, setItems] = useState<Map<string, ShopItemView> | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One key per cart content on this visit: a double click reuses the same checkout.
  const keys = useMemo(() => new Map<string, string>(), []);

  useEffect(() => {
    api<{ items: ShopItemView[] }>("GET", "/v1/shop/items").then(
      (r) => setItems(new Map(r.items.map((i) => [i.id, i]))),
      () => setLoadError(true),
    );
  }, []);

  if (loadError) return <div className="panel"><p className="note warn">読み込めませんでした。ページを読み込み直してください。</p></div>;
  if (!lines || !items) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (lines.length === 0) {
    return <EmptyState text="カートは空です。" href="/shop" action="ショップを見る" />;
  }

  const rows = lines.map((l) => ({ line: l, item: items.get(l.itemId) ?? null }));
  const buyable = rows.flatMap((r) => (r.item && r.item.kind === "goods" && r.item.status === "on_sale" ? [{ line: r.line, item: r.item }] : []));
  const unavailable = rows.length - buyable.length;
  const shipping = shopCartShipping(buyable.map((r) => r.item));
  // A quantity above what is left now is shown and sent as the most that can be bought.
  const qtyOf = (r: (typeof buyable)[number]) => Math.max(1, Math.min(r.line.quantity, r.item.maxPerOrder, r.item.stockLeft));
  const subtotal = buyable.reduce((t, r) => t + r.item.priceJpy * qtyOf(r), 0);

  const setQty = (itemId: string, quantity: number) => writeCart(readCart().map((l) => (l.itemId === itemId ? { itemId, quantity } : l)));
  const remove = (itemId: string) => writeCart(readCart().filter((l) => l.itemId !== itemId));

  async function pay() {
    setBusy(true);
    setError(null);
    const body = buyable.map((r) => ({ itemId: r.line.itemId, quantity: qtyOf(r) }));
    const sig = JSON.stringify(body);
    let key = keys.get(sig);
    if (!key) {
      key = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random()}`;
      keys.set(sig, key);
    }
    try {
      const r = await api<{ url: string }>("POST", "/v1/shop/cart/checkout", { lines: body, idempotencyKey: key });
      window.location.assign(r.url);
    } catch (e) {
      setError(e instanceof ApiError && e.reason === "sold_out"
        ? "残りが足りない商品があります。数を減らすか、その商品をカートから外してください。"
        : shopErrorText(e));
      setBusy(false);
      // Stock or prices may have changed: show the current ones.
      api<{ items: ShopItemView[] }>("GET", "/v1/shop/items").then((r) => setItems(new Map(r.items.map((i) => [i.id, i]))), () => undefined);
    }
  }

  return (
    <div className="panel">
      <ul className="cart" aria-label="カートの商品">
        {rows.map(({ line, item }) => {
          const ok = item && item.kind === "goods" && item.status === "on_sale";
          const max = item ? Math.max(1, Math.min(item.maxPerOrder, item.stockLeft)) : 1;
          return (
            <li key={line.itemId} className="cart-line">
              <div>
                {item ? <a href={`/shop/${item.slug}`}><b><Ja>{item.title}</Ja></b></a> : <b>販売していない商品</b>}
                <div className="sub">
                  {ok ? `${formatYen(item.priceJpy)}・送料${formatYen(item.shippingJpy)}` : <Ja>現在は購入できません（お支払いには含めません）</Ja>}
                </div>
              </div>
              {ok ? (
                <label className="qty">
                  <span className="visually-hidden">{`${item.title}の数量`}</span>
                  <select value={Math.min(line.quantity, max)} onChange={(e) => setQty(line.itemId, Number(e.target.value))} disabled={busy}>
                    {Array.from({ length: max }, (_, n) => n + 1).map((n) => <option key={n} value={n}>{`${n}点`}</option>)}
                  </select>
                </label>
              ) : <span aria-hidden="true" />}
              {/* a small action: a text button, not a framed one (rule 2, W30); the empty cell keeps it in its column */}
              <button className="btn-text" type="button" onClick={() => remove(line.itemId)} disabled={busy} aria-label={`${item?.title ?? "販売していない商品"}をカートから削除`}>削除</button>
            </li>
          );
        })}
      </ul>
      <dl className="kv">
        <dt>商品代</dt><dd>{formatYen(subtotal)}</dd>
        <dt>送料</dt><dd>{`${formatYen(shipping)}（まとめて1回。いちばん高い送料）`}</dd>
      </dl>
      {/* W31: the amount to pay as on the purchase confirmation: its own row, the amount large on the right */}
      <div className="total-row">
        <span>お支払い金額</span>
        <span><span className="price">{formatYen(subtotal + shipping)}</span> <span className="sub">税込</span></span>
      </div>
      <dl className="kv kv-stack-sp">
        <dt>支払方法</dt><dd>クレジットカード等（Stripe のお支払い画面で選択）</dd>
        <dt>お届け</dt><dd>原則として1つの荷物でまとめてお届けします（発送時期が違う商品は、遅いほうに合わせることがあります）。住所はお支払い画面で入力</dd>
        <dt>返品・キャンセル</dt><dd>{shopReturnSummary("goods", true)}</dd>
      </dl>
      {unavailable > 0 ? <p className="note warn">{`購入できない商品が${unavailable}点あります。お支払いには含めません。`}</p> : null}
      {!ready ? null : signedIn ? (
        <div className="cta">
          <button className="btn" type="button" disabled={busy || buyable.length === 0} onClick={pay}>
            {busy ? "お支払い画面へ移動しています…" : "まとめて購入手続きへ"}
          </button>
        </div>
      ) : (
        <div className="cta"><a className="btn" href={`/login?next=${encodeURIComponent("/shop/cart")}`}>ログインして購入手続きへ</a></div>
      )}
      {error ? <p className="note warn" role="alert">{error}</p> : null}
      <p className="sub"><Ja>{`カートには${SHOP_CART_MAX_LINES}種類まで入ります（くじは1回ずつ購入します）。購入手続きを始めると、45分間在庫を確保します。カートはこのブラウザに保存されます。`}</Ja></p>
    </div>
  );
}
