"use client";
import {
  type AdminPayee,
  type CardRoyaltyRate,
  castFormula,
  filterRoyaltyRows,
  groupByPayee,
  lineFormula,
  pct,
  PROVIDER_LABEL,
  ROYALTY_BASE_LABEL,
  ROYALTY_REVIEW_LABEL,
  royaltyPeriodText,
  type PayeeGroup,
  type PayoutMonthCoverage,
  type RoyaltyAdjustment,
  type RoyaltyCastRow,
  type RoyaltyMonthSummary,
  type RoyaltyStatement,
  type RoyaltyTotals,
  type SettlementSettings,
  yenE4,
} from "@mimii/domain";
import { useSearchParams } from "next/navigation";
import { Fragment, type ReactNode, useId, useMemo, useState } from "react";
import { apiDownload } from "../api";
import { setTabParam, Tabs } from "./Tabs";
import { adm, fmtDate, Help, hasRole, Loading, PageHead, Status, TestEnvNote, useAction, useAdmin, useMe, useToast } from "./ui";

type SortKey = "name" | "agency" | "sales" | "gross" | "net" | "royalty" | "payment";
type Sort = { key: SortKey; dir: 1 | -1 };
type View = "payee" | "cast";

/** M72: 「販売10・返金1」 rather than 「10／返1」. */
const countText = (sales: number, refunds: number) => (refunds ? `販売${sales}・返金${refunds}` : `販売${sales}`);
const yenS = (n: number) => `${n < 0 ? "−" : ""}¥${Math.abs(n).toLocaleString("ja-JP")}`;
const monthLabel = (m: string) => `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月`;
/** 「App Store 実額 2 / 3 件・Web 概算 4 件」 */
function coverageText(c: PayoutMonthCoverage[]): string {
  if (c.length === 0) return "この月の売上はありません";
  if (c.every((x) => x.actual === 0)) return "すべて概算率（支払レポート未取り込み）";
  return c.map((x) => `${PROVIDER_LABEL[x.provider]} 実額 ${x.actual} / ${x.sales} 件`).join("・");
}
const addMonths = (m: string, n: number) => {
  const t = Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1 + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}`;
};

function rowKey(r: RoyaltyCastRow, k: SortKey): string | number {
  switch (k) {
    case "name": return r.castName;
    case "agency": return r.agencyName ?? "￿";
    case "sales": return r.sales;
    case "gross": return r.gross;
    case "net": return r.net;
    case "royalty": return r.royaltyE4;
    case "payment": return r.payment;
  }
}
function groupKey(g: PayeeGroup, k: SortKey): string | number {
  switch (k) {
    case "name": case "agency": return g.payee.name;
    case "sales": return g.totals.sales;
    case "gross": return g.totals.gross;
    case "net": return g.totals.net;
    case "royalty": return g.totals.royalty;
    case "payment": return g.totals.payment;
  }
}
/** The phone sort menu: the same keys as the column buttons, written as an order. */
function sortOptions(view: View): { v: string; label: string }[] {
  return [
    { v: "name:1", label: view === "payee" ? "支払先の名前順" : "タレントの名前順" },
    ...(view === "cast" ? [{ v: "agency:1", label: "事務所の名前順" }] : []),
    { v: "payment:-1", label: "支払額の多い順" },
    { v: "royalty:-1", label: "分配額の多い順" },
    { v: "gross:-1", label: "売上（税込）の多い順" },
    { v: "net:-1", label: "純売上の多い順" },
    { v: "sales:-1", label: "件数の多い順" },
  ];
}
const cmp = (a: string | number, b: string | number) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "ja"));

/**
 * The month opened first (M69): the newest month not closed yet. That is this month, unless last month is the one
 * waiting to be closed (months close in order, after they end): then last month, the work at hand.
 */
function defaultMonth(d: { firstOpenMonth: string; currentMonth: string }): string {
  const last = addMonths(d.currentMonth, -1);
  return d.firstOpenMonth === last ? last : d.currentMonth;
}

type Tab = "month" | "rates";

export function RoyaltiesView() {
  const params = useSearchParams();
  const [tab, setTab] = useState<Tab>(params.get("tab") === "rates" ? "rates" : "month");
  const choose = (t: Tab) => { setTab(t); setTabParam(t, "month"); };
  // Monthly work and the settings that last (rates) are two tabs (M71); old links (?month=) open the month tab.
  return (
    <>
      <PageHead title="ロイヤリティ精算">
        <a className="btn ghost" href="/admin/payees">支払先・担当者</a>
      </PageHead>
      <Tabs label="ロイヤリティ精算の表示" value={tab} onChange={choose} items={[{ key: "month", label: "月ごとの精算" }, { key: "rates", label: "率の設定" }]}>
        {tab === "month" ? <MonthWork /> : <RatesTab />}
      </Tabs>
    </>
  );
}

function RatesTab() {
  const me = useMe();
  const finance = hasRole(me, "finance");
  return (
    <>
      <Help lead="精算の計算に使う率と、タレントごとのダウンロードカードの料率です。変更は確定していない月に反映されます。" />
      <SettingsPanel canEdit={finance} onSaved={async () => {}} />
      {finance ? <CardRatesPanel onSaved={async () => {}} /> : null}
    </>
  );
}

function MonthWork() {
  const me = useMe();
  const params = useSearchParams();
  const months = useAdmin<{ months: RoyaltyMonthSummary[]; firstOpenMonth: string; currentMonth: string }>("royalties/months");
  const month = params.get("month") ?? (months.data ? defaultMonth(months.data) : null);
  const st = useAdmin<RoyaltyStatement>(month ? `royalties/statement?month=${month}` : null);
  const [q, setQ] = useState("");
  const [view, setView] = useState<View>("payee");
  const [sort, setSort] = useState<Sort>({ key: "agency", dir: 1 });
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toast = useToast();
  const { busy, run } = useAction(toast);

  const rows = useMemo(() => {
    if (!st.data) return [];
    const filtered = filterRoyaltyRows(st.data.casts, q);
    return [...filtered].sort((a, b) => sort.dir * cmp(rowKey(a, sort.key), rowKey(b, sort.key)) || cmp(a.castName, b.castName));
  }, [st.data, q, sort]);
  const groups = useMemo(
    () => groupByPayee(rows).sort((a, b) => sort.dir * cmp(groupKey(a, sort.key), groupKey(b, sort.key)) || cmp(a.payee.name, b.payee.name)),
    [rows, sort],
  );

  if (!months.data || !month) return <Loading error={months.error} />;
  const s = st.data && st.data.month === month ? st.data : null;
  const toggle = (k: string) => setOpen((o) => { const n = new Set(o); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const csv = (extra: Record<string, string>) =>
    run("csv", () => apiDownload(`/v1/admin/royalties/statement.csv?${new URLSearchParams({ month, ...extra })}`, `royalty-${month}.csv`), "CSV を書き出しました");
  const filteredTotals = sumRows(rows);
  const delAdj = (a: RoyaltyAdjustment) => {
    if (!window.confirm(`調整「${a.reason}」を削除しますか？`)) return;
    void run("adj-del", async () => { await adm("DELETE", `royalties/adjustments/${a.id}`); await st.reload(); }, "調整を削除しました");
  };

  // An open month before the first month to close is never closed itself (M70): see ClosePanel.
  const outOfScope = !!s && s.state === "open" && s.month < s.firstOpenMonth;
  return (
    <>
      <nav className="roy-months" aria-label="対象月">
        {/* M73: the month arrows say what they do. */}
        <a className="btn ghost small" href={`/admin/royalties?month=${addMonths(month, -1)}`}><span aria-hidden="true">‹ </span>前の月</a>
        <label className="visually-hidden" htmlFor="roy-month">対象月</label>
        <select id="roy-month" className="input sm" value={month} onChange={(e) => { location.href = `/admin/royalties?month=${e.target.value}`; }}>
          {[...new Set([month, ...months.data.months.map((m) => m.month)])].sort().reverse().map((m) => {
            const info = months.data?.months.find((x) => x.month === m);
            const before = info?.state !== "closed" && months.data && m < months.data.firstOpenMonth;
            return <option key={m} value={m}>{monthLabel(m)}{info?.state === "closed" ? "（確定）" : before ? "（対象外）" : ""}</option>;
          })}
        </select>
        <a className="btn ghost small" href={`/admin/royalties?month=${addMonths(month, 1)}`}>次の月<span aria-hidden="true"> ›</span></a>
        {s ? (s.state === "closed"
          ? <Status s="ok" label={`確定済み（${fmtDate(s.closedAt)}${s.closedByEmail ? `・${s.closedByEmail}` : ""}）`} />
          : outOfScope ? <Status s="draft" label="確定の対象外" /> : <Status s="review" label="見込み（未確定）" />) : null}
        <span className="roy-csv">
          {/* M73: a greyed-out button says why. */}
          {s && rows.length === 0 ? <span className="sub" id="roy-csv-why">{s.casts.length === 0 ? "この月はデータがありません" : "検索に一致するタレントがいません"}</span> : null}
          <button type="button" className="btn" disabled={!s || busy != null || rows.length === 0} aria-describedby={s && rows.length === 0 ? "roy-csv-why" : undefined}
            onClick={() => void csv(q.trim() ? { q: q.trim() } : {})}>
            {q.trim() ? `検索結果を CSV（${rows.length}名）` : "CSV を書き出す"}
          </button>
        </span>
      </nav>

      {!s ? <Loading error={st.error} /> : (
        <>
          {s.environment === "sandbox" ? <TestEnvNote /> : null}
          <div className="cards sales-cards">
            <div className="stat"><b>{yenS(s.totals.gross)}</b><span>売上（税込）・{s.totals.sales}件{s.totals.refunds ? `／返金${s.totals.refunds}件` : ""}</span></div>
            <div className="stat"><b>{yenS(s.totals.net)}</b><span>純売上（税・手数料控除後）</span></div>
            <div className="stat"><b>{yenS(s.totals.royalty)}</b><span>分配額</span></div>
            <div className="stat"><b>{yenS(s.totals.withholdingAmount)}</b><span>源泉徴収</span></div>
            <div className={`stat${s.casts.some((c) => c.review.length) ? " alert" : ""}`}><b>{yenS(s.totals.payment)}</b><span>支払額・{s.casts.length}名{s.casts.some((c) => c.review.length) ? "・要確認あり" : ""}</span></div>
            {s.totals.carryOut < 0 ? <div className="stat"><b>{yenS(s.totals.carryOut)}</b><span>翌月へ繰越（返金超過）</span></div> : null}
          </div>
          {s.state === "closed" ? (
            <Help lead="確定した月の金額は変わりません。">確定後の返金や遅れて届いた注文は、翌月以降の明細で精算します。</Help>
          ) : outOfScope ? (
            <Help lead={`この月は確定しません。この月の日付の売上・返金は ${monthLabel(s.firstOpenMonth)}の明細にまとめて入ります。`} />
          ) : (
            <Help lead="見込みです。返金は返金した月に差し引きます。">差し引きで負になったタレントは支払わず、確定時に翌月へ繰り越します。</Help>
          )}
          <p className="sub pay-coverage">
            <span>手数料：{coverageText(s.coverage)}</span>
            <a href="/admin/payouts">支払レポートの照合</a>
            {s.payoutIssues ? <span className="st ng">照合の未確認 {s.payoutIssues} 件</span> : null}
          </p>

          <div className="roy-tools">
            <label className="visually-hidden" htmlFor="roy-q">検索</label>
            <input id="roy-q" className="input sm" type="search" placeholder="タレント・事務所・担当者・作品で検索" value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="chips" role="group" aria-label="表示単位">
              <button type="button" className="chip" aria-pressed={view === "payee"} onClick={() => { setView("payee"); setSort({ key: "agency", dir: 1 }); }}>事務所（支払先）別</button>
              <button type="button" className="chip" aria-pressed={view === "cast"} onClick={() => { setView("cast"); setSort({ key: "name", dir: 1 }); }}>タレント別</button>
            </div>
            {/* M80: phones sort with one 「並べ替え」 select instead of a wrapped row of column buttons. */}
            <span className="sort-select">
              <label htmlFor="roy-sort">並べ替え</label>
              <select id="roy-sort" className="input sm" value={`${sort.key === "agency" && view === "payee" ? "name" : sort.key}:${sort.dir}`}
                onChange={(e) => { const [k, d] = e.target.value.split(":"); setSort({ key: k as SortKey, dir: d === "-1" ? -1 : 1 }); }}>
                {sortOptions(view).map((o) => <option key={o.v} value={o.v}>{o.label}</option>)}
              </select>
            </span>
            {q.trim() ? <span className="sub">{rows.length}名・支払額 {yenS(filteredTotals.payment)}</span> : null}
          </div>

          {rows.length === 0 ? (
            <p className="empty">{s.casts.length === 0 ? "この月の売上・返金はありません。" : "検索に一致するタレントはいません。"}</p>
          ) : (
            <section className="panel roy">
              <table className="t roy-table">
                <thead>
                  <tr>
                    <Th k="name" sort={sort} setSort={setSort}>{view === "payee" ? "支払先 ／ タレント" : "タレント"}</Th>
                    {view === "cast" ? <Th k="agency" sort={sort} setSort={setSort}>事務所</Th> : null}
                    <th scope="col">担当者</th>
                    <Th k="sales" sort={sort} setSort={setSort} num>件数</Th>
                    <Th k="gross" sort={sort} setSort={setSort} num>売上（税込）</Th>
                    <Th k="net" sort={sort} setSort={setSort} num>純売上</Th>
                    <Th k="royalty" sort={sort} setSort={setSort} num>分配額</Th>
                    <th scope="col" className="num">源泉徴収</th>
                    <Th k="payment" sort={sort} setSort={setSort} num>支払額</Th>
                    <th scope="col"><span className="visually-hidden">操作</span></th>
                  </tr>
                </thead>
                {view === "payee" ? groups.map((g) => (
                  <tbody key={`${g.payee.kind}:${g.payee.id}`} className="roy-group">
                    <tr className="roy-payee">
                      <th scope="rowgroup">
                        <span className="title">{g.payee.name}</span>
                        <span className="sub"> {g.payee.kind === "agency" ? `事務所・${g.rows.length}名` : "個人（直接支払）"}</span>
                      </th>
                      <td><Contact name={g.payee.contactName} email={g.payee.contactEmail} /></td>
                      <Totals t={g.totals} />
                      <td className="num">
                        <button type="button" className="btn ghost small" disabled={busy != null}
                          onClick={() => void csv(g.payee.kind === "agency" ? { agencyId: g.payee.id } : { castId: g.payee.id })}>CSV</button>
                      </td>
                    </tr>
                    {g.rows.map((r) => (
                      <CastRows key={r.key} r={r} s={s} open={open.has(r.key)} onToggle={() => toggle(r.key)} indent cols={9}
                        onCsv={() => void csv({ castId: r.castId })} busy={busy != null} onDeleteAdjustment={delAdj} />
                    ))}
                  </tbody>
                )) : (
                  <tbody>
                    {rows.map((r) => (
                      <CastRows key={r.key} r={r} s={s} open={open.has(r.key)} onToggle={() => toggle(r.key)} showAgency cols={10}
                        onCsv={() => void csv({ castId: r.castId })} busy={busy != null} onDeleteAdjustment={delAdj} />
                    ))}
                  </tbody>
                )}
                <tfoot>
                  <tr>
                    <th scope="row" colSpan={view === "cast" ? 3 : 2}>{q.trim() ? "検索結果の合計" : "合計"}</th>
                    <Totals t={filteredTotals} />
                    <td />
                  </tr>
                </tfoot>
              </table>
            </section>
          )}

          {s.canAdjust && hasRole(me, "finance") ? <AdjustPanel s={s} onAdded={st.reload} /> : null}
          <ClosePanel s={s} canClose={hasRole(me, "finance")} onClosed={async () => { await st.reload(); await months.reload(); }} />
          <p className="sub roy-rates-line">
            {s.state === "closed" ? "確定時の率" : "この月の計算に使う率"}：{ratesText(s.settings)}
            {" "}<a href="/admin/royalties?tab=rates">率の設定</a>
          </p>
        </>
      )}
      {toast.node}
    </>
  );
}

function sumRows(rows: RoyaltyCastRow[]): RoyaltyTotals {
  return rows.reduce((t, r) => ({
    sales: t.sales + r.sales, refunds: t.refunds + r.refunds, gross: t.gross + r.gross, tax: t.tax + r.tax, fee: t.fee + r.fee, net: t.net + r.net,
    adjustment: t.adjustment + r.adjustment, royalty: t.royalty + r.royalty, withholdingAmount: t.withholdingAmount + r.withholdingAmount,
    payment: t.payment + r.payment, carryOut: t.carryOut + r.carryOut,
  }), { sales: 0, refunds: 0, gross: 0, tax: 0, fee: 0, net: 0, adjustment: 0, royalty: 0, withholdingAmount: 0, payment: 0, carryOut: 0 });
}

function Th({ k, sort, setSort, num, children }: { k: SortKey; sort: Sort; setSort: (s: Sort) => void; num?: boolean; children: ReactNode }) {
  const active = sort.key === k;
  return (
    <th scope="col" className={num ? "num" : undefined} aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button type="button" className="sort" onClick={() => setSort({ key: k, dir: active ? (sort.dir === 1 ? -1 : 1) : num ? -1 : 1 })}>
        {children}<span aria-hidden="true">{active ? (sort.dir === 1 ? " ▲" : " ▼") : " ↕"}</span>
      </button>
    </th>
  );
}

function Contact({ name, email }: { name: string | null; email: string | null }) {
  if (!name && !email) return <Status s="review" label="未登録" />;
  return (
    <span className="roy-contact">
      {name ?? "—"}
      {email ? <a className="sub" href={`mailto:${email}`}>{email}</a> : null}
    </span>
  );
}

function Totals({ t }: { t: RoyaltyTotals }) {
  return (
    <>
      <td className="num">{countText(t.sales, t.refunds)}</td>
      <td className="num">{yenS(t.gross)}</td>
      <td className="num">{yenS(t.net)}</td>
      <td className="num">{yenS(t.royalty)}</td>
      <td className="num">{yenS(t.withholdingAmount)}</td>
      <td className="num strong">{yenS(t.payment)}</td>
    </>
  );
}

function CastRows({ r, s: st, open, onToggle, onCsv, busy, indent, showAgency, cols, onDeleteAdjustment }: {
  r: RoyaltyCastRow; s: RoyaltyStatement; open: boolean; onToggle: () => void; onCsv: () => void; busy: boolean; indent?: boolean; showAgency?: boolean; cols: number;
  onDeleteAdjustment: (a: RoyaltyAdjustment) => void;
}) {
  const s = st.settings;
  const detailId = `roy-d-${r.key.replace(/[^a-z0-9]/gi, "")}`;
  return (
    <>
      <tr className={indent ? "roy-cast indent" : "roy-cast"}>
        <th scope="row">
          <button type="button" className="disclose" aria-expanded={open} aria-controls={detailId} onClick={onToggle}>
            <span aria-hidden="true">{open ? "▾" : "▸"}</span> {r.castName}
          </button>
          {r.review.length ? <span className="st ng roy-flag">要確認</span> : null}
        </th>
        {showAgency ? <td>{r.agencyName ?? <span className="sub">（個人）</span>}</td> : null}
        <td>{indent ? <span className="sub">{r.withholding ? "源泉徴収あり" : "源泉徴収なし"}</span> : <Contact name={r.payee.contactName} email={r.payee.contactEmail} />}</td>
        <td className="num">{countText(r.sales, r.refunds)}</td>
        <td className="num">{yenS(r.gross)}</td>
        <td className="num">{yenS(r.net)}</td>
        <td className="num" title={yenE4(r.royaltyE4)}>{yenS(r.royalty)}</td>
        <td className="num">{yenS(r.withholdingAmount)}</td>
        <td className="num strong">{yenS(r.payment)}</td>
        <td className="num"><button type="button" className="btn ghost small" disabled={busy} onClick={onCsv} aria-label={`${r.castName} の CSV`}>CSV</button></td>
      </tr>
      {open ? (
        <tr className="roy-detail" id={detailId}>
          <td colSpan={cols}>
            <p className="sub roy-terms">{termsText(r)}</p>
            <table className="t roy-lines">
              <caption className="visually-hidden">{r.castName} の内訳</caption>
              <thead>
                <tr><th scope="col">作品・決済</th><th scope="col" className="num">件数</th><th scope="col">計算式</th></tr>
              </thead>
              <tbody>
                {r.lines.map((l) => (
                  <tr key={l.key} className={l.kind === "refund" ? "refund" : undefined}>
                    <td>
                      {l.productTitle}
                      <div className="sub">{PROVIDER_LABEL[l.provider]}{l.kind === "refund" ? "・返金" : ""}{l.inPeriod ? "" : "・期間外"}</div>
                    </td>
                    <td className="num">{l.kind === "refund" ? `返金${l.refunds}` : `販売${l.sales}`}{l.carried ? <div className="sub">前月以前分 {l.carried}</div> : null}</td>
                    <td>
                      <code className="formula">{lineFormula(l, { wholeYen: true })}</code>
                      {l.review.map((x) => <span key={x} className="st ng roy-flag">{ROYALTY_REVIEW_LABEL[x]}</span>)}
                    </td>
                  </tr>
                ))}
                {r.adjustments.map((a) => (
                  <tr key={a.id} className="roy-adjust">
                    <td>{a.kind === "carry" ? "前月からの繰越" : "調整"}<div className="sub">{a.createdByEmail ?? (a.sourceMonth ? `${monthLabel(a.sourceMonth)}の確定時` : "")}</div></td>
                    <td className="num">{yenS(a.amount)}</td>
                    <td>
                      <code className="formula">{a.reason}</code>
                      {st.canAdjust && a.kind === "manual" ? (
                        <button type="button" className="btn danger small roy-flag" disabled={busy} onClick={() => onDeleteAdjustment(a)} aria-label={`調整「${a.reason}」を削除`}>削除</button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* M72: lines leave out the part under ¥1; only the total shows it, then cuts it. */}
            <p className="hint">各行の分配額は1円未満を省いて表示しています。合計は1円未満まで足してから切り捨てます。</p>
            <p className="formula-total"><code className="formula">{castFormula(r, s)}</code></p>
            {r.review.includes("negative") ? (
              <p className="note caution">
                返金が売上を上回るため今月の支払はありません。{st.state === "closed" ? `${yenS(r.carryOut)} を翌月に繰り越しました。` : `確定時に ${yenS(r.carryOut)} を翌月に繰り越します。`}
              </p>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}

/** Contract terms of a talent's lines, once (lines differ only when a contract changed mid-month). */
function termsText(r: RoyaltyCastRow): string {
  const seen = new Set<string>();
  for (const l of r.lines) seen.add(`料率 ${pct(l.rateBps)}（${ROYALTY_BASE_LABEL[l.royaltyBase]}に対して）・ロイヤリティ期間 ${royaltyPeriodText(l)}`);
  return [...seen].slice(0, 3).join(" ／ ") + (seen.size > 3 ? " ほか" : "");
}

function ClosePanel({ s, canClose, onClosed }: { s: RoyaltyStatement; canClose: boolean; onClosed: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [ok, setOk] = useState(false);
  const review = s.casts.filter((c) => c.review.length).length;
  const estimates = s.coverage.reduce((n, c) => n + c.sales - c.actual, 0);
  return (
    <section className="panel" aria-labelledby="roy-close">
      <h2 id="roy-close">月の確定</h2>
      {s.state === "closed" ? (
        <p className="sub">{monthLabel(s.month)}は確定済みです。この月の金額は以後変わりません。</p>
      ) : s.closeBlocked === "not_ended" ? (
        <p className="sub">{monthLabel(s.month)}が終わってから確定できます（日本時間）。</p>
      ) : s.closeBlocked === "not_next" && s.month < s.firstOpenMonth ? (
        <p className="sub">
          この月は確定の対象外です。確定は <a href={`/admin/royalties?month=${s.firstOpenMonth}`}>{monthLabel(s.firstOpenMonth)}</a> から 1 か月ずつ順番に行い、
          それより前の日付の売上・返金はその月の明細にまとめて入ります。
        </p>
      ) : s.closeBlocked === "not_next" ? (
        <p className="sub">月は古い順に確定します。先に <a href={`/admin/royalties?month=${s.firstOpenMonth}`}>{monthLabel(s.firstOpenMonth)}</a> を確定してください。</p>
      ) : !canClose ? (
        <p className="sub">確定は経理・管理者が行います。</p>
      ) : (
        <Fragment>
          <p className="note caution">確定すると、この月の明細・手数料（実額か概算か）・料率が固定されます（元に戻せません）。</p>
          <Help lead={`${monthLabel(s.month)}より前の未計上分もこの月に含まれます。`}>
            遅れて届いた注文・返金もこの月に含まれます。返金超過のタレントは翌月に繰り越します。
          </Help>
          {review ? <p className="note caution">要確認のタレントが {review} 名います。内訳を確認してから確定してください。</p> : null}
          {s.payoutIssues ? <p className="note caution">支払レポートの照合で未確認の項目が {s.payoutIssues} 件あります（<a href="/admin/payouts">照合を開く</a>）。</p> : null}
          {estimates ? <p className="sub">手数料が概算のままの売上が {estimates} 件あります。支払レポートを取り込むと実額に置き換わります。</p> : null}
          <label className="confirm"><input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} />ストアの支払明細と照合し、金額を確認した</label>
          <button type="button" className="btn" disabled={!ok || busy != null}
            onClick={() => void run("close", async () => { await adm("POST", "royalties/close", { month: s.month }); setOk(false); await onClosed(); }, `${monthLabel(s.month)}を確定しました`)}>
            {monthLabel(s.month)}を確定する
          </button>
        </Fragment>
      )}
      {toast.node}
    </section>
  );
}

/** Manual correction of a talent's royalty in an open month (before rounding and withholding). */
function AdjustPanel({ s, onAdded }: { s: RoyaltyStatement; onAdded: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const payees = useAdmin<{ items: AdminPayee[] }>("payees");
  const [castId, setCastId] = useState("");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const id = useId();
  const casts = (payees.data?.items ?? []).filter((p) => p.kind === "cast").sort((a, b) => a.name.localeCompare(b.name, "ja"));
  const valid = castId && /^-?\d{1,8}$/.test(amount.trim()) && Number(amount) !== 0 && reason.trim().length >= 5;
  return (
    <section className="panel" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>調整を追加（{monthLabel(s.month)}）</h2>
      <Help lead="計算の訂正や契約上の追加・差し引きに使います。">
        分配額に足してから 1 円未満を切り捨て、源泉徴収を計算します。確定した月には追加できません。
      </Help>
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        const p = casts.find((c) => c.id === castId);
        if (!p) return;
        void run("adj", async () => {
          await adm("POST", "royalties/adjustments", { month: s.month, castId, agencyId: p.agencyId, amount: Number(amount), reason: reason.trim() });
          setAmount("");
          setReason("");
          await onAdded();
        }, "調整を追加しました");
      }}>
        <div className="two">
          <div className="field">
            <label htmlFor={`${id}-cast`}>タレント</label>
            <select id={`${id}-cast`} className="input sm" required value={castId} onChange={(e) => setCastId(e.target.value)}>
              <option value="">選んでください</option>
              {casts.map((c) => <option key={c.id} value={c.id}>{c.name}{c.agencyName ? `（${c.agencyName}）` : "（個人）"}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor={`${id}-amount`}>金額（円）</label>
            <input id={`${id}-amount`} className="input sm" inputMode="numeric" required pattern="-?[0-9]{1,8}" aria-describedby={`${id}-amount-h`}
              value={amount} onChange={(e) => setAmount(e.target.value)} />
            <span className="hint" id={`${id}-amount-h`}>差し引く場合はマイナス（例：-500）</span>
          </div>
        </div>
        <div className="field">
          <label htmlFor={`${id}-reason`}>理由（5 文字以上。明細と CSV に載ります）</label>
          <input id={`${id}-reason`} className="input sm" required minLength={5} maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <div className="btn-row"><button className="btn" disabled={!valid || busy != null}>調整を追加</button></div>
      </form>
      {toast.node}
    </section>
  );
}

/** Each talent's rate for download cards (ADR-0040 §15): card royalties are the list price (tax excluded) × this rate. */
function CardRatesPanel({ onSaved }: { onSaved: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const rates = useAdmin<{ items: CardRoyaltyRate[] }>("royalties/card-rates");
  const [edit, setEdit] = useState<Record<string, string>>({});
  const id = useId();
  const valid = (v: string) => v.trim() === "" || (/^\d{1,3}(\.\d{1,2})?$/.test(v.trim()) && Number(v) <= 100);
  const save = (r: CardRoyaltyRate) => run(`rate-${r.castId}`, async () => {
    const v = (edit[r.castId] ?? "").trim();
    const out = await adm<{ items: CardRoyaltyRate[] }>("PUT", "royalties/card-rates", { castId: r.castId, cardRoyaltyBps: v === "" ? null : toBps(v) });
    rates.setData(out);
    setEdit(({ [r.castId]: _, ...rest }) => rest);
    await onSaved();
  }, `${r.name}のカードの料率を保存しました`);
  return (
    <section className="panel" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>ダウンロードカードの料率</h2>
      <Help lead="カードのロイヤリティは「定価（税抜）× この料率」です。空欄は契約の料率を使います。">
        <p>お店の卸値は明細に出ません。お店によって卸値が違うときは、販売を記録するときにその記録だけ料率を変えられます。</p>
        <p>変更は、ロイヤリティを確定していない月の販売に反映されます。タレントの今の契約に保存します。</p>
      </Help>
      {!rates.data ? <Loading error={rates.error} /> : rates.data.items.length === 0 ? <p className="empty">契約のあるタレントがいません。</p> : (
        <div className="table-scroll">
          <table className="t">
            <caption className="visually-hidden">タレントごとのカードの料率</caption>
            <thead>
              <tr><th scope="col">タレント</th><th scope="col" className="num">契約の料率</th><th scope="col">カードの料率</th><th scope="col"><span className="visually-hidden">操作</span></th></tr>
            </thead>
            <tbody>
              {rates.data.items.map((r) => {
                const editing = edit[r.castId] != null;
                const v = edit[r.castId] ?? "";
                return (
                  <tr key={r.castId}>
                    <th scope="row">{r.name}<div className="sub">{r.agencyName ?? "個人"}</div></th>
                    <td className="num">{r.royaltyBps == null ? "未設定" : pct(r.royaltyBps)}</td>
                    <td>
                      {editing ? (
                        <form className="rate-edit" onSubmit={(e) => { e.preventDefault(); if (valid(v)) void save(r); }}>
                          <label className="visually-hidden" htmlFor={`${id}-${r.castId}`}>{r.name}のカードの料率（%）</label>
                          <span className="unit">
                            <input id={`${id}-${r.castId}`} className="input sm" inputMode="decimal" value={v} placeholder="契約と同じ"
                              aria-invalid={!valid(v)} onChange={(e) => setEdit({ ...edit, [r.castId]: e.target.value })} />%
                          </span>
                          <button className="btn small" disabled={!valid(v) || busy != null}>保存</button>
                          <button type="button" className="btn ghost small" onClick={() => setEdit(({ [r.castId]: _, ...rest }) => rest)}>やめる</button>
                        </form>
                      ) : (
                        <span>{r.cardRoyaltyBps == null ? `契約と同じ（${r.royaltyBps == null ? "未設定" : pct(r.royaltyBps)}）` : pct(r.cardRoyaltyBps)}</span>
                      )}
                    </td>
                    {/* M74: 「変更」 in its own column at the right, so the buttons line up whatever the rate text. */}
                    <td className="num">
                      {editing ? null : (
                        <button type="button" className="btn ghost small" aria-label={`${r.name}のカードの料率を変更`}
                          onClick={() => setEdit({ ...edit, [r.castId]: r.cardRoyaltyBps == null ? "" : toPct(r.cardRoyaltyBps) })}>変更</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {toast.node}
    </section>
  );
}

const toPct = (bps: number) => String(bps / 100);
const toBps = (v: string) => Math.round(Number(v) * 100);

/** 「消費税 10%・App Store 15%・…」 */
function ratesText(r: SettlementSettings): string {
  return `消費税 ${pct(r.taxRateBps)}・App Store ${pct(r.feeBps.apple)}・Google Play ${pct(r.feeBps.google)}・Web ${pct(r.feeBps.stripe)}・`
    + `源泉徴収 ${pct(r.withholdingBps)}（${yenS(r.withholdingThreshold)} 超の部分 ${pct(r.withholdingHighBps)}）`;
}

function SettingsPanel({ canEdit, onSaved }: { canEdit: boolean; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const cur = useAdmin<SettlementSettings>("royalties/settings");
  const [f, setF] = useState<Record<string, string> | null>(null);
  const base = cur.data;
  const form = f ?? (base ? {
    tax: toPct(base.taxRateBps), apple: toPct(base.feeBps.apple), google: toPct(base.feeBps.google), stripe: toPct(base.feeBps.stripe),
    wh: toPct(base.withholdingBps), whHigh: toPct(base.withholdingHighBps), threshold: String(base.withholdingThreshold),
  } : null);
  const field = (k: string, label: string, unit = "%") => form ? (
    <div className="field">
      <label htmlFor={`set-${k}`}>{label}</label>
      <span className="unit"><input id={`set-${k}`} className="input sm" inputMode="decimal" required value={form[k]} onChange={(e) => setF({ ...form, [k]: e.target.value })} />{unit}</span>
    </div>
  ) : null;
  return (
    <section className="panel" aria-labelledby="roy-settings">
      <h2 id="roy-settings">計算に使う率</h2>
      <p className="sub">{base ? `今の率：${ratesText(base)}` : "読み込み中…"}</p>
      <Help field lead="変更は未確定の月にだけ反映されます。">
        手数料は概算です。源泉徴収の対象・税率は税理士に確認のうえ設定してください。
      </Help>
      {canEdit && form ? (
        <details>
          <summary>率を変更する</summary>
          <form className="form" onSubmit={(e) => {
            e.preventDefault();
            void run("settings", async () => {
              await adm("PUT", "royalties/settings", {
                taxRateBps: toBps(form.tax ?? ""), feeBps: { apple: toBps(form.apple ?? ""), google: toBps(form.google ?? ""), stripe: toBps(form.stripe ?? ""), card: base?.feeBps.card ?? 0 },
                withholdingBps: toBps(form.wh ?? ""), withholdingHighBps: toBps(form.whHigh ?? ""), withholdingThreshold: Math.round(Number(form.threshold)),
              });
              setF(null);
              await cur.reload();
              await onSaved();
            }, "率を保存しました");
          }}>
            <div className="two">{field("tax", "消費税率")}{field("apple", "App Store 手数料")}</div>
            <div className="two">{field("google", "Google Play 手数料")}{field("stripe", "Web（Stripe）手数料")}</div>
            <div className="two">{field("wh", "源泉徴収率")}{field("whHigh", "源泉徴収率（超過部分）")}</div>
            <div className="two">{field("threshold", "超過部分の基準額", "円")}</div>
            <button className="btn ghost" disabled={busy != null}>保存</button>
          </form>
        </details>
      ) : null}
      {toast.node}
    </section>
  );
}
