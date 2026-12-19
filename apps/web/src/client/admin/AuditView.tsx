"use client";
import {
  type AdminAuditPage,
  type AdminAuditRow,
  AUDIT_ACTION_LABEL,
  AUDIT_AREA_LABEL,
  AUDIT_ENTITY_LABEL,
  auditActionLabel,
  describeAuditDetail,
} from "@mimii/domain";
import { useEffect, useMemo, useState } from "react";
import { adm, fmtDate, Help, Loading, PageHead, Status, useAction, useToast } from "./ui";

interface Filters { action: string; actor: string; from: string; to: string; hideViews: boolean }
const EMPTY: Filters = { action: "", actor: "", from: "", to: "", hideViews: true };

const qs = (f: Filters, before?: number) => {
  const p = new URLSearchParams();
  if (f.action) p.set("action", f.action);
  if (f.actor) p.set("actor", f.actor);
  if (f.from) p.set("from", f.from);
  if (f.to) p.set("to", f.to);
  if (f.hideViews) p.set("hideViews", "1");
  if (before) p.set("before", String(before));
  const s = p.toString();
  return s ? `audit?${s}` : "audit";
};

/** Actions grouped by area for the filter (an area as a whole is `area.*`). */
function actionOptions() {
  const byArea = new Map<string, string[]>();
  for (const a of Object.keys(AUDIT_ACTION_LABEL)) {
    const area = a.split(".")[0] ?? "";
    byArea.set(area, [...(byArea.get(area) ?? []), a]);
  }
  return [...byArea.entries()].map(([area, actions]) => ({ area, label: AUDIT_AREA_LABEL[area] ?? area, actions }));
}

/**
 * Append-only audit log (admin only). Denied attempts are listed too. UI review M81–M83: a plain line for the
 * detail, the target's name with a link, Japanese action names, filters and 「閲覧の記録を隠す」.
 */
export function AuditView() {
  const [form, setForm] = useState<Filters>(EMPTY);
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [pages, setPages] = useState<AdminAuditPage[]>([]);
  const [error, setError] = useState<unknown>(null);
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const options = useMemo(actionOptions, []);
  const key = qs(filters);

  // The first page again whenever the filters change; an older answer arriving late is dropped.
  useEffect(() => {
    let live = true;
    setPages([]);
    setError(null);
    adm<AdminAuditPage>("GET", key).then((p) => { if (live) setPages([p]); }, (e: unknown) => { if (live) setError(e); });
    return () => { live = false; };
  }, [key]);

  const items = pages.flatMap((p) => p.items);
  const last = items.at(-1);
  const actors = pages[0]?.actors ?? [];
  const valid = !form.from || !form.to || form.from <= form.to;
  const apply = (f: Filters) => { setForm(f); setFilters(f); };

  return (
    <>
      {toast.node}
      <PageHead title="操作ログ" />
      <Help lead="すべての管理操作と、権限がなく拒否された操作の記録です（変更・削除できません）。">
        <p>「閲覧の記録を隠す」は、画面を開いただけの記録（成功したもの）を隠します。拒否された閲覧は隠しません。</p>
        <p>日付は日本時間です。</p>
      </Help>

      <form className="roy-tools audit-filters" role="search" aria-label="操作ログの絞り込み" onSubmit={(e) => { e.preventDefault(); if (valid) setFilters(form); }}>
        <label className="visually-hidden" htmlFor="audit-action">操作の種類</label>
        <select id="audit-action" className="input sm" value={form.action} onChange={(e) => apply({ ...form, action: e.target.value })}>
          <option value="">すべての操作</option>
          {options.map((g) => (
            <optgroup key={g.area} label={g.label}>
              <option value={`${g.area}.*`}>{g.label}のすべて</option>
              {g.actions.map((a) => <option key={a} value={a}>{AUDIT_ACTION_LABEL[a]}</option>)}
            </optgroup>
          ))}
        </select>
        <label className="visually-hidden" htmlFor="audit-actor">実行した人</label>
        <select id="audit-actor" className="input sm" value={form.actor} onChange={(e) => apply({ ...form, actor: e.target.value })}>
          <option value="">すべての人</option>
          {actors.map((a) => <option key={a.id} value={a.id}>{a.email ?? a.id.slice(0, 8)}</option>)}
        </select>
        <span className="audit-range">
          <label className="visually-hidden" htmlFor="audit-from">開始日</label>
          <input id="audit-from" className="input sm" type="date" value={form.from} onChange={(e) => setForm({ ...form, from: e.target.value })} />
          <span aria-hidden="true">〜</span>
          <label className="visually-hidden" htmlFor="audit-to">終了日</label>
          <input id="audit-to" className="input sm" type="date" value={form.to} aria-invalid={!valid} onChange={(e) => setForm({ ...form, to: e.target.value })} />
          <button type="submit" className="btn small ghost" disabled={!valid}>絞り込む</button>
        </span>
        <label className="toggle">
          <input type="checkbox" checked={form.hideViews} onChange={(e) => apply({ ...form, hideViews: e.target.checked })} /> 閲覧の記録を隠す
        </label>
        {JSON.stringify({ ...form, hideViews: true }) !== JSON.stringify(EMPTY) ? (
          <button type="button" className="btn-text" onClick={() => apply({ ...EMPTY, hideViews: form.hideViews })}>条件を消す</button>
        ) : null}
      </form>

      {error ? <Loading error={error} /> : !pages.length ? <Loading /> : (
        <section className="panel">
          <table className="t audit-table">
            <thead>
              <tr><th scope="col">日時</th><th scope="col">操作</th><th scope="col">結果</th><th scope="col">実行した人</th><th scope="col">対象</th><th scope="col">内容</th></tr>
            </thead>
            <tbody>
              {items.map((a) => <AuditRow key={a.id} a={a} />)}
            </tbody>
          </table>
          {items.length === 0 ? <p className="empty">条件に合う記録はありません。</p> : null}
          {pages.at(-1)?.hasMore && last ? (
            <div className="btn-row">
              <button type="button" className="btn ghost small" disabled={busy != null}
                onClick={() => void run("more", async () => {
                  const p = await adm<AdminAuditPage>("GET", qs(filters, last.id));
                  setPages((ps) => [...ps, p]);
                })}>
                {busy ? "読み込み中…" : "さらに読み込む"}
              </button>
            </div>
          ) : null}
        </section>
      )}
    </>
  );
}

function AuditRow({ a }: { a: AdminAuditRow }) {
  const text = describeAuditDetail(a.action, a.outcome, a.detail);
  const raw = a.detail && typeof a.detail === "object" && Object.keys(a.detail).length ? JSON.stringify(a.detail, null, 1) : null;
  const e = a.entity;
  return (
    <tr>
      <td className="sub nowrap">{fmtDate(a.createdAt)}</td>
      <td>{auditActionLabel(a.action)}</td>
      <td><Status s={a.outcome === "ok" ? "ok" : "ng"} label={a.outcome === "ok" ? "成功" : a.outcome === "denied" ? "拒否" : "エラー"} /></td>
      <td className="sub">{a.actorEmail ?? a.actor?.slice(0, 8) ?? "—"}</td>
      <td>
        {e ? (
          <>
            <span className="sub">{AUDIT_ENTITY_LABEL[e.kind]}</span>
            <div>{e.href ? <a href={e.href}>{e.name || "（名前なし）"}</a> : e.name || "（名前なし）"}</div>
          </>
        ) : a.entityId ? <span className="mono sub" title={a.entityId}>{a.entityId.length > 12 ? `${a.entityId.slice(0, 8)}…` : a.entityId}</span> : "—"}
      </td>
      <td className="audit-detail">
        {text || (raw ? null : "")}
        {raw ? (
          <details>
            <summary>元のデータ</summary>
            <pre className="mono">{raw}</pre>
          </details>
        ) : null}
      </td>
    </tr>
  );
}
