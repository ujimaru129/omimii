"use client";
import {
  PAYOUT_FILE_MAX_CHARS,
  PAYOUT_ISSUE_HINT,
  PAYOUT_ISSUE_LABEL,
  PAYOUT_PARSE_LABEL,
  PAYOUT_PROVIDER_REPORT,
  PAYOUT_SKIP_LABEL,
  type PayoutImportResult,
  type PayoutIssue,
  type PayoutParseProblem,
  type PayoutReportSummary,
  type PayoutSkip,
  PROVIDER_LABEL,
  type PayoutProviderName as Provider,
} from "@mimii/domain";
import { useId, useMemo, useRef, useState } from "react";
import { ApiError } from "../api";
import { adm, adminErrorText, fmtDate, fmtDay, Help, hasRole, Loading, PageHead, useAction, useAdmin, useMe, useToast } from "./ui";

const yenS = (n: number) => `${n < 0 ? "−" : ""}¥${Math.abs(n).toLocaleString("ja-JP")}`;
const ORDER_STATE: Record<string, string> = {
  paid: "支払い済み", partially_refunded: "一部返金", refunded: "返金済み", revoked: "権利停止", pending: "支払い待ち", created: "作成", failed: "失敗", canceled: "取消",
};
const PROVIDERS: Provider[] = ["apple", "google", "stripe"];
const FLAG: PayoutIssue["kind"][] = ["refund_missing", "partial_refund_missing"];
type Filter = "open" | "checked" | "all";

/** Parse problems come back as "missing_columns: a, b" (400); conflicts carry a reason. */
function importErrorText(e: unknown): string {
  if (e instanceof ApiError && e.status === 400) {
    const m = /^(\w+): ?(.*)$/s.exec(e.message);
    const label = m ? PAYOUT_PARSE_LABEL[m[1] as PayoutParseProblem] : undefined;
    if (label) return `${label}${m?.[2] ? `：${m[2]}` : ""}`;
  }
  return adminErrorText(e);
}

const skippedText = (s: Partial<Record<PayoutSkip, number>>) =>
  Object.entries(s).map(([k, v]) => `${PAYOUT_SKIP_LABEL[k as PayoutSkip]} ${v} 行`).join("、");

export function PayoutsView() {
  const me = useMe();
  const canEdit = hasRole(me, "finance");
  const reports = useAdmin<{ items: PayoutReportSummary[] }>("payouts/reports");
  const [reportId, setReportId] = useState<string | null>(null);
  const issues = useAdmin<{ items: PayoutIssue[] }>(`payouts/issues${reportId ? `?reportId=${reportId}` : ""}`);
  const [filter, setFilter] = useState<Filter>("open");
  const reloadAll = async () => { await Promise.all([reports.reload(), issues.reload()]); };

  const list = issues.data?.items ?? [];
  const counts = { open: list.filter((i) => !i.acknowledged).length, checked: list.filter((i) => i.acknowledged).length, all: list.length };
  const shown = useMemo(() => list.filter((i) => (filter === "all" ? true : filter === "open" ? !i.acknowledged : !!i.acknowledged)), [list, filter]);
  const selected = reports.data?.items.find((r) => r.id === reportId) ?? null;

  if (!reports.data) return <Loading error={reports.error} />;
  return (
    <>
      <PageHead title="支払レポートの照合" crumbs={[{ href: "/admin/royalties", label: "ロイヤリティ精算" }]}>
        <a className="btn ghost" href="/admin/royalties">精算に戻る</a>
      </PageHead>
      <Help lead="各ストア・Stripe の支払レポートを取り込み、注文と突き合わせます。">
        <p>金額が合う注文は、ロイヤリティ精算の手数料に実額を使います（未確定の月のみ）。</p>
        <p>レポートだけで権利を止めたり付けたりはしません。</p>
      </Help>

      {canEdit ? <ImportPanel onImported={async (r) => { setReportId(null); await reloadAll(); return r; }} /> : null}

      <section className="panel" aria-labelledby="pay-reports">
        <h2 id="pay-reports">取り込んだレポート</h2>
        {reports.data.items.length === 0 ? <p className="empty">まだ取り込んでいません。</p> : (
          <div className="table-scroll">
            <table className="t pay-table">
              <caption className="visually-hidden">取り込んだ支払レポート（新しい順）</caption>
              <thead>
                <tr>
                  <th scope="col">決済・期間</th><th scope="col">ファイル</th><th scope="col" className="num">行</th>
                  <th scope="col" className="num">入金額</th><th scope="col" className="num">手数料</th><th scope="col">照合</th>
                  <th scope="col"><span className="visually-hidden">操作</span></th>
                </tr>
              </thead>
              <tbody>
                {reports.data.items.map((r) => (
                  <ReportRow key={r.id} r={r} canEdit={canEdit} selected={reportId === r.id}
                    onSelect={() => { setReportId(reportId === r.id ? null : r.id); setFilter("open"); }}
                    onDeleted={async () => { if (reportId === r.id) setReportId(null); await reloadAll(); }} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="pay-issues">
        <div className="panel-head">
          <h2 id="pay-issues">照合の結果{selected ? `：${PROVIDER_LABEL[selected.provider]} ${fmtDay(selected.periodStart)}〜${fmtDay(selected.periodEnd)}` : ""}</h2>
          {selected ? <button type="button" className="btn ghost small" onClick={() => setReportId(null)}>すべてのレポート</button> : null}
        </div>
        <div className="chips" role="group" aria-label="表示">
          {(["open", "checked", "all"] as Filter[]).map((f) => (
            <button key={f} type="button" className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === "open" ? "未確認" : f === "checked" ? "確認済み" : "すべて"}（{counts[f]}）
            </button>
          ))}
        </div>
        {!issues.data ? <Loading error={issues.error} /> : shown.length === 0 ? (
          <p className="empty">{filter === "open" ? "未確認の項目はありません。" : "該当する項目はありません。"}</p>
        ) : (
          <div className="table-scroll">
            <table className="t pay-issues">
              <caption className="visually-hidden">照合の結果</caption>
              <thead>
                <tr><th scope="col">内容</th><th scope="col">決済・ID</th><th scope="col" className="num">レポート</th><th scope="col">注文</th><th scope="col">対応</th></tr>
              </thead>
              <tbody>
                {shown.map((i) => <IssueRow key={`${i.kind}:${i.id}`} i={i} canEdit={canEdit} onChanged={reloadAll} />)}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function ImportPanel({ onImported }: { onImported: (r: PayoutImportResult) => Promise<PayoutImportResult> }) {
  const [provider, setProvider] = useState<Provider>("stripe");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [inputKey, setInputKey] = useState(0);
  const fileId = useId();
  const input = useRef<HTMLInputElement>(null);
  const submit = async () => {
    if (!file) return;
    setBusy(true);
    setResult(null);
    try {
      if (file.size > PAYOUT_FILE_MAX_CHARS) throw new ApiError(400, "invalid_input", `too_many_lines: ${Math.round(file.size / 1e6)}MB`);
      const content = await file.text();
      const r = await adm<PayoutImportResult>("POST", "payouts/reports", { provider, filename: file.name, content });
      await onImported(r);
      const skipped = skippedText(r.report.skipped);
      setResult({
        ok: true,
        text: `「${r.report.filename}」を取り込みました（${fmtDay(r.report.periodStart)}〜${fmtDay(r.report.periodEnd)}、${r.inserted} 行${r.duplicates ? `。ほかのファイルと重複した ${r.duplicates} 行は除外` : ""}${skipped ? `。対象外：${skipped}` : ""}）。照合で要確認 ${r.report.issues} 件。`,
      });
      setFile(null);
      setInputKey((k) => k + 1);
    } catch (e) {
      setResult({ ok: false, text: importErrorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel" aria-labelledby="pay-import">
      <h2 id="pay-import">レポートを取り込む</h2>
      <form className="form" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <fieldset className="pay-providers">
          <legend>決済の種類</legend>
          {PROVIDERS.map((p) => (
            <label key={p} className="pay-provider">
              <input type="radio" name="pay-provider" value={p} checked={provider === p} onChange={() => setProvider(p)} />
              <span><b>{PROVIDER_LABEL[p]}</b><span className="sub">{PAYOUT_PROVIDER_REPORT[p]}</span></span>
            </label>
          ))}
        </fieldset>
        <div className="field">
          {/* M76: the same 「ファイルを選ぶ」 button as the other uploads (the browser's own button is hidden). */}
          <span className="label" id={`${fileId}-l`}>ファイル（CSV / タブ区切り、10MB まで）</span>
          <input key={inputKey} ref={input} id={fileId} className="visually-hidden" type="file" accept=".csv,.txt,.tsv,text/csv,text/plain,text/tab-separated-values"
            aria-labelledby={`${fileId}-l`} tabIndex={-1} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <div className="file-pick">
            <button type="button" className="btn ghost small" disabled={busy} aria-describedby={`${fileId}-l ${fileId}-n`} onClick={() => input.current?.click()}>ファイルを選ぶ</button>
            <span className="sub" id={`${fileId}-n`}>{file ? file.name : "選ばれていません"}</span>
          </div>
          <span className="hint">購入者のメールアドレスや郵便番号などは保存しません。同じファイル・同じ行は 2 回取り込まれません。</span>
        </div>
        <div className="btn-row">
          <button className="btn" disabled={!file || busy}>{busy ? "取り込み中…" : "取り込む"}</button>
        </div>
        <div aria-live="polite">{result ? <p className={result.ok ? "note" : "note warn"} role={result.ok ? undefined : "alert"}>{result.text}</p> : null}</div>
      </form>
    </section>
  );
}

function ReportRow({ r, canEdit, selected, onSelect, onDeleted }: {
  r: PayoutReportSummary; canEdit: boolean; selected: boolean; onSelect: () => void; onDeleted: () => Promise<void>;
}) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [confirming, setConfirming] = useState(false);
  const skipped = skippedText(r.skipped);
  return (
    <tr aria-current={selected ? "true" : undefined}>
      <th scope="row">
        {PROVIDER_LABEL[r.provider]}
        <div className="sub">{fmtDay(r.periodStart)}〜{fmtDay(r.periodEnd)}</div>
      </th>
      <td className="pay-file">
        <span className="mono small">{r.filename}</span>
        <div className="sub">{fmtDate(r.importedAt)}{r.importedByEmail ? `・${r.importedByEmail}` : ""}</div>
        {r.duplicates || skipped ? <div className="sub">{r.duplicates ? `重複 ${r.duplicates} 行を除外` : ""}{r.duplicates && skipped ? "／" : ""}{skipped ? `対象外：${skipped}` : ""}</div> : null}
      </td>
      <td className="num">{r.lines}</td>
      <td className="num">{yenS(r.payout)}</td>
      <td className="num">{yenS(r.fee)}{r.tax ? <div className="sub">ストアの税 {yenS(r.tax)}</div> : null}</td>
      <td>{r.issues ? <span className="st ng">要確認 {r.issues}</span> : <span className="st ok">一致</span>}</td>
      <td>
        <div className="btn-row nowrap">
          <button type="button" className="btn ghost small" aria-pressed={selected} onClick={onSelect}>{selected ? "絞り込み中" : "結果を見る"}</button>
          {canEdit && !r.locked && !confirming ? (
            <button type="button" className="btn danger small" onClick={() => setConfirming(true)} aria-label={`${r.filename} を削除`}>削除</button>
          ) : null}
          {r.locked ? <span className="sub">確定した月で使用中のため削除できません</span> : null}
        </div>
        {confirming ? (
          <div className="btn-row pay-confirm" role="group" aria-label="削除の確認">
            <span className="sub">取り込みを取り消します。手数料は概算に戻ります。</span>
            <button type="button" className="btn danger small" disabled={busy != null}
              onClick={() => void run("del", async () => { await adm("DELETE", `payouts/reports/${r.id}`); setConfirming(false); await onDeleted(); }, "取り込みを削除しました")}>
              削除する
            </button>
            <button type="button" className="btn ghost small" onClick={() => setConfirming(false)}>やめる</button>
          </div>
        ) : null}
        {toast.node}
      </td>
    </tr>
  );
}

function IssueRow({ i, canEdit, onChanged }: { i: PayoutIssue; canEdit: boolean; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [acking, setAcking] = useState(false);
  const [note, setNote] = useState("");
  const noteId = useId();
  const id = i.ref ?? i.sku ?? "—";
  return (
    <tr>
      <td className="pay-what">
        <span className={`st ${i.acknowledged ? "ok" : "ng"}`}>{PAYOUT_ISSUE_LABEL[i.kind]}</span>
        <div className="sub">{PAYOUT_ISSUE_HINT[i.kind]}</div>
      </td>
      <td>
        {PROVIDER_LABEL[i.provider]}
        <div className="mono small">{id}</div>
      </td>
      <td className="num">
        {i.reportCount != null ? `${i.reportCount} 件 × ${yenS(i.reportAmount ?? 0)}` : i.reportAmount != null ? yenS(i.reportAmount) : "—"}
      </td>
      <td>
        {i.orderId ? (
          <a href={`/admin/orders/${i.orderId}`}>{i.orderAmount != null ? yenS(i.orderAmount) : "注文"}・{ORDER_STATE[i.orderState ?? ""] ?? i.orderState}</a>
        ) : i.orderCount != null ? `${i.orderCount} 件` : <span className="sub">なし</span>}
      </td>
      <td>
        {i.acknowledged ? (
          <div className="sub">確認済み（{fmtDate(i.acknowledged.at)}{i.acknowledged.byEmail ? `・${i.acknowledged.byEmail}` : ""}）<br />{i.acknowledged.note}</div>
        ) : (
          <div className="btn-row">
            {FLAG.includes(i.kind) && i.orderId && canEdit ? (
              i.orderNeedsReview ? (
                <a className="btn ghost small" href={`/admin/orders/${i.orderId}`}>注文画面で判断する</a>
              ) : (
                <button type="button" className="btn ghost small" disabled={busy != null}
                  onClick={() => void run("flag", async () => { await adm("POST", `payouts/lines/${i.id}/flag`); await onChanged(); }, "注文を要確認にしました。注文画面で判断してください")}>
                  注文を要確認にする
                </button>
              )
            ) : null}
            {i.kind === "not_in_report" && i.orderId ? (
              <button type="button" className="btn ghost small" disabled={busy != null}
                onClick={() => void run("recheck", async () => { await adm("POST", `orders/${i.orderId}/recheck`); await onChanged(); }, "決済会社への再確認を依頼しました（1 分以内に実行）")}>
                決済会社に再確認
              </button>
            ) : null}
            {canEdit && i.kind !== "not_in_report" && !acking ? (
              <button type="button" className="btn ghost small" onClick={() => setAcking(true)}>確認済みにする</button>
            ) : null}
          </div>
        )}
        {acking ? (
          <form className="pay-ack" onSubmit={(e) => {
            e.preventDefault();
            void run("ack", async () => { await adm("POST", `payouts/lines/${i.id}/ack`, { note }); setAcking(false); setNote(""); await onChanged(); }, "確認済みにしました");
          }}>
            <label htmlFor={noteId} className="sub">確認した内容（5 文字以上）</label>
            <input id={noteId} className="input sm" required minLength={5} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
            <div className="btn-row">
              <button className="btn small" disabled={busy != null || note.trim().length < 5}>保存</button>
              <button type="button" className="btn ghost small" onClick={() => setAcking(false)}>やめる</button>
            </div>
          </form>
        ) : null}
        {toast.node}
      </td>
    </tr>
  );
}
