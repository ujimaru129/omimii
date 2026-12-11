"use client";
import type { OrderStatusResponse } from "@mimii/domain";
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { Icon } from "../icons";
import { api, ApiError } from "./api";
import { useAuth } from "./auth";

/** Poll schedule (ms): quick at first, then slower; ~70 s in total before "taking long". */
const DELAYS = [800, 1500, 2000, 3000, 3000, 5000, 5000, 8000, 8000, 10000, 10000, 15000];

type View =
  | { kind: "checking"; attempt: number }
  | { kind: "paid"; order: OrderStatusResponse }
  | { kind: "closed"; order: OrderStatusResponse }
  | { kind: "slow"; order: OrderStatusResponse | null }
  | { kind: "error"; message: string };

/**
 * B02 for the web (Stripe success_url). Returning here proves nothing: the page shows
 * "確認中" until the server has verified the payment (webhook or a direct check with Stripe).
 */
export function ConfirmingView() {
  const orderId = useSearchParams().get("order") ?? "";
  const { ready, signedIn } = useAuth();
  const [view, setView] = useState<View>({ kind: "checking", attempt: 0 });
  const [round, setRound] = useState(0);

  useEffect(() => {
    if (!ready) return;
    if (!signedIn) return setView({ kind: "error", message: "ログインが必要です。購入したアカウントでログインすると確認できます。" });
    if (!/^[0-9a-f-]{36}$/i.test(orderId)) return setView({ kind: "error", message: "注文番号が見つかりません。" });
    let live = true;
    let last: OrderStatusResponse | null = null;
    (async () => {
      for (let i = 0; i <= DELAYS.length && live; i++) {
        setView({ kind: "checking", attempt: i });
        try {
          last = await api<OrderStatusResponse>("GET", `/v1/orders/${orderId}`);
          if (!live) return;
          if (last.status === "paid") return setView({ kind: "paid", order: last });
          if (last.status === "closed" || last.status === "refunded") return setView({ kind: "closed", order: last });
        } catch (e) {
          if (e instanceof ApiError && e.status === 404) return live && setView({ kind: "error", message: "この注文は見つかりませんでした。購入したアカウントでログインしているか確認してください。" });
        }
        const d = DELAYS[i];
        if (d === undefined) break;
        await new Promise((r) => setTimeout(r, d));
      }
      if (live) setView({ kind: "slow", order: last });
    })();
    return () => { live = false; };
  }, [ready, signedIn, orderId, round]);

  if (view.kind === "checking") {
    return (
      <div className="center" aria-live="polite">
        <div className="spinner" />
        <h1 style={{ fontSize: 28 }}>決済を確認しています</h1>
        <p className="sub">{view.attempt > 3 ? "決済サービスからの通知を待っています。このままお待ちください。" : "数秒で完了します。このページを閉じないでください。"}</p>
      </div>
    );
  }
  if (view.kind === "paid") {
    return (
      <div className="center" aria-live="polite">
        <div className="check" aria-hidden="true">✓</div>
        <h1 style={{ fontSize: 32 }}>購入が完了しました</h1>
        <p className="sub" style={{ fontSize: 15 }}>{`「${view.order.product.title}」をライブラリに追加しました。`}</p>
        <a className="btn" href="/library"><Icon name="play" size={18} />ライブラリで聴く</a>
        <a className="sub" href={`/products/${view.order.product.slug}`}>作品ページに戻る</a>
        <p className="sub">{`注文番号：${view.order.orderId}`}</p>
      </div>
    );
  }
  if (view.kind === "closed") {
    return (
      <div className="center">
        <h1 style={{ fontSize: 28 }}>決済は完了していません</h1>
        <p className="sub" style={{ fontSize: 15 }}>{view.order.status === "refunded" ? "この注文は返金済みです。" : "決済がキャンセルされたか、期限切れになりました。料金は発生していません。"}</p>
        <a className="btn" href={`/products/${view.order.product.slug}`}>作品ページに戻る</a>
      </div>
    );
  }
  if (view.kind === "slow") {
    return (
      <div className="panel">
        <h1 style={{ fontSize: 28 }}>確認に時間がかかっています</h1>
        <p>決済が完了していれば、数分以内にライブラリに反映されます。二重に購入する必要はありません。</p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="btn" type="button" onClick={() => setRound((r) => r + 1)}>もう一度確認する</button>
          <a className="btn ghost" href="/library">ライブラリを開く</a>
        </div>
        <p className="sub">{`解決しない場合は、注文番号を添えてお問い合わせください：${orderId}`}</p>
      </div>
    );
  }
  return (
    <div className="panel">
      <p className="note warn">{view.message}</p>
      <a className="btn" href={`/login?next=${encodeURIComponent(`/purchase/confirming?order=${orderId}`)}`}>ログイン</a>
    </div>
  );
}
