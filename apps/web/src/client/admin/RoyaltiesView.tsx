"use client";
import {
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
  type RoyaltyCastRow,
  type RoyaltyMonthSummary,
  type RoyaltyStatement,
  type RoyaltyTotals,
  type SettlementSettings,
  yenE4,
} from "@mimii/domain";
import { useSearchParams } from "next/navigation";
import { Fragment, type ReactNode, useMemo, useState } from "react";
import { apiDownload } from "../api";
import { adm, fmtDate, hasRole, Loading, PageHead, Status, useAction, useAdmin, useMe, useToast } from "./ui";

type SortKey = "name" | "agency" | "sales" | "gross" | "net" | "royalty" | "payment";
type Sort = { key: SortKey; dir: 1 | -1 };
type View = "payee" | "cast";

const yenS = (n: number) => `${n < 0 ? "−" : ""}¥${Math.abs(n).toLocaleString("ja-JP")}`;
const monthLabel = (m: string) => `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月`;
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
const cmp = (a: string | number, b: string | number) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "ja"));

export function RoyaltiesView() {
  const me = useMe();
  const params = useSearchParams();
  const months = useAdmin<{ months: RoyaltyMonthSummary[]; firstOpenMonth: string; currentMonth: string }>("royalties/months");
  const month = params.get("month") ?? (months.data ? addMonths(months.data.currentMonth, -1) : null);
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

  return (
    <>
      <PageHead title="ロイヤリティ精算">
        <a className="btn ghost" href="/admin/payees">支払先・担当者</a>
        <button type="button" className="btn" disabled={!s || busy != null || rows.length === 0} onClick={() => void csv(q.trim() ? { q: q.trim() } : {})}>
          {q.trim() ? `検索結果を CSV（${rows.length}名）` : "CSV を書き出す"}
        </button>
      </PageHead>

      <nav className="roy-months" aria-label="対象月">
        <a className="btn ghost small" href={`/admin/royalties?month=${addMonths(month, -1)}`} aria-label="前の月">‹</a>
        <label className="visually-hidden" htmlFor="roy-month">対象月</label>
        <select id="roy-month" className="input sm" value={month} onChange={(e) => { location.href = `/admin/royalties?month=${e.target.value}`; }}>
          {[...new Set([month, ...months.data.months.map((m) => m.month)])].sort().reverse().map((m) => {
            const info = months.data?.months.find((x) => x.month === m);
            return <option key={m} value={m}>{monthLabel(m)}{info?.state === "closed" ? "（確定）" : ""}</option>;
          })}
        </select>
        <a className="btn ghost small" href={`/admin/royalties?month=${addMonths(month, 1)}`} aria-label="次の月">›</a>
        {s ? (s.state === "closed"
          ? <Status s="ok" label={`確定済み（${fmtDate(s.closedAt)}${s.closedByEmail ? `・${s.closedByEmail}` : ""}）`} />
          : <Status s="review" label="見込み（未確定）" />) : null}
      </nav>

      {!s ? <Loading error={st.error} /> : (
        <>
          {s.environment === "sandbox" ? <p className="note warn">テスト環境です。サンドボックス（テスト決済）の注文で計算しています。</p> : null}
          <div className="cards">
            <div className="stat"><b>{yenS(s.totals.gross)}</b><span>売上（税込）・{s.totals.sales}件{s.totals.refunds ? `／返金${s.totals.refunds}件` : ""}</span></div>
            <div className="stat"><b>{yenS(s.totals.net)}</b><span>純売上（税・手数料控除後）</span></div>
            <div className="stat"><b>{yenS(s.totals.royalty)}</b><span>分配額</span></div>
            <div className="stat"><b>{yenS(s.totals.withholdingAmount)}</b><span>源泉徴収</span></div>
            <div className={`stat${s.casts.some((c) => c.review.length) ? " alert" : ""}`}><b>{yenS(s.totals.payment)}</b><span>支払額・{s.casts.length}名{s.casts.some((c) => c.review.length) ? "・要確認あり" : ""}</span></div>
          </div>
          <p className="sub">
            {s.state === "closed" ? "確定した月の金額は変わりません。確定後の返金や遅れて届いた注文は、翌月以降の明細で精算します。" :
              "見込みです。手数料は概算率で計算しています（ストアの支払明細との突き合わせは確定前に行ってください）。返金は返金した月に差し引きます。"}
          </p>

          <div className="roy-tools">
            <label className="visually-hidden" htmlFor="roy-q">検索</label>
            <input id="roy-q" className="input sm" type="search" placeholder="タレント・事務所・担当者・作品で検索" value={q} onChange={(e) => setQ(e.target.value)} />
            <div className="chips" role="group" aria-label="表示単位">
              <button type="button" className="chip" aria-pressed={view === "payee"} onClick={() => { setView("payee"); setSort({ key: "agency", dir: 1 }); }}>事務所（支払先）別</button>
              <button type="button" className="chip" aria-pressed={view === "cast"} onClick={() => { setView("cast"); setSort({ key: "name", dir: 1 }); }}>タレント別</button>
            </div>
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
                    <Th k="sales" sort={sort} setSort={setSort} num>販売</Th>
                    <Th k="gross" sort={sort} setSort={setSort} num>売上（税込）</Th>
                    <Th k="net" sort={sort} setSort={setSort} num>純売上</Th>
                    <Th k="royalty" sort={sort} setSort={setSort} num>分配額</Th>
                    <th scope="col" className="num">源泉</th>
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
                      <CastRows key={r.key} r={r} s={s.settings} open={open.has(r.key)} onToggle={() => toggle(r.key)} indent cols={9}
                        onCsv={() => void csv({ castId: r.castId })} busy={busy != null} />
                    ))}
                  </tbody>
                )) : (
                  <tbody>
                    {rows.map((r) => (
                      <CastRows key={r.key} r={r} s={s.settings} open={open.has(r.key)} onToggle={() => toggle(r.key)} showAgency cols={10}
                        onCsv={() => void csv({ castId: r.castId })} busy={busy != null} />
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

          <div className="cols">
            <ClosePanel s={s} canClose={hasRole(me, "finance")} onClosed={async () => { await st.reload(); await months.reload(); }} />
            <SettingsPanel s={s} canEdit={hasRole(me, "finance")} onSaved={st.reload} />
          </div>
        </>
      )}
      {toast.node}
    </>
  );
}

function sumRows(rows: RoyaltyCastRow[]): RoyaltyTotals {
  return rows.reduce((t, r) => ({
    sales: t.sales + r.sales, refunds: t.refunds + r.refunds, gross: t.gross + r.gross, tax: t.tax + r.tax, fee: t.fee + r.fee, net: t.net + r.net,
    royalty: t.royalty + r.royalty, withholdingAmount: t.withholdingAmount + r.withholdingAmount, payment: t.payment + r.payment,
  }), { sales: 0, refunds: 0, gross: 0, tax: 0, fee: 0, net: 0, royalty: 0, withholdingAmount: 0, payment: 0 });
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
  if (!name && !email) return <span className="sub warn-text">未登録</span>;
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
      <td className="num">{t.sales}{t.refunds ? <span className="sub">／返{t.refunds}</span> : null}</td>
      <td className="num">{yenS(t.gross)}</td>
      <td className="num">{yenS(t.net)}</td>
      <td className="num">{yenS(t.royalty)}</td>
      <td className="num">{yenS(t.withholdingAmount)}</td>
      <td className="num strong">{yenS(t.payment)}</td>
    </>
  );
}

function CastRows({ r, s, open, onToggle, onCsv, busy, indent, showAgency, cols }: {
  r: RoyaltyCastRow; s: SettlementSettings; open: boolean; onToggle: () => void; onCsv: () => void; busy: boolean; indent?: boolean; showAgency?: boolean; cols: number;
}) {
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
        <td>{indent ? <span className="sub">{r.withholding ? "源泉あり" : "源泉なし"}</span> : <Contact name={r.payee.contactName} email={r.payee.contactEmail} />}</td>
        <td className="num">{r.sales}{r.refunds ? <span className="sub">／返{r.refunds}</span> : null}</td>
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
                    <td className="num">{l.kind === "refund" ? `返金 ${l.refunds}` : l.sales}{l.carried ? <div className="sub">前月以前分 {l.carried}</div> : null}</td>
                    <td>
                      <code className="formula">{lineFormula(l)}</code>
                      {l.review.map((x) => <span key={x} className="st ng roy-flag">{ROYALTY_REVIEW_LABEL[x]}</span>)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="formula-total"><code className="formula">{castFormula(r, s)}</code></p>
            {r.review.includes("negative") ? <p className="note warn">{ROYALTY_REVIEW_LABEL.negative}。今月の支払はありません。</p> : null}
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
  return (
    <section className="panel" aria-labelledby="roy-close">
      <h2 id="roy-close">月の確定</h2>
      {s.state === "closed" ? (
        <p className="sub">{monthLabel(s.month)}は確定済みです。この月の金額は以後変わりません。</p>
      ) : s.closeBlocked === "not_ended" ? (
        <p className="sub">{monthLabel(s.month)}が終わってから確定できます（日本時間）。</p>
      ) : s.closeBlocked === "not_next" ? (
        <p className="sub">月は順番に確定します。先に <a href={`/admin/royalties?month=${s.firstOpenMonth}`}>{monthLabel(s.firstOpenMonth)}</a> を確定してください。</p>
      ) : !canClose ? (
        <p className="sub">確定は経理・管理者が行います。</p>
      ) : (
        <Fragment>
          <p className="sub">確定すると、この月の明細と計算に使った料率が固定されます。{monthLabel(s.month)}より前の未計上分（遅れて届いた注文・返金）もこの月に含まれます。</p>
          {review ? <p className="note warn">要確認のタレントが {review} 名います。内訳を確認してから確定してください。</p> : null}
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

const toPct = (bps: number) => String(bps / 100);
const toBps = (v: string) => Math.round(Number(v) * 100);

function SettingsPanel({ s, canEdit, onSaved }: { s: RoyaltyStatement; canEdit: boolean; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const cur = useAdmin<SettlementSettings>("royalties/settings");
  const [f, setF] = useState<Record<string, string> | null>(null);
  const shown = s.settings;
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
      <p className="sub">
        {s.state === "closed" ? "確定時の率：" : "この月の見込みに使っている率："}
        消費税 {pct(shown.taxRateBps)}・App Store {pct(shown.feeBps.apple)}・Google Play {pct(shown.feeBps.google)}・Web {pct(shown.feeBps.stripe)}・
        源泉 {pct(shown.withholdingBps)}（{yenS(shown.withholdingThreshold)} 超の部分 {pct(shown.withholdingHighBps)}）
      </p>
      <p className="hint">手数料は概算です。源泉徴収の対象・税率は税理士に確認のうえ設定してください。変更は未確定の月にだけ反映されます。</p>
      {canEdit && form ? (
        <details>
          <summary>率を変更する</summary>
          <form className="form" onSubmit={(e) => {
            e.preventDefault();
            void run("settings", async () => {
              await adm("PUT", "royalties/settings", {
                taxRateBps: toBps(form.tax ?? ""), feeBps: { apple: toBps(form.apple ?? ""), google: toBps(form.google ?? ""), stripe: toBps(form.stripe ?? "") },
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
            {field("threshold", "超過部分の基準額", "円")}
            <button className="btn ghost" disabled={busy != null}>率を保存</button>
          </form>
        </details>
      ) : null}
      {toast.node}
    </section>
  );
}
