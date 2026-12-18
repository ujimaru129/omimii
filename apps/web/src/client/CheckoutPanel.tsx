"use client";
import { formatYen, isPhotobookKind, type ProductDetail, REFUND_POLICY_SUMMARY } from "@mimii/domain";
import { useEffect, useMemo, useState } from "react";
import { Icon } from "../icons";
import { api, errorText } from "./api";
import { useAuth } from "./auth";
import { track } from "./track";

type Props = { product: { id: string; slug: string; title: string; kind: string; purchasable: boolean; price: number | null; trackIds: string[] } };

/**
 * Final confirmation + hand-off to Stripe Checkout. One idempotency key per visit, so double
 * clicks / retries reuse the same order (the server also reuses an open order per product).
 */
export function CheckoutPanel({ product: p }: Props) {
  const { ready, signedIn, email } = useAuth();
  const [owned, setOwned] = useState<{ tracks: Set<string>; photobook: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const idempotencyKey = useMemo(() => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `k-${Date.now()}-${Math.random()}`), []);

  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    setError(null);
    api<ProductDetail>("GET", `/v1/products/${p.id}`).then((d) => live && setOwned({ tracks: new Set(d.ownedTrackIds), photobook: d.photobook?.owned === true })).catch((e) => live && setError(errorText(e)));
    return () => { live = false; };
  }, [signedIn, p.id, reload]);

  if (!ready) return <div className="center"><div className="spinner" aria-label="読み込み中" /></div>;
  if (!signedIn) {
    return (
      <div className="panel">
        <p>購入にはログインが必要です。アプリと同じアカウントで、購入した作品をライブラリで聴けます。</p>
        <a className="btn" href={`/login?next=${encodeURIComponent(`/purchase/${p.slug}`)}`}>ログインして続ける</a>
      </div>
    );
  }

  const premium = isPhotobookKind(p.kind);
  const ownedCount = owned ? p.trackIds.filter((t) => owned.tracks.has(t)).length : 0;
  const allOwned = premium ? owned?.photobook === true : p.trackIds.length > 0 && ownedCount === p.trackIds.length;
  if (allOwned) {
    return (
      <div className="panel">
        <p>この作品はすでに購入済みです。</p>
        <a className="btn" href={premium ? `/library/photobooks/${p.id}` : "/library"}>{premium ? "写真集を見る" : <><Icon name="play" size={18} />ライブラリで聴く</>}</a>
      </div>
    );
  }
  if (!p.purchasable || p.price == null) return <p className="note warn">この作品は現在販売していません。</p>;

  async function pay() {
    track({ name: "checkout_start", productId: p.id });
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ url: string; orderId: string }>("POST", "/v1/checkout", { productId: p.id, idempotencyKey });
      window.location.assign(r.url);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  return (
    <div className="panel">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: 16 }}>
        <span>お支払い金額</span>
        <span><span className="price">{formatYen(p.price)}</span> <span className="sub">税込</span></span>
      </div>
      {ownedCount > 0 ? (
        <p className="note warn">{premium
          ? `音声のうち${ownedCount}本は単品で購入済みです。写真集は含まれていないため購入できますが、差額の精算はなく、購入済みの音声分も含めた価格でのお支払いになります。`
          : `このセットのうち${ownedCount}本は購入済みです。差額の精算はなく、購入済みの作品分も含めたセット価格でのお支払いになります。`}</p>
      ) : null}
      <dl className="kv">
        <dt>商品</dt><dd>{`${p.title}（1点・${p.kind === "photobook" ? "デジタル写真集。音声は含まれません" : premium ? "デジタル写真集とデジタル音声" : "デジタル音声"}）`}</dd>
        <dt>支払方法</dt><dd>クレジットカード等（Stripe の決済画面で選択）</dd>
        <dt>支払時期</dt><dd>決済画面で支払いを完了した時点</dd>
        <dt>提供時期</dt><dd>{p.kind === "photobook"
          ? "決済の確認後すぐにライブラリで閲覧できます（オンラインで表示します）"
          : premium ? "決済の確認後すぐにライブラリで閲覧・再生できます（写真集はオンラインで表示します）" : "決済の確認後すぐにライブラリで再生できます"}</dd>
        <dt>返品・キャンセル</dt><dd>{REFUND_POLICY_SUMMARY}</dd>
        <dt>アカウント</dt><dd>{email ?? "ログイン中"}</dd>
      </dl>
      <button className="btn block" type="button" onClick={() => void pay()} disabled={busy || owned === null}>
        <Icon name="lock" size={18} />{busy ? "決済画面を準備中…" : `${formatYen(p.price)}を支払う`}
      </button>
      {error ? <p className="error" role="alert">{error}</p> : null}
      {error && owned === null ? (
        <button className="btn ghost" type="button" onClick={() => setReload((n) => n + 1)}>購入状況を読み込み直す</button>
      ) : null}
      <p className="sub">
        ボタンを押すと Stripe の決済画面に移動します。カード情報は当サービスでは保存しません。
        購入の前に<a href="/legal/terms" style={{ textDecoration: "underline" }}>利用規約</a>と<a href="/legal/tokushoho" style={{ textDecoration: "underline" }}>特定商取引法に基づく表記</a>をご確認ください。
      </p>
    </div>
  );
}
