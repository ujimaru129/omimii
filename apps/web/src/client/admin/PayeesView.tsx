"use client";
import { type AdminPayee, normalizeSearch, pct } from "@mimii/domain";
import { type ReactNode, useMemo, useState } from "react";
import { adm, Help, hasRole, Loading, PageHead, Status, useAction, useAdmin, useMe, useToast } from "./ui";

type SortKey = "name" | "kind" | "agency" | "rate" | "contact";
const val = (p: AdminPayee, k: SortKey): string | number => {
  switch (k) {
    case "name": return p.name;
    case "kind": return p.kind;
    case "agency": return p.kind === "agency" ? p.name : p.agencyName ?? "￿";
    case "rate": return p.contract?.rateBps ?? -1;
    case "contact": return p.contactName ?? "￿";
  }
};

/** Who gets paid and whom to contact: agencies, and talents paid directly (finance / admin). */
export function PayeesView() {
  const { data, error, reload } = useAdmin<{ items: AdminPayee[] }>("payees");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "agency", dir: 1 });
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const items = useMemo(() => {
    if (!data) return [];
    const words = normalizeSearch(q).split(/\s+/).filter(Boolean);
    const hit = (p: AdminPayee) => {
      const hay = normalizeSearch([p.name, p.slug ?? "", p.agencyName ?? "", p.contactName ?? "", p.contactEmail ?? "", ...p.casts.map((c) => c.name)].join(" "));
      return words.every((w) => hay.includes(w));
    };
    const c = (a: string | number, b: string | number) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "ja"));
    return data.items.filter(hit).sort((a, b) => sort.dir * c(val(a, sort.key), val(b, sort.key)) || c(a.name, b.name));
  }, [data, q, sort]);

  const th = (k: SortKey, label: ReactNode) => {
    const active = sort.key === k;
    return (
      <th scope="col" aria-sort={active ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
        <button type="button" className="sort" onClick={() => setSort({ key: k, dir: active ? (sort.dir === 1 ? -1 : 1) : 1 })}>
          {label}<span aria-hidden="true">{active ? (sort.dir === 1 ? " ▲" : " ▼") : " ↕"}</span>
        </button>
      </th>
    );
  };

  return (
    <>
      <PageHead title="支払先・担当者" crumbs={[{ href: "/admin/royalties", label: "ロイヤリティ精算" }]}>
        <button type="button" className="btn" onClick={() => setAdding(true)}>事務所を追加</button>
      </PageHead>
      <Help lead="事務所に所属するタレントは事務所へ、所属のないタレントは本人へ支払います。">
        キャストの契約で事務所を選びます。担当者の連絡先は経理・管理者だけが見られます。
      </Help>
      {adding ? <AgencyForm onDone={async () => { setAdding(false); await reload(); }} onCancel={() => setAdding(false)} /> : null}
      <div className="roy-tools">
        <label className="visually-hidden" htmlFor="payee-q">検索</label>
        <input id="payee-q" className="input sm" type="search" placeholder="事務所・タレント・担当者・メールで検索" value={q} onChange={(e) => setQ(e.target.value)} />
        {data ? <span className="sub">{items.length} / {data.items.length} 件</span> : null}
      </div>
      {!data ? <Loading error={error} /> : (
        <section className="panel">
          <table className="t payee-table">
            <thead>
              <tr>
                {th("name", "支払先")}{th("kind", "区分")}{th("agency", "事務所")}{th("rate", "料率・期間")}{th("contact", "担当者")}
                <th scope="col"><span className="visually-hidden">操作</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <PayeeRow key={`${p.kind}:${p.id}`} p={p} editing={editing === `${p.kind}:${p.id}`}
                  onEdit={() => setEditing(`${p.kind}:${p.id}`)} onDone={async () => { setEditing(null); await reload(); }} onCancel={() => setEditing(null)} />
              ))}
            </tbody>
          </table>
          {items.length === 0 ? <p className="empty">該当する支払先はありません。</p> : null}
        </section>
      )}
    </>
  );
}

function PayeeRow({ p, editing, onEdit, onDone, onCancel }: { p: AdminPayee; editing: boolean; onEdit: () => void; onDone: () => Promise<void>; onCancel: () => void }) {
  const direct = p.kind === "cast" && !p.agencyName;
  const canOpenCast = hasRole(useMe(), "editor");
  return (
    <>
      <tr>
        <th scope="row">
          {p.kind === "cast" && canOpenCast ? <a className="title" href={`/admin/casts/${p.id}`}>{p.name}</a> : <span className="title">{p.name}</span>}
          {p.kind === "agency" ? <div className="sub">{p.casts.length ? p.casts.map((c) => c.name).join("・") : "所属タレントなし"}</div> : null}
        </th>
        <td className="col-kind"><Status s="draft" label={p.kind === "agency" ? "事務所" : direct ? "個人（直接支払）" : "事務所経由"} /></td>
        <td className="col-agency">{p.kind === "agency" ? "—" : p.agencyName ?? <span className="sub">所属なし</span>}</td>
        <td>
          {p.kind === "agency" ? <span className="sub">タレントごとの契約による</span> : p.contract ? (
            <>
              {p.contract.rateBps == null ? <Status s="ng" label="料率未設定" /> : pct(p.contract.rateBps)}
              <div className="sub">{p.contract.royaltyMonths ? `公開から${p.contract.royaltyMonths}ヶ月` : "期間の定めなし"}{p.contract.withholding ? "・源泉あり" : ""}{p.contract.active ? "" : "・契約期間外"}</div>
            </>
          ) : <Status s="ng" label="契約なし" />}
        </td>
        <td>
          {p.kind === "cast" && !direct ? <span className="sub col-contact-note">事務所の担当者へ</span> : p.contactName || p.contactEmail ? (
            <>{p.contactName ?? "—"}{p.contactEmail ? <div><a className="sub" href={`mailto:${p.contactEmail}`}>{p.contactEmail}</a></div> : null}</>
          ) : <Status s="review" label="未登録" />}
        </td>
        <td className="num"><button type="button" className="btn ghost small" onClick={onEdit} aria-label={`${p.name} の担当者を編集`}>編集</button></td>
      </tr>
      {editing ? (
        <tr className="roy-detail"><td colSpan={6}><ContactForm p={p} onDone={onDone} onCancel={onCancel} /></td></tr>
      ) : null}
    </>
  );
}

function ContactForm({ p, onDone, onCancel }: { p: AdminPayee; onDone: () => Promise<void>; onCancel: () => void }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [f, setF] = useState({ name: p.name, contactName: p.contactName ?? "", contactEmail: p.contactEmail ?? "" });
  const id = `${p.kind}-${p.id}`;
  return (
    <form className="form" onSubmit={(e) => {
      e.preventDefault();
      const contact = { contactName: f.contactName.trim() || null, contactEmail: f.contactEmail.trim() || null };
      void run("save", async () => {
        if (p.kind === "agency") await adm("PATCH", `agencies/${p.id}`, { name: f.name.trim(), ...contact });
        else await adm("PUT", `casts/${p.id}/payment-contact`, contact);
        await onDone();
      }, "保存しました");
    }}>
      {p.kind === "agency" ? (
        <div className="field"><label htmlFor={`${id}-name`}>事務所名</label><input id={`${id}-name`} className="input sm" required maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
      ) : p.agencyName ? <p className="hint">このタレントは「{p.agencyName}」経由で支払います。ここで登録する連絡先は、事務所を通さず支払う場合に使います。</p> : null}
      <div className="two">
        <div className="field"><label htmlFor={`${id}-cn`}>担当者名</label><input id={`${id}-cn`} className="input sm" maxLength={100} autoComplete="off" value={f.contactName} onChange={(e) => setF({ ...f, contactName: e.target.value })} /></div>
        <div className="field"><label htmlFor={`${id}-ce`}>メールアドレス</label><input id={`${id}-ce`} className="input sm" type="email" maxLength={254} autoComplete="off" value={f.contactEmail} onChange={(e) => setF({ ...f, contactEmail: e.target.value })} /></div>
      </div>
      <div className="btn-row">
        <button className="btn" disabled={busy != null}>保存</button>
        <button type="button" className="btn ghost" onClick={onCancel}>やめる</button>
      </div>
      {toast.node}
    </form>
  );
}

function AgencyForm({ onDone, onCancel }: { onDone: () => Promise<void>; onCancel: () => void }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [f, setF] = useState({ name: "", contactName: "", contactEmail: "" });
  return (
    <section className="panel" aria-labelledby="new-agency">
      <h2 id="new-agency">事務所を追加</h2>
      <form className="form" onSubmit={(e) => {
        e.preventDefault();
        void run("create", async () => {
          await adm("POST", "agencies", { name: f.name.trim(), contactName: f.contactName.trim() || null, contactEmail: f.contactEmail.trim() || null });
          await onDone();
        }, "事務所を追加しました");
      }}>
        <div className="field"><label htmlFor="ag-name">事務所名（会社名）</label><input id="ag-name" className="input sm" required maxLength={120} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="two">
          <div className="field"><label htmlFor="ag-cn">担当者名</label><input id="ag-cn" className="input sm" maxLength={100} autoComplete="off" value={f.contactName} onChange={(e) => setF({ ...f, contactName: e.target.value })} /></div>
          <div className="field"><label htmlFor="ag-ce">メールアドレス</label><input id="ag-ce" className="input sm" type="email" maxLength={254} autoComplete="off" value={f.contactEmail} onChange={(e) => setF({ ...f, contactEmail: e.target.value })} /></div>
        </div>
        <div className="btn-row">
          <button className="btn" disabled={busy != null}>事務所を追加</button>
          <button type="button" className="btn ghost" onClick={onCancel}>やめる</button>
        </div>
      </form>
      {toast.node}
    </section>
  );
}
