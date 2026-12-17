"use client";
import { PHOTOBOOK_PREPARING_POLL_MS, type ShopPrizeListResponse } from "@mimii/domain";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { useAuth } from "./auth";
import { Bonus } from "./Bonuses";

const RENEW_BEFORE_MS = 30_000;

/** Digital lottery prizes the user won (ADR-0031). Same players as purchase bonuses; tickets only. */
export function ShopPrizes() {
  const { ready, signedIn } = useAuth();
  const [data, setData] = useState<ShopPrizeListResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const refresh = useCallback(async () => {
    try {
      const d = await api<ShopPrizeListResponse>("GET", "/v1/shop/prizes");
      if (live.current) { setData(d); setError(null); }
      return { items: d.prizes.map((p) => p.bonus) };
    } catch (e) {
      if (live.current) setError(e instanceof ApiError && e.status === 404 ? "デジタル景品はまだありません。" : "読み込めませんでした。");
      return null;
    }
  }, []);
  useEffect(() => { if (ready && signedIn) void refresh(); }, [ready, signedIn, refresh]);
  // Wallpapers are the winner's own copies (purchase code), made right after the draw: look again soon.
  useEffect(() => {
    if (data?.status !== "preparing") return;
    const t = setTimeout(() => void refresh(), PHOTOBOOK_PREPARING_POLL_MS);
    return () => clearTimeout(t);
  }, [data, refresh]);
  useEffect(() => {
    if (!data) return;
    const t = setTimeout(() => void refresh(), Math.max(5_000, Date.parse(data.expiresAt) - Date.now() - RENEW_BEFORE_MS));
    return () => clearTimeout(t);
  }, [data, refresh]);

  if (!ready) return <p className="sub">読み込み中…</p>;
  if (!signedIn) return <div className="panel"><p>ログインしてください。</p><a className="btn" href="/login?next=%2Fshop%2Fprizes">ログイン</a></div>;
  if (error) return <p className="sub" role="alert">{error}</p>;
  if (!data) return <p className="sub" aria-live="polite">読み込み中…</p>;
  return (
    <section className="section">
      <h1 style={{ fontSize: 32 }}>当たったデジタル景品</h1>
      {data.status === "preparing" ? <p className="note" aria-live="polite">あなた専用の壁紙を用意しています。数秒で表示されます。</p> : null}
      {data.status === "failed" ? <p className="note warn" role="alert">壁紙の準備に失敗しました。時間をおいて開き直してください。続く場合はお問い合わせください。</p> : null}
      {data.prizes.length === 0 ? <p className="sub">デジタル景品はまだありません。</p> : (
        <ul className="bonus-list">
          {data.prizes.map((p) => (
            <li key={`${p.item.id}-${p.bonus.id}`}>
              <p className="sub">{`${p.item.title}・${p.rankLabel}${p.count > 1 ? `（${p.count}回当選）` : ""}`}</p>
              <Bonus b={p.bonus} refresh={refresh} />
            </li>
          ))}
        </ul>
      )}
      <p className="sub" style={{ fontSize: 12 }}>景品は当選したご本人が楽しむためのものです。再配布・転載・AI 学習への利用は禁止されています。返金されたくじの景品は開けなくなります。</p>
    </section>
  );
}
