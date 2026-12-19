"use client";
import { type AdminAgency, type AdminCast, type AdminCastDetail, pct, type RoyaltyBase } from "@mimii/domain";
import { useEffect, useState } from "react";
import { ImageField } from "./ImageField";
import { adm, fmtDay, fmtDur, Help, hasRole, Loading, PageHead, Status, useAction, useAdmin, useMe, useToast } from "./ui";

export function CastsView() {
  const { data, error } = useAdmin<{ items: AdminCast[] }>("casts");
  const [creating, setCreating] = useState(false);
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [f, setF] = useState({ slug: "", name: "" });
  return (
    <>
      {/* M19: the button hides while the form it opens is on the screen. */}
      <PageHead title="キャスト">
        {creating ? null : <button type="button" className="btn" onClick={() => setCreating(true)}>キャストを追加</button>}
      </PageHead>
      {creating ? (
        <section className="panel">
          <div className="panel-head"><h2>キャストを追加</h2><button type="button" className="btn ghost small" onClick={() => setCreating(false)}>やめる</button></div>
          <form className="form" onSubmit={(e) => { e.preventDefault(); void run("c", async () => { const r = await adm<{ id: string }>("POST", "casts", f); location.href = `/admin/casts/${r.id}`; }); }}>
            <div className="two">
              <div className="field"><label htmlFor="nc-name">芸名</label><input id="nc-name" className="input" required maxLength={60} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
              <div className="field"><label htmlFor="nc-slug">URL 用 ID（半角英数とハイフン）</label><input id="nc-slug" className="input" required pattern="[a-z0-9][a-z0-9\-]{1,62}" value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value.toLowerCase() })} /><span className="hint">Web の URL になります。</span></div>
            </div>
            <p className="hint">作成直後は非公開です。契約（成人確認を含む）の登録は管理者が行います。</p>
            <div className="btn-row"><button className="btn" disabled={busy != null}>キャストを追加</button></div>
          </form>
        </section>
      ) : null}
      {!data ? <Loading error={error} /> : (
        <section className="panel">
          <table className="t">
            <thead><tr><th>キャスト</th><th>契約</th><th className="ph-hide">成人確認</th><th className="ph-hide">画像</th><th className="num ph-hide">作品</th><th>状態</th></tr></thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id}>
                  {/* M37: the picture and the name side by side in one cell (on phones, one short row per cast). */}
                  <td>
                    <div className="cast-cell">
                      {c.imageUrl ? <img src={c.imageUrl} alt="" className="thumb round-art" /> : <div className="thumb round-art" aria-hidden="true" />}
                      <div><a className="title" href={`/admin/casts/${c.id}`}>{c.name}</a><div className="sub ph-hide">/{c.slug}</div></div>
                    </div>
                  </td>
                  <td><Status s={c.contractActive ? "ok" : "ng"} label={c.contractActive ? "有効" : "なし／期間外"} /></td>
                  <td className="ph-hide"><Status s={c.adultVerified ? "ok" : "ng"} label={c.adultVerified ? "済" : "未"} /></td>
                  <td className="ph-hide">{c.imageUrl ? <Status s={c.imageApproved ? "ok" : "review"} label={c.imageApproved ? "審査済み" : "未審査"} /> : <Status s="draft" label="未設定" />}</td>
                  <td className="num ph-hide">{c.productCount}</td>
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
        <button type="button" className={`btn small${c.published ? " danger" : ""}`} disabled={busy != null} onClick={() => run("pub", async () => { await adm("PATCH", `casts/${id}`, { published: !c.published }); await reload(); }, c.published ? "非公開にしました" : "公開しました")}>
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
                <thead><tr><th>タイトル</th><th>長さ</th><th title="聴いて確認（QC）したか">配信用</th><th title="聴いて確認（QC）したか">試聴</th><th>状態</th></tr></thead>
                <tbody>
                  {c.tracks.map((x) => (
                    <tr key={x.id}>
                      <td className="col-title"><a className="title" href={`/admin/tracks/${x.id}`}>{x.title}</a></td>
                      <td className="num">{fmtDur(x.durationMs)}</td>
                      <td><Status s={x.deliveryReady ? "ok" : "ng"} label={x.deliveryReady ? "確認済み" : "未確認"} /></td>
                      <td><Status s={x.previewReady ? "ok" : "ng"} label={x.previewReady ? "確認済み" : "未確認"} /></td>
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
              <div className="btn-row"><button className="btn ghost" disabled={busy != null}>トラックを追加して音源を登録</button></div>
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
  const agencies = useAdmin<{ items: AdminAgency[] }>(canEdit ? "agencies" : null);
  const blank = { adultVerified: false, startsAt: "", endsAt: "", continuingAccess: true, termsRef: "", agencyId: "", royaltyPct: "", royaltyMonths: "", royaltyBase: "net" as RoyaltyBase, withholding: false, cardPct: "" };
  const [f, setF] = useState(blank);
  // M39: the new-contract form opens only on request, so it is clear that it adds one (nothing is overwritten).
  const [adding, setAdding] = useState(false);
  return (
    <section className="panel" aria-labelledby="contracts">
      <h2 id="contracts">契約</h2>
      {contracts == null ? (
        <p className="sub">契約内容は管理者・経理のみ閲覧できます。公開条件（契約有効・成人確認）は作品の公開条件で確認できます。</p>
      ) : contracts.length === 0 ? (
        <p className="empty">契約が登録されていません。</p>
      ) : (
        <ul className="contracts">
          {contracts.map((k) => (
            <li key={k.id}>
              <div className="contract-head">
                <b>{fmtDay(k.startsAt)}〜{k.endsAt ? fmtDay(k.endsAt) : ""}</b>
                {k.active ? <Status s="ok" label="有効" /> : <Status s="draft" label="期間外" />}
                <Status s={k.adultVerified ? "ok" : "ng"} label={k.adultVerified ? "成人確認済" : "成人確認未"} />
              </div>
              <dl>
                <dt>支払先</dt><dd>{k.agencyName ?? "本人（所属なし）"}</dd>
                <dt>ロイヤリティ</dt>
                <dd>
                  {k.royaltyBps == null ? <Status s="ng" label="料率未設定" /> : pct(k.royaltyBps)}
                  {"・"}{k.royaltyMonths ? `各作品の公開から${k.royaltyMonths}ヶ月` : "期間の定めなし"}・{k.royaltyBase === "gross" ? "税抜売上" : "純売上（税・手数料を引いた額）"}に対して{k.withholding ? "・源泉徴収あり" : ""}
                </dd>
                <dt>ダウンロードカード</dt>
                <dd>定価（税抜）の {k.cardRoyaltyBps == null ? `${k.royaltyBps == null ? "—" : pct(k.royaltyBps)}（契約の料率と同じ）` : pct(k.cardRoyaltyBps)}</dd>
                <dt>契約終了後</dt><dd>{k.continuingAccess ? "購入者は再生可" : "再生停止あり"}</dd>
                <dt>参照</dt><dd className="mono">{k.termsRef}</dd>
              </dl>
            </li>
          ))}
        </ul>
      )}
      {canEdit && !adding ? (
        <div className="btn-row"><button type="button" className="btn ghost" onClick={() => setAdding(true)}>新しい契約を追加</button></div>
      ) : null}
      {canEdit && adding ? (
        <form className="form contract-new" aria-labelledby="contract-new" onSubmit={(e) => {
          e.preventDefault();
          void run("contract", async () => {
            await adm("POST", "contracts", {
              castId, agencyId: f.agencyId || null, adultVerified: f.adultVerified, startsAt: new Date(f.startsAt).toISOString(),
              endsAt: f.endsAt ? new Date(f.endsAt).toISOString() : null, continuingAccess: f.continuingAccess, termsRef: f.termsRef,
              royaltyBps: f.royaltyPct === "" ? null : Math.round(Number(f.royaltyPct) * 100),
              royaltyMonths: f.royaltyMonths === "" ? null : Number(f.royaltyMonths), royaltyBase: f.royaltyBase, withholding: f.withholding,
              cardRoyaltyBps: f.cardPct === "" ? null : Math.round(Number(f.cardPct) * 100),
            });
            setF(blank);
            setAdding(false);
            await onSaved();
          }, "契約を追加しました");
        }}>
          <h3 id="contract-new">新しい契約</h3>
          <p className="hint">登録済みの契約は書き換わらず、新しい契約として追加されます。</p>
          <div className="two">
            <div className="field"><label htmlFor="k-start">販売開始日</label><input id="k-start" className="input sm" type="date" required value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></div>
            <div className="field"><label htmlFor="k-end">販売終了日（空欄＝定めなし）</label><input id="k-end" className="input sm" type="date" value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} /></div>
          </div>
          <div className="field"><label htmlFor="k-ref">契約書の参照番号</label><input id="k-ref" className="input sm" required maxLength={100} value={f.termsRef} onChange={(e) => setF({ ...f, termsRef: e.target.value })} /><span className="hint">契約書そのものは保存しません。社内の管理番号を入力します。</span></div>
          <div className="field">
            <label htmlFor="k-agency">支払先（所属事務所）</label>
            <select id="k-agency" className="input sm" value={f.agencyId} onChange={(e) => setF({ ...f, agencyId: e.target.value, withholding: e.target.value ? false : f.withholding })}>
              <option value="">所属なし（本人に支払う）</option>
              {agencies.data?.items.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <span className="hint">事務所は <a href="/admin/payees">支払先・担当者</a> で追加できます。</span>
          </div>
          <div className="two">
            <div className="field"><label htmlFor="k-rate">ロイヤリティ料率（%）</label><input id="k-rate" className="input sm" inputMode="decimal" pattern="^\d{1,3}(\.\d{1,2})?$" placeholder="例：30" value={f.royaltyPct} onChange={(e) => setF({ ...f, royaltyPct: e.target.value })} /></div>
            <div className="field"><label htmlFor="k-months">ロイヤリティ期間（月）</label><input id="k-months" className="input sm" type="number" min={1} max={240} placeholder="空欄＝定めなし" value={f.royaltyMonths} onChange={(e) => setF({ ...f, royaltyMonths: e.target.value })} /></div>
          </div>
          <Help field lead="ロイヤリティ期間は各作品の公開日から数えます。">
            販売できる期間（上の開始日・終了日）とは別で、期間を過ぎた売上の分配額は 0 円になります。
          </Help>
          <div className="field">
            <label htmlFor="k-base">料率をかける金額</label>
            <select id="k-base" className="input sm" value={f.royaltyBase} aria-describedby="k-base-help" onChange={(e) => setF({ ...f, royaltyBase: e.target.value as RoyaltyBase })}>
              <option value="net">純売上（税・手数料を引いた額）</option>
              <option value="gross">税抜売上（手数料は引かない）</option>
            </select>
            <Help field id="k-base-help" lead="純売上＝税込売上 − 消費税 − ストア・決済の手数料。税抜売上＝税込売上 − 消費税。" />
          </div>
          <div className="field">
            <label htmlFor="k-card">ダウンロードカードの料率（%）</label>
            <input id="k-card" className="input sm" inputMode="decimal" pattern="^\d{1,3}(\.\d{1,2})?$" placeholder="空欄＝上の料率と同じ" value={f.cardPct} onChange={(e) => setF({ ...f, cardPct: e.target.value })} />
            <Help field lead="カード（フィジカル）は定価（税抜）にこの料率をかけます。">あとから <a href="/admin/royalties?tab=rates">ロイヤリティ精算の「率の設定」</a> でも変えられます。</Help>
          </div>
          <label className="toggle"><input type="checkbox" checked={f.withholding} onChange={(e) => setF({ ...f, withholding: e.target.checked })} />支払うときに源泉徴収（所得税の天引き）をする（個人への支払）</label>
          <label className="toggle"><input type="checkbox" checked={f.adultVerified} onChange={(e) => setF({ ...f, adultVerified: e.target.checked })} />本人確認書類で成人であることを確認した</label>
          <label className="toggle"><input type="checkbox" checked={f.continuingAccess} onChange={(e) => setF({ ...f, continuingAccess: e.target.checked })} />契約終了後も購入者の再生を認める</label>
          <p className="hint">音声の AI 学習・複製への利用は全契約で禁止です（変更不可）。</p>
          <div className="btn-row">
            <button className="btn ghost" disabled={busy != null}>契約を追加</button>
            <button type="button" className="btn ghost" onClick={() => { setAdding(false); setF(blank); }}>やめる</button>
          </div>
        </form>
      ) : null}
      {toast.node}
    </section>
  );
}
