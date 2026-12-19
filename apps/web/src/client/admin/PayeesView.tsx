"use client";
import { type AdminPayee, normalizeSearch, pct } from "@mimii/domain";
import { useMemo, useState } from "react";
import { adm, Help, hasRole, Loading, PageHead, Status, useAction, useAdmin, useMe, useToast } from "./ui";

/** One agency (or the directly paid talents) with its talents under it (M77). */
interface PayeeGroup { key: string; head: AdminPayee | null; casts: AdminPayee[] }

/** Who gets paid and whom to contact: agencies, and talents paid directly (finance / admin). */
export function PayeesView() {
  const { data, error, reload } = useAdmin<{ items: AdminPayee[] }>("payees");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const groups = useMemo(() => {
    if (!data) return [];
    const words = normalizeSearch(q).split(/\s+/).filter(Boolean);
    const hit = (...parts: (string | null)[]) => {
      const hay = normalizeSearch(parts.filter(Boolean).join(" "));
      return words.every((w) => hay.includes(w));
    };
    const byName = (a: AdminPayee, b: AdminPayee) => a.name.localeCompare(b.name, "ja");
    const casts = data.items.filter((p) => p.kind === "cast").sort(byName);
    const out: PayeeGroup[] = [];
    for (const a of data.items.filter((p) => p.kind === "agency").sort(byName)) {
      const own = casts.filter((c) => c.agencyId === a.id);
      // The agency matches: all its talents. Otherwise only the talents that match.
      const agencyHit = hit(a.name, a.contactName, a.contactEmail);
      const shown = agencyHit ? own : own.filter((c) => hit(c.name, c.slug));
      if (agencyHit || shown.length) out.push({ key: `agency:${a.id}`, head: a, casts: shown });
    }
    const direct = casts.filter((c) => !c.agencyId && hit(c.name, c.slug, c.contactName, c.contactEmail, "個人 直接"));
    if (direct.length) out.push({ key: "direct", head: null, casts: direct });
    return out;
  }, [data, q]);
  const shownCount = groups.reduce((n, g) => n + (g.head ? 1 : 0) + g.casts.length, 0);

  const edit = (key: string) => ({ editing: editing === key, onEdit: () => setEditing(key), onDone: async () => { setEditing(null); await reload(); }, onCancel: () => setEditing(null) });

  return (
    <>
      <PageHead title="支払先・担当者" crumbs={[{ href: "/admin/royalties", label: "ロイヤリティ精算" }]}>
        <button type="button" className="btn" onClick={() => setAdding(true)}>事務所を追加</button>
      </PageHead>
      <Help lead="事務所に所属するタレントは事務所へ、所属のないタレントは本人へ支払います。">
        キャストの契約で事務所を選びます。事務所に所属するタレントへの連絡と支払いは、事務所の担当者を通します。担当者の連絡先は経理・管理者だけが見られます。
      </Help>
      {adding ? <AgencyForm onDone={async () => { setAdding(false); await reload(); }} onCancel={() => setAdding(false)} /> : null}
      <div className="roy-tools">
        <label className="visually-hidden" htmlFor="payee-q">検索</label>
        <input id="payee-q" className="input sm" type="search" placeholder="事務所・タレント・担当者・メールで検索" value={q} onChange={(e) => setQ(e.target.value)} />
        {data && q.trim() ? <span className="sub">{shownCount} / {data.items.length} 件</span> : null}
      </div>
      {!data ? <Loading error={error} /> : (
        <section className="panel">
          <table className="t payee-table">
            <thead>
              <tr>
                <th scope="col">支払先 ／ タレント</th><th scope="col">料率・期間</th><th scope="col">担当者</th>
                <th scope="col"><span className="visually-hidden">操作</span></th>
              </tr>
            </thead>
            {groups.map((g) => (
              <tbody key={g.key} className="roy-group">
                {g.head ? <AgencyRow p={g.head} {...edit(g.key)} /> : (
                  <tr className="roy-payee">
                    <th scope="rowgroup" colSpan={4}><span className="title">個人（直接支払）</span><span className="sub"> 事務所に所属しないタレント・{g.casts.length}名</span></th>
                  </tr>
                )}
                {g.casts.map((c) => <CastRow key={c.id} p={c} {...edit(`cast:${c.id}`)} />)}
                {g.head && g.casts.length === 0 && !q.trim() ? (
                  <tr className="roy-cast indent"><th scope="row" colSpan={4}><span className="sub">所属タレントなし</span></th></tr>
                ) : null}
              </tbody>
            ))}
          </table>
          {groups.length === 0 ? <p className="empty">該当する支払先はありません。</p> : null}
        </section>
      )}
    </>
  );
}

type RowProps = { p: AdminPayee; editing: boolean; onEdit: () => void; onDone: () => Promise<void>; onCancel: () => void };

function ContactCell({ p }: { p: AdminPayee }) {
  return p.contactName || p.contactEmail ? (
    <>{p.contactName ?? "—"}{p.contactEmail ? <div><a className="sub" href={`mailto:${p.contactEmail}`}>{p.contactEmail}</a></div> : null}</>
  ) : <Status s="review" label="未登録" />;
}

function AgencyRow({ p, editing, onEdit, onDone, onCancel }: RowProps) {
  return (
    <>
      <tr className="roy-payee">
        <th scope="rowgroup">
          <span className="title">{p.name}</span>
          <span className="sub"> 事務所・{p.casts.length}名</span>
        </th>
        <td><span className="sub">タレントごとの契約による</span></td>
        <td><ContactCell p={p} /></td>
        <td className="num"><button type="button" className="btn ghost small" onClick={onEdit} aria-label={`${p.name} の担当者を編集`}>編集</button></td>
      </tr>
      {editing ? <tr className="roy-detail"><td colSpan={4}><ContactForm p={p} onDone={onDone} onCancel={onCancel} /></td></tr> : null}
    </>
  );
}

/**
 * A talent under its agency, or under 「個人（直接支払）」. A talent paid through an agency has no contact of its own
 * here (M79): payment and contact go through the agency's person (the agency row above). A personal contact is
 * only used for a talent paid directly (the royalty statement's payee), so only those rows can edit one.
 */
function CastRow({ p, editing, onEdit, onDone, onCancel }: RowProps) {
  const canOpenCast = hasRole(useMe(), "editor");
  const direct = !p.agencyId;
  return (
    <>
      <tr className="roy-cast indent">
        <th scope="row">{canOpenCast ? <a className="title" href={`/admin/casts/${p.id}`}>{p.name}</a> : <span className="title">{p.name}</span>}</th>
        <td>
          {p.contract ? (
            <>
              {p.contract.rateBps == null ? <Status s="ng" label="料率未設定" /> : pct(p.contract.rateBps)}
              <div className="sub">{p.contract.royaltyMonths ? `公開から${p.contract.royaltyMonths}ヶ月` : "期間の定めなし"}{p.contract.withholding ? "・源泉徴収あり" : ""}{p.contract.active ? "" : "・契約期間外"}</div>
            </>
          ) : <Status s="ng" label="契約なし" />}
        </td>
        <td>{direct ? <ContactCell p={p} /> : <span className="sub">{p.agencyName}の担当者へ</span>}</td>
        <td className="num">
          {direct ? <button type="button" className="btn ghost small" onClick={onEdit} aria-label={`${p.name} の担当者を編集`}>編集</button> : null}
        </td>
      </tr>
      {editing && direct ? <tr className="roy-detail"><td colSpan={4}><ContactForm p={p} onDone={onDone} onCancel={onCancel} /></td></tr> : null}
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
      ) : <p className="hint">事務所に所属しないタレントの連絡先です（ロイヤリティの明細の宛先になります）。</p>}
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
