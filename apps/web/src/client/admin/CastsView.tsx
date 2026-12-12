"use client";
import type { AdminCast, AdminCastDetail } from "@mimii/domain";
import { useEffect, useState } from "react";
import { ImageField } from "./ImageField";
import { adm, fmtDate, fmtDur, hasRole, Loading, PageHead, Status, useAction, useAdmin, useMe, useToast } from "./ui";

export function CastsView() {
  const { data, error } = useAdmin<{ items: AdminCast[] }>("casts");
  const [creating, setCreating] = useState(false);
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [f, setF] = useState({ slug: "", name: "" });
  return (
    <>
      <PageHead title="キャスト">
        <button type="button" className="btn" onClick={() => setCreating(true)}>キャストを追加</button>
      </PageHead>
      {creating ? (
        <section className="panel">
          <div className="panel-head"><h2>キャストを追加</h2><button type="button" className="btn ghost small" onClick={() => setCreating(false)}>閉じる</button></div>
          <form className="form" onSubmit={(e) => { e.preventDefault(); void run("c", async () => { const r = await adm<{ id: string }>("POST", "casts", f); location.href = `/admin/casts/${r.id}`; }); }}>
            <div className="two">
              <div className="field"><label htmlFor="nc-name">芸名</label><input id="nc-name" className="input" required maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
              <div className="field"><label htmlFor="nc-slug">URL 用 ID</label><input id="nc-slug" className="input" required pattern="[a-z0-9][a-z0-9\-]{1,62}" value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value.toLowerCase() })} /></div>
            </div>
            <p className="hint">作成直後は非公開です。契約（成人確認を含む）の登録は管理者が行います。</p>
            <button className="btn" disabled={busy != null}>作成</button>
          </form>
        </section>
      ) : null}
      {!data ? <Loading error={error} /> : (
        <section className="panel">
          <table className="t">
            <thead><tr><th /><th>キャスト</th><th>契約</th><th>成人確認</th><th>画像</th><th>作品</th><th>状態</th></tr></thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id}>
                  <td style={{ width: 56 }}>{c.imageUrl ? <img src={c.imageUrl} alt="" className="thumb round-art" style={{ width: 40, height: 40 }} /> : <div className="thumb round-art" style={{ width: 40, height: 40 }} />}</td>
                  <td><a className="title" href={`/admin/casts/${c.id}`}>{c.name}</a><div className="sub">/{c.slug}</div></td>
                  <td><Status s={c.contractActive ? "ok" : "ng"} label={c.contractActive ? "有効" : "なし／期間外"} /></td>
                  <td><Status s={c.adultVerified ? "ok" : "ng"} label={c.adultVerified ? "済" : "未"} /></td>
                  <td><Status s={c.imageApproved ? "ok" : c.imageUrl ? "review" : "draft"} label={c.imageApproved ? "審査済み" : c.imageUrl ? "未審査" : "未設定"} /></td>
                  <td className="num">{c.productCount}</td>
                  <td><Status s={c.published ? "published" : "draft"} label={c.published ? "公開中" : "非公開"} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {toast.node}
    </>
  );
}

export function CastView({ id }: { id: string }) {
  const me = useMe();
  const { data: c, error, reload } = useAdmin<AdminCastDetail>(`casts/${id}`);
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [f, setF] = useState({ name: "", bio: "" });
  const [t, setT] = useState({ title: "", tags: "" });
  useEffect(() => { if (c) setF({ name: c.name, bio: c.bio ?? "" }); }, [c?.name, c?.bio]);
  if (!c) return <Loading error={error} />;
  return (
    <>
      <PageHead title={c.name} crumbs={[{ href: "/admin/casts", label: "キャスト" }]}>
        <Status s={c.published ? "published" : "draft"} label={c.published ? "公開中" : "非公開"} />
        <button type="button" className={`btn small${c.published ? " ghost" : ""}`} disabled={busy != null} onClick={() => run("pub", async () => { await adm("PATCH", `casts/${id}`, { published: !c.published }); await reload(); }, c.published ? "非公開にしました" : "公開しました")}>
          {c.published ? "非公開にする" : "公開する"}
        </button>
      </PageHead>
      {!c.published && !c.imageApproved ? <p className="note">画像の審査が済むまで、このキャストの作品は公開できません。</p> : null}
      <div className="cols">
        <div className="stack">
          <section className="panel">
            <h2>プロフィール</h2>
            <ImageField target="cast" id={id} url={c.imageUrl} approved={c.imageApproved} round onChanged={reload} />
            <form className="form" onSubmit={(e) => { e.preventDefault(); void run("save", async () => { await adm("PATCH", `casts/${id}`, { name: f.name, bio: f.bio || null }); await reload(); }, "保存しました"); }}>
              <div className="field"><label htmlFor="cv-name">芸名</label><input id="cv-name" className="input" required maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
              <div className="field"><label htmlFor="cv-bio">紹介文</label><textarea id="cv-bio" className="input" maxLength={2000} value={f.bio} onChange={(e) => setF({ ...f, bio: e.target.value })} /></div>
              <div className="btn-row"><button className="btn" disabled={busy != null}>保存</button></div>
            </form>
          </section>

          <section className="panel" id="tracks">
            <h2>トラック</h2>
            {c.tracks.length ? (
              <table className="t">
                <thead><tr><th>タイトル</th><th>長さ</th><th>配信用</th><th>試聴</th><th>状態</th></tr></thead>
                <tbody>
                  {c.tracks.map((x) => (
                    <tr key={x.id}>
                      <td><a className="title" href={`/admin/tracks/${x.id}`}>{x.title}</a></td>
                      <td className="num">{fmtDur(x.durationMs)}</td>
                      <td><Status s={x.deliveryReady ? "ok" : "ng"} label={x.deliveryReady ? "QC済" : "未"} /></td>
                      <td><Status s={x.previewReady ? "ok" : "ng"} label={x.previewReady ? "QC済" : "未"} /></td>
                      <td><Status s={x.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p className="empty">まだトラックがありません。</p>}
            <form className="form" onSubmit={(e) => {
              e.preventDefault();
              void run("track", async () => {
                const r = await adm<{ id: string }>("POST", "tracks", { castId: id, title: t.title, tags: t.tags.split(/[,、\s]+/).map((s) => s.trim()).filter(Boolean) });
                location.href = `/admin/tracks/${r.id}`;
              });
            }}>
              <div className="two">
                <div className="field"><label htmlFor="nt-title">新しいトラックのタイトル</label><input id="nt-title" className="input sm" required maxLength={120} value={t.title} onChange={(e) => setT({ ...t, title: e.target.value })} /></div>
                <div className="field"><label htmlFor="nt-tags">タグ（読点・カンマ区切り）</label><input id="nt-tags" className="input sm" value={t.tags} onChange={(e) => setT({ ...t, tags: e.target.value })} /></div>
              </div>
              <div className="btn-row"><button className="btn ghost" disabled={busy != null}>トラックを作成して音源を登録</button></div>
            </form>
          </section>
        </div>

        <div className="stack">
          <Contracts castId={id} contracts={c.contracts} canEdit={hasRole(me, "admin")} onSaved={reload} />
        </div>
      </div>
      {toast.node}
    </>
  );
}

function Contracts({ castId, contracts, canEdit, onSaved }: { castId: string; contracts: AdminCastDetail["contracts"]; canEdit: boolean; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [f, setF] = useState({ adultVerified: false, startsAt: "", endsAt: "", continuingAccess: true, termsRef: "" });
  return (
    <section className="panel" aria-labelledby="contracts">
      <h2 id="contracts">契約</h2>
      {contracts == null ? (
        <p className="sub">契約内容は管理者・経理のみ閲覧できます。公開条件（契約有効・成人確認）は作品の公開条件で確認できます。</p>
      ) : contracts.length === 0 ? (
        <p className="empty">契約が登録されていません。</p>
      ) : (
        <table className="t">
          <thead><tr><th>期間</th><th>成人確認</th><th>契約終了後</th><th>参照</th></tr></thead>
          <tbody>
            {contracts.map((k) => (
              <tr key={k.id}>
                <td>{fmtDate(k.startsAt).slice(0, 10)}〜{k.endsAt ? fmtDate(k.endsAt).slice(0, 10) : ""} {k.active ? <Status s="ok" label="有効" /> : null}</td>
                <td><Status s={k.adultVerified ? "ok" : "ng"} label={k.adultVerified ? "済" : "未"} /></td>
                <td className="sub">{k.continuingAccess ? "購入者は再生可" : "再生停止あり"}</td>
                <td className="mono">{k.termsRef}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canEdit ? (
        <form className="form" onSubmit={(e) => {
          e.preventDefault();
          void run("contract", async () => {
            await adm("POST", "contracts", {
              castId, agencyId: null, adultVerified: f.adultVerified, startsAt: new Date(f.startsAt).toISOString(),
              endsAt: f.endsAt ? new Date(f.endsAt).toISOString() : null, continuingAccess: f.continuingAccess, termsRef: f.termsRef, royaltyBps: null,
            });
            setF({ adultVerified: false, startsAt: "", endsAt: "", continuingAccess: true, termsRef: "" });
            await onSaved();
          }, "契約を登録しました");
        }}>
          <div className="two">
            <div className="field"><label htmlFor="k-start">開始日</label><input id="k-start" className="input sm" type="date" required value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></div>
            <div className="field"><label htmlFor="k-end">終了日（空欄＝定めなし）</label><input id="k-end" className="input sm" type="date" value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} /></div>
          </div>
          <div className="field"><label htmlFor="k-ref">契約書の参照番号</label><input id="k-ref" className="input sm" required maxLength={100} value={f.termsRef} onChange={(e) => setF({ ...f, termsRef: e.target.value })} /><span className="hint">契約書そのものは保存しません。社内の管理番号を入力します。</span></div>
          <label className="toggle"><input type="checkbox" checked={f.adultVerified} onChange={(e) => setF({ ...f, adultVerified: e.target.checked })} />本人確認書類で成人であることを確認した</label>
          <label className="toggle"><input type="checkbox" checked={f.continuingAccess} onChange={(e) => setF({ ...f, continuingAccess: e.target.checked })} />契約終了後も購入者の再生を認める</label>
          <p className="hint">音声の AI 学習・複製への利用は全契約で禁止です（変更不可）。</p>
          <button className="btn ghost" disabled={busy != null}>契約を登録</button>
        </form>
      ) : null}
      {toast.node}
    </section>
  );
}
