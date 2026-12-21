"use client";
import {
  jstToday,
  ORDER_PROVIDER_LABEL,
  presetRange,
  rateText,
  SALES_PRESET_LABEL,
  type SalesDay,
  type SalesPreset,
  type SalesReport,
} from "@mimii/domain";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { apiDownload } from "../api";
import { Ja } from "../Ja";
import { ArtThumb, fmtDay, Help, KIND_LABEL, Loading, PageHead, TestEnvNote, useAdmin, useToast, yen } from "./ui";

const PRESETS: SalesPreset[] = ["7d", "30d", "90d", "thisMonth", "lastMonth"];
/** Single-series bar color: the A+ accent (ember, ADR-0042), about 6:1 against the dark panel. No purple. */
const BAR = "#FF6A2B";

/** 売上ダッシュボード (finance / admin): confirmed sales, refunds, funnel, per product and per cast. */
export function SalesView() {
  const params = useSearchParams();
  const today = jstToday();
  const initial = presetRange("30d", today);
  const [range, setRange] = useState({ from: params.get("from") ?? initial.from, to: params.get("to") ?? initial.to });
  const [castId, setCastId] = useState(params.get("castId") ?? "");
  const [draft, setDraft] = useState(range);
  const qs = new URLSearchParams({ from: range.from, to: range.to, ...(castId ? { castId } : {}) }).toString();
  const { data, error } = useAdmin<SalesReport>(`sales?${qs}`);
  const [casts, setCasts] = useState<{ id: string; name: string }[]>([]);
  const toast = useToast();
  if (data && !castId && casts.length === 0 && data.byCast.length) setCasts(data.byCast.map((c) => ({ id: c.castId, name: c.name })));
  const preset = PRESETS.find((p) => { const r = presetRange(p, today); return r.from === range.from && r.to === range.to; });

  const apply = (r: { from: string; to: string }) => {
    setRange(r);
    setDraft(r);
  };

  return (
    <>
      {toast.node}
      <PageHead title="売上">
        <button type="button" className="btn ghost" onClick={() => apiDownload(`/v1/admin/reports/sales.csv?${qs}`, `sales-${range.from}_${range.to}.csv`).catch((e) => toast.fail(e))}>
          注文ごとの CSV
        </button>
      </PageHead>
      <Help lead="支払いが確定した注文の売上（税込・日本時間の日付）です。">
        <p>ストア手数料・税は差し引いていません。タレントへの支払額は <a href="/admin/royalties">ロイヤリティ精算</a> で確認します。</p>
        <p>ダウンロードカードは、<a href="/admin/cards">ダウンロードカード</a> で記録した売れた枚数を、計上日（明細を出す日）に定価で数えます（件数はカードの枚数）。</p>
        <p>返金は返金した日に数えるため、同じ注文が売上と返金の両方に出ることがあります。</p>
      </Help>

      <div className="sales-tools" role="group" aria-label="期間">
        <div className="chips">
          {PRESETS.map((p) => (
            <button key={p} type="button" className="chip" aria-pressed={preset === p} onClick={() => apply(presetRange(p, today))}>{SALES_PRESET_LABEL[p]}</button>
          ))}
        </div>
        <form className="range" onSubmit={(e) => { e.preventDefault(); if (draft.from <= draft.to) apply(draft); }}>
          <label className="visually-hidden" htmlFor="sales-from">開始日</label>
          <input id="sales-from" className="input sm" type="date" value={draft.from} max={today} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          <span aria-hidden="true">〜</span>
          <label className="visually-hidden" htmlFor="sales-to">終了日</label>
          <input id="sales-to" className="input sm" type="date" value={draft.to} max={today} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          <button type="submit" className="btn small ghost" disabled={draft.from > draft.to}>表示</button>
        </form>
        <label className="visually-hidden" htmlFor="sales-cast">キャスト</label>
        <select id="sales-cast" className="input sm" value={castId} onChange={(e) => setCastId(e.target.value)}>
          <option value="">すべてのキャスト</option>
          {casts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>

      {!data ? <Loading error={error} /> : <Report r={data} />}
    </>
  );
}

/** A funnel step not recorded by the end of the period reads 「記録なし」 (null), not 0 (UI review M46). */
type FunnelKey = keyof SalesReport["funnelSince"];
const FUNNEL_KEYS: FunnelKey[] = ["views", "previewStarts", "previewCompletes", "checkoutStarts"];

function Report({ r }: { r: SalesReport }) {
  const t = r.totals;
  const f = r.funnel;
  const since = r.funnelSince;
  const val = (k: FunnelKey): number | null => (since[k] != null && (since[k] as string) <= r.to ? f[k] : null);
  // Recording started inside the period: the days before it are not counted, so rates are rough.
  const startedLate = FUNNEL_KEYS.map((k) => since[k]).filter((d): d is string => d != null && d > r.from && d <= r.to).sort().at(-1) ?? null;
  const cardUnits = r.byProvider.find((p) => p.provider === "card")?.orders ?? 0;
  const previews = val("previewStarts");
  return (
    <>
      {r.environment === "sandbox" ? <TestEnvNote /> : null}
      {t.unknownAmountOrders ? <p className="note warn">金額がまだ届いていないストアの注文が {t.unknownAmountOrders} 件あります（件数には含め、金額は 0 円として集計）。購入通知が届くと自動で反映されます。</p> : null}
      {t.otherCurrencyOrders ? <p className="note warn">円以外の通貨の注文が {t.otherCurrencyOrders} 件あります（金額の合計には含めていません）。</p> : null}

      <div className="cards sales-cards">
        <div className="stat"><b>{yen(t.gross)}</b><span>売上（税込）</span></div>
        <div className="stat"><b>{t.orders.toLocaleString("ja-JP")}</b><span>件数・購入者 {t.buyers.toLocaleString("ja-JP")} 人</span></div>
        <div className={`stat${t.refunds ? " alert" : ""}`}><b>{yen(t.refundAmount)}</b><span>返金 {t.refunds} 件（返金率 {rateText(t.refunds, t.orders)}）</span></div>
        <div className="stat"><b>{yen(t.netOfRefunds)}</b><span>返金を差し引いた売上</span></div>
        {/* M48: no preview on record in the period → no rate to show, so no tile (the funnel below says 「記録なし」). */}
        {previews ? (
          <div className="stat">
            <b>{rateText(f.purchases, previews)}</b>
            <span>試聴から購入した割合（試聴{previews.toLocaleString("ja-JP")}回・購入{f.purchases.toLocaleString("ja-JP")}件）</span>
          </div>
        ) : null}
      </div>

      <section className="panel" aria-labelledby="daily-h">
        <div className="panel-head"><h2 id="daily-h">日別の売上</h2></div>
        <DailyChart days={r.daily} />
      </section>

      <div className="cols">
        <section className="panel" aria-labelledby="funnel-h">
          <div className="panel-head"><h2 id="funnel-h">購入までの流れ</h2></div>
          <ol className="funnel">
            <Step label="作品ページの表示" n={val("views")} />
            <Step label="試聴を開始" n={previews} prev={val("views")} />
            <Step label="試聴を最後まで" n={val("previewCompletes")} prev={previews} />
            <Step label="購入手続きへ" n={val("checkoutStarts")} prev={previews} prevLabel="試聴開始から" />
            <Step label="購入が確定（アプリ・Web）" n={f.purchases} prev={val("checkoutStarts")} />
          </ol>
          <p className="hint">購入した作品の再生開始（この期間）：{r.ops.plays.toLocaleString("ja-JP")}回</p>
          {startedLate ? <p className="hint">表示・試聴の記録は {fmtDay(startedLate)} から始まりました。それより前の日は数えていないため、割合は目安です。</p> : null}
          <Help field lead={`ダウンロードカード${cardUnits ? `（${cardUnits.toLocaleString("ja-JP")}枚）` : ""}はお店・イベントで買うため、この流れに入れていません（売上には入ります）。`}>
            表示・試聴・購入手続きは、個人を特定しない日ごとの合計だけを記録しています（アプリとWeb）。購入の確定はサーバーで確認したアプリ・Web の注文の数です。記録を始める前の段階は「記録なし」と出します。
          </Help>
        </section>
        <section className="panel" aria-labelledby="prov-h">
          <div className="panel-head"><h2 id="prov-h">決済方法別</h2></div>
          {r.byProvider.length === 0 ? <p className="empty">この期間の売上はありません。</p> : (
            <table className="t">
              <thead><tr><th scope="col">決済</th><th scope="col" className="num">件数</th><th scope="col" className="num">売上</th><th scope="col" className="num">構成比</th></tr></thead>
              <tbody>
                {r.byProvider.map((p) => (
                  <tr key={p.provider}><th scope="row">{ORDER_PROVIDER_LABEL[p.provider]}</th><td className="num">{p.orders}</td><td className="num">{yen(p.gross)}</td><td className="num">{rateText(p.gross, t.gross)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          {/* M47: the to-do counts (要確認の注文・停止した決済通知・失敗した音源) live on the dashboard, not here. */}
        </section>
      </div>

      <section className="panel" aria-labelledby="prod-h">
        <div className="panel-head"><h2 id="prod-h">作品別</h2></div>
        {r.byProduct.length === 0 ? <p className="empty">この期間の売上・試聴はありません。</p> : (
          <table className="t">
            <thead>
              <tr><th scope="col">作品</th><th scope="col" className="num">売上</th><th scope="col" className="num">件数</th><th scope="col" className="num">返金</th><th scope="col" className="num">試聴開始</th><th scope="col" className="num">試聴→購入</th></tr>
            </thead>
            <tbody>
              {r.byProduct.map((p) => (
                <tr key={p.productId}>
                  <th scope="row" className="col-title"><div className="title-cell"><ArtThumb seed={p.title} /><div><span className="title"><Ja>{p.title}</Ja></span><div className="sub">{p.castName}・{KIND_LABEL[p.kind] ?? p.kind}</div></div></div></th>
                  <td className="num">{yen(p.gross)}</td>
                  <td className="num">{p.orders}</td>
                  <td className="num">{p.refunds ? `${p.refunds} 件・${yen(p.refundAmount)}` : "—"}</td>
                  <td className="num">{p.funnel.previewStarts}</td>
                  <td className="num">{rateText(p.funnel.purchases, p.funnel.previewStarts)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="panel" aria-labelledby="cast-h">
        <div className="panel-head"><h2 id="cast-h">キャスト別</h2></div>
        {r.byCast.length === 0 ? <p className="empty">この期間の動きはありません。</p> : (
          <table className="t">
            <thead>
              <tr><th scope="col">キャスト</th><th scope="col" className="num">売上</th><th scope="col" className="num">件数</th><th scope="col" className="num">返金</th><th scope="col" className="num">試聴開始</th><th scope="col" className="num">新しい Like</th></tr>
            </thead>
            <tbody>
              {r.byCast.map((c) => (
                <tr key={c.castId}>
                  <th scope="row"><span className="title">{c.name}</span></th>
                  <td className="num">{yen(c.gross)}</td>
                  <td className="num">{c.orders}</td>
                  <td className="num">{c.refunds ? `${c.refunds} 件・${yen(c.refundAmount)}` : "—"}</td>
                  <td className="num">{c.previewStarts}</td>
                  <td className="num">{c.newFollows}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  );
}

function Step({ label, n, prev, prevLabel = "前の段階から" }: { label: string; n: number | null; prev?: number | null; prevLabel?: string }) {
  return (
    <li>
      <span>{label}</span>
      {n == null ? <b className="sub">記録なし</b> : <b>{n.toLocaleString("ja-JP")}</b>}
      <span className="sub">{prev === undefined || prev == null || n == null ? "" : `${prevLabel} ${rateText(n, prev)}`}</span>
    </li>
  );
}

/** Round axis maximum: 1, 2 or 5 × 10^k at or above the largest value. */
function niceMax(v: number): number {
  if (v <= 0) return 1000;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 2, 5, 10].map((m) => m * p).find((m) => m >= v) ?? 10 * p);
}
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/**
 * One series (daily gross) as bars from a zero baseline: 4px rounded tops, a 2px gap between bars,
 * three recessive grid lines, labels only at the ends. Hover/focus shows the day's figures; the same
 * numbers are in the table view.
 */
function DailyChart({ days }: { days: SalesDay[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const [asTable, setAsTable] = useState(false);
  // M50: the table lists only days with something on them (a month of empty days was very long on a phone).
  const [allDays, setAllDays] = useState(false);
  const active = days.filter((d) => d.gross || d.orders || d.refundAmount || d.previewStarts);
  const rows = allDays ? days : active;
  const quiet = days.length - active.length;
  const max = useMemo(() => niceMax(Math.max(0, ...days.map((d) => d.gross))), [days]);
  const W = 960, H = 220, L = 64, B = 24, T = 8;
  const plotW = W - L - 8, plotH = H - B - T;
  const step = plotW / Math.max(1, days.length);
  const barW = Math.max(1, step - 2);
  const y = (v: number) => T + plotH - (v / max) * plotH;
  const total = days.reduce((s, d) => s + d.gross, 0);
  const h = hover == null ? null : days[hover];

  return (
    <>
      <div className="chart-head">
        <span className="sub">{days.length ? `${fmtDay(days[0]?.day ?? null)}〜${fmtDay(days[days.length - 1]?.day ?? null)}・` : ""}{days.length}日間・合計 {yen(total)}</span>
        <button type="button" className="btn ghost small" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>{asTable ? "グラフで見る" : "表で見る"}</button>
      </div>
      {asTable ? (
        <div className="table-scroll">
          {quiet > 0 ? (
            <p className="hint daily-quiet">
              {allDays ? "売上・返金・試聴のない日も表示しています。" : `売上・返金・試聴のない${quiet}日は省いています。`}
              <button type="button" className="btn-text" onClick={() => setAllDays(!allDays)}>{allDays ? "動きのあった日だけにする" : "すべての日を表示"}</button>
            </p>
          ) : null}
          {rows.length === 0 ? <p className="empty">この期間の売上・返金・試聴はありません。</p> : (
          <table className="t">
            <thead><tr><th scope="col">日付</th><th scope="col" className="num">売上</th><th scope="col" className="num">件数</th><th scope="col" className="num">返金</th><th scope="col" className="num">試聴開始</th></tr></thead>
            <tbody>
              {rows.map((d) => (
                <tr key={d.day}><th scope="row">{fmtDay(d.day)}</th><td className="num">{yen(d.gross)}</td><td className="num">{d.orders}</td><td className="num">{d.refundAmount ? yen(d.refundAmount) : "—"}</td><td className="num">{d.previewStarts}</td></tr>
              ))}
            </tbody>
          </table>
          )}
        </div>
      ) : (
        <div className="chart daily-chart" onMouseLeave={() => setHover(null)}>
          <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`日別の売上。${fmtDay(days[0]?.day ?? null)} から ${fmtDay(days[days.length - 1]?.day ?? null)}、合計 ${yen(total)}。数値は「表で見る」で確認できます。`}>
            {[0, 0.5, 1].map((f) => (
              <g key={f}>
                <line x1={L} x2={W - 8} y1={y(max * f)} y2={y(max * f)} className={f === 0 ? "axis" : "grid"} />
                <text x={L - 8} y={y(max * f) + 4} textAnchor="end" className="tick">{yen(max * f)}</text>
              </g>
            ))}
            {days.map((d, i) => {
              const x = L + i * step + 1;
              const top = y(d.gross);
              const hgt = T + plotH - top;
              const r = Math.min(4, barW / 2, hgt);
              return (
                <g key={d.day}>
                  {d.gross > 0 ? (
                    <path
                      d={`M${x},${T + plotH} V${top + r} Q${x},${top} ${x + r},${top} H${x + barW - r} Q${x + barW},${top} ${x + barW},${top + r} V${T + plotH} Z`}
                      fill={BAR}
                      opacity={hover == null || hover === i ? 1 : 0.55}
                    />
                  ) : null}
                  <rect x={L + i * step} y={T} width={step} height={plotH} fill="transparent" onMouseEnter={() => setHover(i)} />
                </g>
              );
            })}
            {days.length ? (
              <>
                <text x={L} y={H - 6} className="tick">{md(days[0]?.day ?? "")}</text>
                <text x={W - 8} y={H - 6} textAnchor="end" className="tick">{md(days[days.length - 1]?.day ?? "")}</text>
              </>
            ) : null}
          </svg>
          {h && hover != null ? (
            <div className="tip" style={{ left: `${((L + (hover + 0.5) * step) / W) * 100}%` }} role="status">
              <b>{fmtDay(h.day)}</b>
              <span>売上 {yen(h.gross)}（{h.orders} 件）</span>
              {h.refundAmount ? <span>返金 {yen(h.refundAmount)}</span> : null}
              <span>試聴開始 {h.previewStarts}</span>
            </div>
          ) : null}
        </div>
      )}
    </>
  );
}
