"use client";
import type { AdminCast, AdminProductSummary } from "@mimii/domain";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Ja } from "../Ja";
import { adm, ArtThumb, fmtDate, KIND_LABEL, Loading, PageHead, Status, useAction, useAdmin, useToast, yen } from "./ui";

const TABS = [
  { v: "", label: "すべて" },
  { v: "draft", label: "下書き" },
  { v: "review", label: "公開待ち" },
  { v: "published", label: "公開中" },
  { v: "delisted", label: "販売停止" },
];

export function ProductsView() {
  const params = useSearchParams();
  const status = params.get("status") ?? "";
  const [creating, setCreating] = useState(params.get("new") === "1");
  const { data, error } = useAdmin<{ items: AdminProductSummary[] }>(`products${status ? `?status=${status}` : ""}`);
  const [q, setQ] = useState("");
  // Narrow the loaded list by title, cast or URL ID (no extra request; spaces separate words, all must match).
  const words = q.normalize("NFKC").toLowerCase().split(/\s+/).filter(Boolean);
  const items = (data?.items ?? []).filter((p) => {
    const hay = `${p.title} ${p.castName} ${p.slug}`.normalize("NFKC").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  return (
    <>
      {/* M19: the button hides while the form it opens is on the screen (and when the empty list carries it, M17). */}
      <PageHead title="作品">
        {creating || data?.items.length === 0 ? null : <button type="button" className="btn" onClick={() => setCreating(true)}>作品を追加</button>}
      </PageHead>
      {creating ? <NewProduct onClose={() => setCreating(false)} /> : null}
      <nav className="chips" aria-label="状態で絞り込み">
        {TABS.map((t) => (
          <a key={t.v} className="chip" aria-current={status === t.v ? "page" : undefined} href={t.v ? `/admin/products?status=${t.v}` : "/admin/products"}>
            {t.label}
          </a>
        ))}
      </nav>
      {/* M17: how many there are (「3 / 6 件」 while searching); with none, nothing to search. */}
      {data && data.items.length ? (
        <div className="roy-tools">
          <input type="search" className="input sm" placeholder="タイトル・キャスト名・URL 用 ID で検索" aria-label="作品を検索" value={q} onChange={(e) => setQ(e.target.value)} />
          <span className="sub" role="status">{words.length ? `${items.length} / ${data.items.length} 件` : `${data.items.length} 件`}</span>
        </div>
      ) : null}
      {!data ? (
        <Loading error={error} />
      ) : data.items.length === 0 ? (
        <div className="empty-box">
          <p>{status ? `${TABS.find((t) => t.v === status)?.label ?? ""}の作品はありません。` : "まだ作品がありません。"}</p>
          {creating ? null : <button type="button" className="btn" onClick={() => setCreating(true)}>作品を追加</button>}
        </div>
      ) : items.length === 0 ? (
        <p className="empty">条件に合う作品はありません。</p>
      ) : (
        <section className="panel">
          <table className="t">
            <thead>
              <tr><th>作品</th><th className="ph-hide">種類</th><th className="num ph-hide">トラック</th><th className="num">参考価格</th><th>状態</th><th className="num ph-hide">更新</th></tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.id}>
                  <td className="col-title"><div className="title-cell"><ArtThumb seed={p.title} /><div><a className="title" href={`/admin/products/${p.id}`}><Ja>{p.title}</Ja></a><div className="sub">{p.castName}<span className="ph-hide">・/{p.slug}</span></div></div></div></td>
                  <td className="ph-hide">{KIND_LABEL[p.kind]}</td>
                  <td className="num ph-hide">{p.trackCount}</td>
                  <td className="num">{yen(p.priceJpy)}</td>
                  <td><span className="stack-inline"><Status s={p.status} />{p.cardOnly ? <span className="st review">カード限定</span> : null}</span></td>
                  <td className="num sub nowrap ph-hide">{fmtDate(p.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

function NewProduct({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const casts = useAdmin<{ items: AdminCast[] }>("casts");
  const [f, setF] = useState({ slug: "", title: "", castId: "", kind: "short", priceJpy: 480 });
  return (
    <section className="panel" aria-labelledby="new-product">
      <div className="panel-head">
        <h2 id="new-product">作品を追加</h2>
        <button type="button" className="btn ghost small" onClick={onClose}>やめる</button>
      </div>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void run("create", async () => {
            const r = await adm<{ id: string }>("POST", "products", { ...f, priceJpy: Number(f.priceJpy) });
            location.href = `/admin/products/${r.id}`;
          });
        }}
      >
        <div className="two">
          <div className="field">
            <label htmlFor="np-title">タイトル</label>
            <input id="np-title" className="input" required maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="np-slug">URL 用 ID（半角英数とハイフン）</label>
            <input id="np-slug" className="input" required pattern="[a-z0-9][a-z0-9\-]{1,62}" value={f.slug} onChange={(e) => setF({ ...f, slug: e.target.value.toLowerCase() })} />
            <span className="hint">公開後は変更できません（Web の URL になります）。</span>
          </div>
        </div>
        <div className="two">
          <div className="field">
            <label htmlFor="np-cast">キャスト</label>
            <select id="np-cast" className="input" required value={f.castId} onChange={(e) => setF({ ...f, castId: e.target.value })}>
              <option value="">選択してください</option>
              {casts.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="two">
            <div className="field">
              <label htmlFor="np-kind">種類</label>
              <select id="np-kind" className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
                <option value="short">シングル（10分以内）</option>
                <option value="story">セット</option>
                <option value="sleep">ロング（60〜120分）</option>
                <option value="premium">写真集＋ボイス</option>
                <option value="photobook">写真集のみ（音声なし）</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="np-price">参考価格（円・税込）</label>
              <input id="np-price" className="input" type="number" min={0} max={100000} required value={f.priceJpy} onChange={(e) => setF({ ...f, priceJpy: Number(e.target.value) })} />
            </div>
          </div>
        </div>
        <p className="hint">アプリ内の価格は各ストアの設定から表示されます。ここの価格は Web 表示と参考用です。</p>
        <div className="btn-row">
          <button className="btn" disabled={busy != null}>{busy ? "作成中…" : "下書きを作成"}</button>
        </div>
      </form>
      {toast.node}
    </section>
  );
}
