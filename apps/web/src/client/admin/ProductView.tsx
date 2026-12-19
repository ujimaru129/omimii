"use client";
import { type AdminCastDetail, type AdminProductDetail, isPhotobookKind, PUBLISH_BLOCKER_LABELS } from "@mimii/domain";
import { useEffect, useState } from "react";
import { BonusPanel } from "./BonusPanel";
import { TextCorrection } from "./Correction";
import { FileDownloadPanel } from "./FileDownloadPanel";
import { PhotobookPanel } from "./PhotobookPanel";
import { Ja } from "../Ja";
import { adm, fmtDate, fmtDur, Help, KIND_LABEL, Loading, PageHead, Status, useAction, useAdmin, useToast, yen } from "./ui";

/** Every publish condition (SPEC 7) in display order; the server's publish_blockers() decides. */
const CONDITIONS: { label: string; codes: string[] }[] = [
  { label: "トラックが 1 本以上ある", codes: ["no_tracks", "multi_cast_not_supported_in_phase1"] },
  { label: "キャストが公開中で、キャスト画像が審査済み", codes: ["cast_not_published_or_image_unapproved"] },
  { label: "キャストの成人確認が済んでいる", codes: ["cast_not_adult_verified"] },
  { label: "キャストの契約が有効", codes: ["contract_not_active"] },
  { label: "各トラックのジャケット画像が審査済み", codes: ["artwork_unapproved"] },
  { label: "配信用の音源を聴いて確認済み", codes: ["delivery_asset_not_ready"] },
  { label: "試聴を聴いて確認済み", codes: ["preview_asset_not_ready"] },
  { label: "App Store・Google Play・Web（Stripe）の販売 ID が有効", codes: ["sku_inactive_apple", "sku_inactive_google", "sku_inactive_stripe"] },
  { label: "収録内容が確定している", codes: ["composition_not_frozen"] },
  { label: "公開する人とは別の担当者が承認している", codes: ["second_approval_missing"] },
];
/** Store-only conditions: a card-only product does not need them (ADR-0040 §10). */
const STORE_ONLY_CODES = new Set(["sku_inactive_apple", "sku_inactive_google", "sku_inactive_stripe", "composition_not_frozen"]);
/** Conditions that are about audio: not shown for a photobook-only product (it has no tracks, ADR-0020). */
const AUDIO_CODES = new Set(["no_tracks", "multi_cast_not_supported_in_phase1", "artwork_unapproved", "delivery_asset_not_ready", "preview_asset_not_ready"]);
const PHOTOBOOK_ONLY_CONDITIONS = CONDITIONS.filter((c) => !c.codes.some((code) => AUDIO_CODES.has(code)))
  .map((c) => (c.codes.includes("composition_not_frozen") ? { ...c, label: "販売 ID を登録して内容が確定している" } : c));
/** Extra conditions for PREMIUM (photobook + voice) and photobook-only products, ADR-0018 / ADR-0020. */
const PREMIUM_CONDITIONS: { label: string; codes: string[] }[] = [
  { label: "写真集：写真が 1 枚以上ある", codes: ["photobook_no_photos"] },
  { label: "写真集：すべての写真が変換済み・審査済み", codes: ["photobook_photo_not_ready", "photobook_photo_unapproved", "photobook_photo_blocked"] },
  { label: "写真集：すべての写真に説明（読み上げ用）がある", codes: ["photobook_alt_missing"] },
  { label: "写真集：見本の写真が 1 枚以上ある", codes: ["photobook_no_sample"] },
  { label: "写真の権利（許諾）が有効", codes: ["photo_rights_missing", "photo_rights_not_active"] },
  { label: "写真集の販売が有効（FEATURE_PHOTOBOOK_VIEWER）", codes: ["photobook_not_enabled"] },
];
/** Extra conditions for long-form (sleep) products, ADR-0015. */
const SLEEP_CONDITIONS: { label: string; codes: string[] }[] = [
  { label: "ロング：トラックが 1 本だけ", codes: ["sleep_needs_one_track"] },
  { label: "ロング：音源が 60〜120 分", codes: ["sleep_duration_out_of_range"] },
  { label: "ロング：内訳（チャプター）が音源と合っている", codes: ["sleep_chapters_missing"] },
  { label: "ロングの販売が有効（FEATURE_SLEEP_SHELF）", codes: ["sleep_not_enabled"] },
];

const toLocalInput = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "");
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

export function ProductView({ id }: { id: string }) {
  const { data: p, error, reload } = useAdmin<AdminProductDetail>(`products/${id}`);
  const toast = useToast();
  const { busy, run } = useAction(toast);
  if (!p) return <Loading error={error} />;

  const editable = p.status !== "published";
  const blockers = new Set(p.blockers);
  const publishable = p.blockers.length === 0;
  const act = (key: string, path: string, body: unknown, ok: string) => run(key, async () => { await adm("POST", path, body); await reload(); }, ok);
  const published = p.status === "published";
  const approvals = p.approvals.map((a) => `${a.mine ? "あなた" : "別の担当者"}（${fmtDate(a.approvedAt)}）`).join("、");
  const checklist = (
    <ul className="checks">
      {(p.kind === "sleep"
        ? [...CONDITIONS, ...SLEEP_CONDITIONS]
        : p.kind === "premium"
          ? [...CONDITIONS, ...PREMIUM_CONDITIONS]
          : p.kind === "photobook"
            ? [...PHOTOBOOK_ONLY_CONDITIONS, ...PREMIUM_CONDITIONS]
            : CONDITIONS).filter((c) => !p.cardOnly || !c.codes.some((code) => STORE_ONLY_CODES.has(code))).map((c) => {
        const failing = c.codes.filter((code) => blockers.has(code));
        return (
          <li key={c.label}>
            <span className={failing.length ? "ng" : "ok"} aria-hidden="true">{failing.length ? "✕" : "✓"}</span>
            <span>
              {c.label}
              <span className="visually-hidden">{failing.length ? "：未達" : "：達成"}</span>
              {failing.length > 1 || (failing[0] && PUBLISH_BLOCKER_LABELS[failing[0]] !== c.label) ? (
                <span className="sub" style={{ display: "block" }}>{failing.map((f) => PUBLISH_BLOCKER_LABELS[f] ?? f).join(" / ")}</span>
              ) : null}
            </span>
          </li>
        );
      })}
    </ul>
  );

  return (
    <>
      <PageHead title={p.title} crumbs={[{ href: "/admin/products", label: "作品" }]}>
        <Status s={p.status} />
        {p.cardOnly ? <span className="st review">カード限定</span> : null}
        {published && !p.cardOnly ? <a className="btn ghost small" href={`/products/${p.slug}`} target="_blank" rel="noreferrer">ストアで見る</a> : null}
      </PageHead>
      <p className="sub">
        {p.castName}・{KIND_LABEL[p.kind]}・{yen(p.priceJpy)}・/{p.slug}
        {p.publishedAt ? `・初回公開 ${fmtDate(p.publishedAt)}` : ""}
      </p>

      {/* M29: on narrow screens the side column (how it is sold, publish state) comes first (CSS order). */}
      <div className="cols product-cols">
        <div className="stack">
          <Details p={p} editable={editable} onSaved={reload} />
          {p.kind === "photobook" ? null : <Composition p={p} onSaved={reload} />}
          {isPhotobookKind(p.kind) ? <PhotobookPanel p={p} onProductChanged={reload} /> : null}
          <BonusPanel productId={p.id} />
          <FileDownloadPanel productId={p.id} />
          <Skus p={p} onSaved={reload} />
        </div>

        <div className="stack product-side">
          <Distribution p={p} onSaved={reload} />
          <section className="panel" aria-labelledby="gate">
            <h2 id="gate">公開条件</h2>
            {published ? (
              /* M24: once published, say so (with who approved and when); the conditions fold away. */
              <>
                <p>
                  <Status s="published" label="公開済み" /> {p.publishedAt ? <span className="sub">{fmtDate(p.publishedAt)}</span> : null}
                </p>
                {approvals ? <p className="sub">承認：{approvals}</p> : null}
                <details>
                  <summary>公開条件を見る</summary>
                  <div style={{ marginTop: 8 }}>{checklist}</div>
                </details>
              </>
            ) : (
              <>
                <Help lead="すべてに ✓ が付くと公開できます。">
                  「聴いて確認済み」は、音源を耳で聴いて問題なしと確認した状態です（QC＝品質確認。トラックの画面で行います）。
                </Help>
                {p.cardOnly ? <p className="hint">カード限定の作品は、ストアの販売 ID がなくても公開できます。公開した時点で収録内容が確定します。</p> : null}
                {checklist}
                <div className="sub">承認：{approvals || "まだありません"}</div>
                <div className="btn-row">
                  <button type="button" className="btn ghost" disabled={busy != null || p.approvals.some((a) => a.mine)} onClick={() => act("approve", `products/${id}/approve`, { expectedVersion: p.version }, "承認しました")}>
                    {p.approvals.some((a) => a.mine) ? "承認済み" : "内容を確認して承認"}
                  </button>
                  <button type="button" className="btn" disabled={busy != null || !publishable} onClick={() => act("publish", `products/${id}/publish`, { expectedVersion: p.version }, "公開しました")}>
                    公開する
                  </button>
                </div>
                <p className="hint">承認は、いまの内容に対して行います。内容を変更すると承認はやり直しになります。</p>
              </>
            )}
          </section>
        </div>
      </div>
      {/* M25: the irreversible operation sits apart, at the bottom of the page. */}
      {published ? <Delist id={id} onDone={reload} /> : null}
      {toast.node}
    </>
  );
}

const KIND_OPTIONS = [
  { v: "short", label: "シングル（10分以内）" },
  { v: "story", label: "セット" },
  { v: "sleep", label: "ロング（60〜120分）" },
  { v: "premium", label: "写真集＋ボイス" },
  { v: "photobook", label: "写真集のみ（音声なし）" },
] as const;

/** M21: values that cannot be changed now are shown as text, not as inputs that refuse to save. */
function Details({ p, editable, onSaved }: { p: AdminProductDetail; editable: boolean; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const initial = () => ({ title: p.title, description: p.description ?? "", kind: p.kind, priceJpy: p.priceJpy, saleStartsAt: toLocalInput(p.saleStartsAt), saleEndAt: toLocalInput(p.saleEndAt) });
  const [f, setF] = useState(initial);
  const [fixing, setFixing] = useState(false);
  useEffect(() => setF(initial()), [p.version]);
  const kindText = KIND_OPTIONS.find((k) => k.v === p.kind)?.label ?? KIND_LABEL[p.kind];
  const period = `${p.saleStartsAt ? fmtDate(p.saleStartsAt) : "公開と同時"} 〜 ${p.saleEndAt ? fmtDate(p.saleEndAt) : "期限なし"}`;
  return (
    <section className="panel" aria-labelledby="details">
      <h2 id="details">作品情報</h2>
      {!editable ? (
        <>
          <Help lead="販売中は、タイトルと説明文の誤字・表記ゆれだけ直せます（下の「誤字・表記を直す」）。">
            価格・種類・販売期間・収録内容を変えるときは、販売停止してから編集し、再度承認・公開します。
          </Help>
          {p.status === "published" ? (
            <TextCorrection path={`products/${p.id}/correct`} title={p.title} description={p.description} onSaved={onSaved} storeNameNote onOpenChange={setFixing} />
          ) : null}
          <dl className="kv">
            {fixing ? null : <>
              <dt>タイトル</dt><dd><Ja>{p.title}</Ja></dd>
              <dt>説明</dt><dd className="pre">{p.description || <span className="sub">なし</span>}</dd>
            </>}
            <dt>種類</dt><dd>{kindText}</dd>
            <dt>参考価格</dt><dd>{yen(p.priceJpy)}（税込）</dd>
            <dt>販売期間</dt><dd>{period}</dd>
          </dl>
        </>
      ) : (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run("save", async () => {
              await adm("PATCH", `products/${p.id}`, {
                expectedVersion: p.version, title: f.title, description: f.description || null, ...(p.compositionFrozen ? {} : { kind: f.kind }),
                priceJpy: Number(f.priceJpy), saleStartsAt: fromLocalInput(f.saleStartsAt), saleEndAt: fromLocalInput(f.saleEndAt),
              });
              await onSaved();
            }, "保存しました");
          }}
        >
          <fieldset disabled={busy != null} style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 14 }}>
            <div className="field">
              <label htmlFor="pd-title">タイトル</label>
              <input id="pd-title" className="input" required maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="pd-desc">説明</label>
              <textarea id="pd-desc" className="input" maxLength={4000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
            </div>
            <div className="two">
              {p.compositionFrozen ? (
                <div className="field">
                  <span className="label">種類</span>
                  <p className="kv-text">{kindText}</p>
                  <span className="hint">販売 ID を登録して内容が確定したため、種類は変えられません。</span>
                </div>
              ) : (
                <div className="field">
                  <label htmlFor="pd-kind">種類</label>
                  <select id="pd-kind" className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as typeof f.kind })}>
                    {KIND_OPTIONS.map((k) => <option key={k.v} value={k.v}>{k.label}</option>)}
                  </select>
                </div>
              )}
              <div className="field">
                <label htmlFor="pd-price">参考価格（円・税込）</label>
                <input id="pd-price" className="input" type="number" min={0} max={100000} value={f.priceJpy} onChange={(e) => setF({ ...f, priceJpy: Number(e.target.value) })} />
              </div>
            </div>
            <div className="two">
              <div className="field">
                <label htmlFor="pd-start">販売開始（空欄＝公開と同時）</label>
                <input id="pd-start" className="input" type="datetime-local" value={f.saleStartsAt} onChange={(e) => setF({ ...f, saleStartsAt: e.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="pd-end">販売終了（空欄＝期限なし）</label>
                <input id="pd-end" className="input" type="datetime-local" value={f.saleEndAt} onChange={(e) => setF({ ...f, saleEndAt: e.target.value })} />
              </div>
            </div>
            <div className="btn-row">
              <button className="btn">{busy ? "保存中…" : "保存"}</button>
              {p.approvals.length ? <span className="hint">保存すると、承認はやり直しになります。</span> : null}
            </div>
          </fieldset>
        </form>
      )}
      {toast.node}
    </section>
  );
}

function Composition({ p, onSaved }: { p: AdminProductDetail; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const cast = useAdmin<AdminCastDetail>(`casts/${p.castId}`);
  const [ids, setIds] = useState<string[]>(p.tracks.map((t) => t.id));
  useEffect(() => setIds(p.tracks.map((t) => t.id)), [p.version]);
  const locked = p.compositionFrozen || p.status !== "draft";
  const all = cast.data?.tracks ?? [];
  const byId = new Map(all.map((t) => [t.id, t]));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    const a = ids[i];
    const b = ids[j];
    if (a === undefined || b === undefined) return;
    const n = [...ids];
    n[i] = b;
    n[j] = a;
    setIds(n);
  };
  const dirty = ids.join() !== p.tracks.map((t) => t.id).join();
  return (
    <section className="panel" aria-labelledby="comp">
      <div className="panel-head">
        <h2 id="comp">収録トラック</h2>
        <a className="btn ghost small" href={`/admin/casts/${p.castId}#tracks`}>トラックを追加</a>
      </div>
      {locked ? (
        <p className="note">{p.compositionFrozen ? `${p.cardOnly ? "カード限定で公開したため" : "ストアの販売 ID を登録したため"}収録内容は確定しています（購入者に渡す内容を固定するため変更できません）。` : "下書きに戻すと変更できます。"}</p>
      ) : null}
      {locked ? (
        <ul className="comp">
          {p.tracks.map((t) => (
            <li key={t.id}>
              <span className="n">{t.position}</span>
              <span><a href={`/admin/tracks/${t.id}`}><Ja>{t.title}</Ja></a> <span className="sub">{fmtDur(t.durationMs)}</span></span>
              <span className="btn-row">
                <Status s={t.deliveryReady ? "ok" : "ng"} label={`配信 ${t.deliveryReady ? "確認済み" : "未確認"}`} />
                <Status s={t.previewReady ? "ok" : "ng"} label={`試聴 ${t.previewReady ? "確認済み" : "未確認"}`} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <ul className="comp" aria-label="収録順">
            {ids.map((tid, i) => {
              const t = byId.get(tid);
              return (
                <li key={tid}>
                  <span className="n">{i + 1}</span>
                  <span><a href={`/admin/tracks/${tid}`}><Ja>{t?.title ?? "…"}</Ja></a> <span className="sub">{fmtDur(t?.durationMs ?? null)}</span></span>
                  <span className="btn-row">
                    <button type="button" className="icon-btn" aria-label={`${t?.title} を上へ`} onClick={() => move(i, -1)} disabled={i === 0}>↑</button>
                    <button type="button" className="icon-btn" aria-label={`${t?.title} を下へ`} onClick={() => move(i, 1)} disabled={i === ids.length - 1}>↓</button>
                    <button type="button" className="btn ghost small" onClick={() => setIds(ids.filter((x) => x !== tid))}>外す</button>
                  </span>
                </li>
              );
            })}
            {all.filter((t) => !ids.includes(t.id)).map((t) => (
              <li key={t.id} className="off">
                <span className="n">—</span>
                <span><Ja>{t.title}</Ja> <span className="sub">{fmtDur(t.durationMs)}</span></span>
                <button type="button" className="btn ghost small" onClick={() => setIds([...ids, t.id])}>追加</button>
              </li>
            ))}
          </ul>
          {all.length === 0 ? <p className="empty">このキャストのトラックがまだありません。</p> : null}
          <div className="btn-row">
            <button
              type="button"
              className="btn"
              disabled={!dirty || ids.length === 0 || busy != null}
              onClick={() => run("tracks", async () => { await adm("PUT", `products/${p.id}/tracks`, { expectedVersion: p.version, trackIds: ids }); await onSaved(); }, "収録内容を保存しました")}
            >
              保存
            </button>
            {p.kind === "short" && ids.length > 1 ? <span className="sub">シングルは通常 1 トラックです。</span> : null}
          </div>
        </>
      )}
      {toast.node}
    </section>
  );
}

const PROVIDERS = [
  { v: "apple", label: "App Store", env: "any", hint: "App Store Connect の Product ID" },
  { v: "google", label: "Google Play", env: "any", hint: "Play Console のアイテム ID" },
  { v: "stripe", label: "Web（Stripe）", env: "sandbox", hint: "Stripe の Price ID（テスト／本番で別）" },
] as const;

function Skus({ p, onSaved }: { p: AdminProductDetail; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [f, setF] = useState<{ provider: string; externalId: string; environment: string }>({ provider: "apple", externalId: "", environment: "any" });
  const prov = PROVIDERS.find((x) => x.v === f.provider) ?? PROVIDERS[0];
  return (
    <section className="panel" aria-labelledby="skus">
      <h2 id="skus">ストアの販売 ID</h2>
      <Help lead="販売 ID は、各ストアに作った「商品の番号」です。登録すると、その作品を売れるようになります。">
        App Store・Google Play・Stripe（Web）それぞれの管理画面で商品を作り、その ID をここに登録します。ストアの画面では「SKU」「Product ID」「Price ID」と呼ばれます。
      </Help>
      {p.skus.length ? (
        <table className="t sku-table">
          <thead><tr><th>ストア</th><th>ID</th><th>環境</th><th>状態</th><th /></tr></thead>
          <tbody>
            {p.skus.map((s) => (
              <tr key={s.id}>
                <td>{PROVIDERS.find((x) => x.v === s.provider)?.label}</td>
                <td className="mono">{s.externalId}</td>
                <td className="sub">{s.environment === "any" ? "共通" : s.environment === "sandbox" ? "テスト" : "本番"}</td>
                <td><Status s={s.active ? "ok" : "draft"} label={s.active ? "有効" : "無効"} /></td>
                <td className="num">
                  <button type="button" className={`btn small ${s.active ? "danger" : "ghost"}`} disabled={busy != null}
                    onClick={() => { if (s.active && !window.confirm(`${s.externalId} を無効にしますか？（このストアでの販売に使われなくなります）`)) return; void run(s.id, async () => { await adm("PATCH", `skus/${s.id}`, { active: !s.active }); await onSaved(); }); }}>
                    {s.active ? "無効にする" : "有効にする"}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="empty">まだ登録されていません。</p>
      )}
      {!p.compositionFrozen && p.tracks.length > 0 ? <p className="note caution">最初の販売 ID を登録すると収録内容が確定し、以後は変更できません。</p> : null}
      {!p.compositionFrozen && p.kind === "photobook" ? <p className="note caution">最初の販売 ID を登録すると種類（写真集のみ）が確定し、以後は変更できません。写真の構成は、審査に出すまで変更できます。</p> : null}
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void run("sku", async () => {
            await adm("POST", `products/${p.id}/skus`, f);
            setF({ ...f, externalId: "" });
            await onSaved();
          }, "追加しました（有効にするまで販売には使われません）");
        }}
      >
        <div className="two">
          <div className="field">
            <label htmlFor="sku-prov">ストア</label>
            <select id="sku-prov" className="input sm" value={f.provider} onChange={(e) => { const x = PROVIDERS.find((y) => y.v === e.target.value) ?? PROVIDERS[0]; setF({ ...f, provider: x.v, environment: x.env }); }}>
              {PROVIDERS.map((x) => <option key={x.v} value={x.v}>{x.label}</option>)}
            </select>
          </div>
          {f.provider === "stripe" ? (
            <div className="field">
              <label htmlFor="sku-env">環境</label>
              <select id="sku-env" className="input sm" value={f.environment} onChange={(e) => setF({ ...f, environment: e.target.value })}>
                <option value="sandbox">テスト</option>
                <option value="production">本番</option>
              </select>
            </div>
          ) : <div />}
        </div>
        <div className="field">
          <label htmlFor="sku-id">ID</label>
          <input id="sku-id" className="input sm mono" required pattern="[A-Za-z0-9._\-]{3,100}" value={f.externalId} onChange={(e) => setF({ ...f, externalId: e.target.value.trim() })} />
          <span className="hint">{prov.hint}。ストア側で先に作成し、同じ ID を入力します。</span>
        </div>
        <div className="btn-row">
          <button className="btn ghost" disabled={busy != null || (p.tracks.length === 0 && p.kind !== "photobook")}>販売 ID を追加</button>
        </div>
      </form>
      {toast.node}
    </section>
  );
}

/** M25: stopping sales is kept apart at the bottom of the page, under 「注意が必要な操作」, and asks again before it runs. */
function Delist({ id, onDone }: { id: string; onDone: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [reason, setReason] = useState("");
  return (
    <section className="panel danger-zone" aria-labelledby="danger">
      <h2 id="danger">注意が必要な操作</h2>
      <div className="stack-sm">
        <h3 id="delist">販売停止</h3>
        <p className="sub">新規の販売を止めます。購入済みの人は契約の範囲で引き続き再生できます（再生の停止は別の手続きです）。</p>
        <form className="form" onSubmit={(e) => {
          e.preventDefault();
          if (!window.confirm("この作品の販売を停止しますか？ストアとアプリで買えなくなります。")) return;
          void run("delist", async () => { await adm("POST", `products/${id}/delist`, { reason }); await onDone(); }, "販売を停止しました");
        }}>
          <div className="field">
            <label htmlFor="delist-reason">理由（操作ログに残ります）</label>
            <input id="delist-reason" className="input sm" required minLength={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <button className="btn danger" disabled={busy != null || reason.trim().length < 3}>販売を停止する</button>
        </form>
      </div>
      {toast.node}
    </section>
  );
}

/**
 * Store + cards, or cards only (ADR-0040 §10). Owners keep access either way; switching is recorded.
 * M23: the current setting is said in words; switching always asks first.
 */
function Distribution({ p, onSaved }: { p: AdminProductDetail; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [confirming, setConfirming] = useState(false);
  const live = p.status === "published";
  const to = !p.cardOnly;
  const set = () => run("dist", async () => {
    await adm("POST", `products/${p.id}/card-only`, { cardOnly: to, expectedVersion: p.version });
    setConfirming(false);
    await onSaved();
  }, to ? "カード限定にしました" : "通常の配信にしました");
  const warning = to
    ? live
      ? "販売中の作品をカード限定にします。ストアから消え、アプリと Web では買えなくなります。持っている人はそのまま聴けます・見られます。"
      : "カード限定にします。公開しても、ストアの一覧に出ず、アプリと Web では買えません。"
    : live
      ? "ストアに並べて、アプリと Web で買えるようにします。App Store・Google Play・Web（Stripe）の販売 ID が有効になっている必要があります。"
      : "通常の配信にします。公開には、App Store・Google Play・Web（Stripe）の販売 ID が必要になります。";
  return (
    <section className="panel" aria-labelledby="dist">
      {toast.node}
      <h2 id="dist">配信のしかた</h2>
      <p><span className="sub">いまの設定：</span><b>{p.cardOnly ? "ダウンロードカード限定" : "通常の配信（カードも発行できる）"}</b></p>
      {p.cardOnly ? (
        <Help lead="ダウンロードカードだけで手に入る作品です。アプリと Web では買えません。">
          ストアの一覧・検索・キャストのページに出ず、プレゼントもできません。作品ページは持っている人だけが見られます。
        </Help>
      ) : (
        <p className="sub">ストアに並び、アプリと Web で買えます。同じ作品のダウンロードカードも発行できます。</p>
      )}
      {confirming ? (
        <div className={`note${live ? " caution" : ""}`} role="alert">
          <p style={{ margin: "0 0 8px" }}>{warning}</p>
          <div className="btn-row">
            <button type="button" className="btn small" disabled={busy != null} onClick={() => void set()}>{to ? "カード限定にする" : "通常の配信にする"}</button>
            <button type="button" className="btn ghost small" onClick={() => setConfirming(false)}>やめる</button>
          </div>
        </div>
      ) : (
        <button type="button" className="btn ghost small" disabled={busy != null} onClick={() => setConfirming(true)}>
          {to ? "カード限定に切り替える" : "通常の配信に切り替える"}
        </button>
      )}
    </section>
  );
}
