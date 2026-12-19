"use client";
import {
  type AdminBonus, type AdminBonuses, BONUS_CONTENT_TYPES, BONUS_DESCRIPTION_MAX, BONUS_KIND_LABEL, BONUS_KINDS, BONUS_MASTER_MAX_BYTES,
  BONUS_MAX_MINUTES, BONUS_TITLE_MAX, BONUSES_MAX, type BonusKind, bonusExtension,
} from "@mimii/domain";
import { useEffect, useRef, useState } from "react";
import { putSigned, sha256OfFile } from "./upload";
import { adm, fmtBytes, fmtDur, hasRole, Help, Loading, Status, useAction, useAdmin, useMe, useToast } from "./ui";

const ACCEPT: Record<BonusKind, string> = {
  wallpaper: Object.keys(BONUS_CONTENT_TYPES.wallpaper).join(","),
  audio: Object.keys(BONUS_CONTENT_TYPES.audio).join(",") + ",.wav,.flac",
  video: Object.keys(BONUS_CONTENT_TYPES.video).join(",") + ",.mp4,.mov",
};
const FORMATS: Record<BonusKind, string> = { wallpaper: "JPEG / PNG / WebP", audio: "WAV / FLAC", video: "MP4 / MOV" };

/** Browsers often leave the type of WAV / FLAC / MOV empty: fall back to the extension. */
function contentTypeOf(file: File, kind: BonusKind): string | null {
  if (bonusExtension(kind, file.type)) return file.type;
  const ext = file.name.slice(file.name.lastIndexOf(".") + 1).toLowerCase();
  const found = Object.entries(BONUS_CONTENT_TYPES[kind]).find(([, e]) => e === ext);
  return found?.[0] ?? null;
}

/**
 * Purchase bonuses (ADR-0022): wallpapers, voice and video that every buyer of the product gets.
 * Files stay private; reviewers see them through short-lived signed URLs. A bonus needs a title, a
 * description, a contract reference and a review by someone other than the uploader. Once buyers
 * have had it, it is part of what was sold: only an admin can stop it. The server decides every
 * rule; hidden buttons here are a convenience, not authorization.
 */
export function BonusPanel({ productId }: { productId: string }) {
  const { data, error, reload } = useAdmin<AdminBonuses>(`products/${productId}/bonuses`, (b) => b.items.some((x) => x.state === "queued" || x.state === "processing"));
  if (!data) return <section className="panel" aria-labelledby="bonuses"><h2 id="bonuses">購入特典</h2><Loading error={error} /></section>;
  return <Bonuses data={data} productId={productId} refresh={reload} />;
}

function Bonuses({ data, productId, refresh }: { data: AdminBonuses; productId: string; refresh: () => Promise<void> }) {
  const me = useMe();
  const canEdit = hasRole(me, "editor");
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const inputs = { wallpaper: useRef<HTMLInputElement>(null), audio: useRef<HTMLInputElement>(null), video: useRef<HTMLInputElement>(null) };
  const [phase, setPhase] = useState<{ label: string; pct: number } | null>(null);
  const serverOrder = data.items.map((x) => x.id).join();
  const [order, setOrder] = useState<string[]>(data.items.map((x) => x.id));
  useEffect(() => setOrder(serverOrder ? serverOrder.split(",") : []), [serverOrder]);
  const byId = new Map(data.items.map((x) => [x.id, x]));
  const dirty = order.join() !== serverOrder;

  const upload = async (kind: BonusKind, file: File) => {
    const contentType = contentTypeOf(file, kind);
    if (!contentType || file.size === 0 || file.size > BONUS_MASTER_MAX_BYTES[kind]) {
      toast.warn(`「${file.name}」は ${FORMATS[kind]}・${fmtBytes(BONUS_MASTER_MAX_BYTES[kind])} までの${BONUS_KIND_LABEL[kind]}ではありません。`);
      return;
    }
    if (data.items.length >= BONUSES_MAX) { toast.warn(`特典は 1 作品 ${BONUSES_MAX} 点までです。`); return; }
    try {
      setPhase({ label: "確認中", pct: 0 });
      const sha256 = await sha256OfFile(file, (r) => setPhase({ label: "確認中", pct: r }));
      const begin = await adm<{ bonusId: string; upload: { url: string; headers: Record<string, string> } }>("POST", "bonuses/upload", {
        productId, kind, bytes: file.size, sha256, contentType,
      });
      await putSigned(begin.upload, file, (r) => setPhase({ label: "アップロード中", pct: r }));
      await adm("POST", `bonuses/${begin.bonusId}/complete`, {});
      toast.ok(`${BONUS_KIND_LABEL[kind]}をアップロードしました。変換後に題名・説明・契約番号を入れて、別の担当者が審査してください`);
    } catch (e) {
      toast.fail(e);
    } finally {
      setPhase(null);
      await refresh();
    }
  };

  const move = (i: number, d: -1 | 1) => {
    const a = order[i];
    const b = order[i + d];
    if (a === undefined || b === undefined) return;
    const n = [...order];
    n[i] = b;
    n[i + d] = a;
    setOrder(n);
  };

  return (
    <section className="panel" aria-labelledby="bonuses">
      <div className="panel-head">
        <h2 id="bonuses">購入特典（{data.items.length} 点）</h2>
        <span className="sub">{data.enabled ? "購入者に表示中（承認済みのもの）" : "機能オフ：購入者にはまだ表示されません"}</span>
      </div>
      <Help lead="この作品の購入者全員に届く特典です。">
        <p>壁紙は購入者ごとに購入コードを埋め込んだ画像を端末に保存でき、ボイスと動画はアプリ・サイト内での再生だけです（ファイルは渡しません）。</p>
        <p>契約で配布が認められた素材だけを登録し、契約番号を記録してください。撮影データ・タグは変換時に取り除かれます。</p>
      </Help>
      {canEdit ? (
        <div className={`drop${phase ? " busy" : ""}`}>
          <p className="sub">
            壁紙 {FORMATS.wallpaper}（{fmtBytes(BONUS_MASTER_MAX_BYTES.wallpaper)} まで・長辺 2500px 以上推奨）／ボイス {FORMATS.audio}（{BONUS_MAX_MINUTES} 分まで）／動画 {FORMATS.video}（{BONUS_MAX_MINUTES} 分・{fmtBytes(BONUS_MASTER_MAX_BYTES.video)} まで）
          </p>
          <div className="btn-row">
            {BONUS_KINDS.map((kind) => (
              <span key={kind}>
                <input
                  ref={inputs[kind]} type="file" accept={ACCEPT[kind]} className="visually-hidden" aria-label={`${BONUS_KIND_LABEL[kind]}のファイルを選ぶ`}
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void upload(kind, f); }}
                />
                <button type="button" className="btn ghost small" disabled={phase != null || busy != null} onClick={() => inputs[kind].current?.click()}>
                  {BONUS_KIND_LABEL[kind]}を追加
                </button>
              </span>
            ))}
          </div>
          {phase ? (
            <div style={{ display: "grid", gap: 6, width: "100%" }}>
              <span className="sub" aria-live="polite">{phase.label}</span>
              <div className="progress" role="progressbar" aria-label={phase.label} aria-valuenow={Math.round(phase.pct * 100)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${phase.pct * 100}%` }} /></div>
            </div>
          ) : null}
        </div>
      ) : null}

      {data.items.length === 0 ? <p className="empty">まだ特典がありません。</p> : (
        <ol className="photos" aria-label="特典の表示順">
          {order.map((id, i) => {
            const b = byId.get(id);
            return b ? <BonusRow key={id} b={b} index={i} total={order.length} refresh={refresh} onMove={canEdit ? (d) => move(i, d) : null} /> : null;
          })}
        </ol>
      )}
      {canEdit && data.items.length > 1 ? (
        <div className="btn-row">
          <button
            type="button" className="btn" disabled={!dirty || busy != null}
            onClick={() => run("order", async () => { await adm("PUT", `products/${productId}/bonuses/order`, { bonusIds: order }); await refresh(); }, "並び順を保存しました")}
          >
            並び順を保存
          </button>
        </div>
      ) : null}
      {toast.node}
    </section>
  );
}

function Preview({ b, name }: { b: AdminBonus; name: string }) {
  if (!b.mediaUrl) return <div className="thumb" aria-hidden="true" />;
  // Voice: a placeholder here; the player sits in the row body (it does not fit the thumbnail column).
  if (b.kind === "audio") return <div className="thumb" aria-hidden="true" style={{ display: "grid", placeItems: "center", fontSize: 28 }}>♪</div>;
  if (b.kind === "video") {
    return <video controls preload="none" className="thumb" src={b.mediaUrl} poster={b.thumbUrl ?? undefined} aria-label={`${name}を再生`} />;
  }
  return (
    <a href={b.mediaUrl} target="_blank" rel="noreferrer" aria-label={`${name}を大きく表示（新しいタブ）`}>
      <img className="thumb" src={b.thumbUrl ?? b.mediaUrl} alt={b.description ?? `${name}（説明未入力）`} />
    </a>
  );
}

function BonusRow({ b, index, total, refresh, onMove }: { b: AdminBonus; index: number; total: number; refresh: () => Promise<void>; onMove: ((d: -1 | 1) => void) | null }) {
  const me = useMe();
  const isAdmin = me.roles.includes("admin");
  const canEdit = hasRole(me, "editor");
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [title, setTitle] = useState(b.title ?? "");
  const [desc, setDesc] = useState(b.description ?? "");
  const [rights, setRights] = useState(b.rightsRef ?? "");
  useEffect(() => { setTitle(b.title ?? ""); setDesc(b.description ?? ""); setRights(b.rightsRef ?? ""); }, [b.title, b.description, b.rightsRef]);
  const [note, setNote] = useState("");
  const [basis, setBasis] = useState("");
  const [blockOpen, setBlockOpen] = useState(false);
  const name = `${index + 1}. ${BONUS_KIND_LABEL[b.kind]}`;
  const post = (key: string, path: string, body: unknown, ok: string) => run(key, async () => { await adm("POST", path, body); await refresh(); }, ok);
  const working = b.state === "queued" || b.state === "processing" || b.state === "uploading";
  const hasText = Boolean(b.title && b.description && b.rightsRef);
  const textDirty = title.trim() !== (b.title ?? "") || desc.trim() !== (b.description ?? "") || rights.trim() !== (b.rightsRef ?? "");
  const textLocked = b.released || !canEdit;

  return (
    <li className={b.blocked ? "blocked" : undefined}>
      <div className="photo-thumb">
        <Preview b={b} name={name} />
        <span className="n">{index + 1}</span>
      </div>
      <div className="photo-body">
        <div className="btn-row">
          <strong>{BONUS_KIND_LABEL[b.kind]}</strong>
          <Status s={b.state} />
          {b.state === "ready" ? <Status s={b.approved ? "ok" : "review"} label={b.approved ? "審査済み" : "未審査"} /> : null}
          {b.released ? <Status s="published" label="購入者に配布済み" /> : null}
          {b.blocked ? <Status s="ng" label="配信停止" /> : null}
          <span className="sub">
            {b.width && b.height ? `${b.width}×${b.height}・` : ""}{b.durationMs ? `${fmtDur(b.durationMs)}・` : ""}元ファイル {fmtBytes(b.masterBytes)}
          </span>
        </div>
        {b.kind === "audio" && b.mediaUrl ? <audio controls preload="none" src={b.mediaUrl} aria-label={`${name}を試聴`} style={{ width: "100%", maxWidth: 360 }} /> : null}
        {b.lastError ? <p className="error">変換に失敗しました：{b.lastError}</p> : null}
        {b.reviewNote && !b.approved ? <p className="sub">差し戻し理由：{b.reviewNote}</p> : null}
        {b.blocked && b.blockedReason ? <p className="sub">停止理由：{b.blockedReason}</p> : null}

        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run("text", async () => { await adm("PUT", `bonuses/${b.id}/text`, { title, description: desc, rightsRef: rights }); await refresh(); },
              b.approved ? "保存しました（承認はやり直しです）" : "保存しました");
          }}
        >
          <div className="field">
            <label htmlFor={`bt-${b.id}`}>題名（作品ページに表示）</label>
            <input id={`bt-${b.id}`} className="input sm" maxLength={BONUS_TITLE_MAX} required value={title} disabled={textLocked} onChange={(e) => setTitle(e.target.value)} placeholder="例：限定壁紙（夜空）" />
          </div>
          <div className="field">
            <label htmlFor={`bd-${b.id}`}>{b.kind === "wallpaper" ? "説明（画像の読み上げ用）" : "説明（内容の紹介）"}</label>
            <textarea id={`bd-${b.id}`} className="input" maxLength={BONUS_DESCRIPTION_MAX} required value={desc} disabled={textLocked} onChange={(e) => setDesc(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor={`br-${b.id}`}>配布を認める契約（契約番号・文書番号。購入者には表示しません）</label>
            <input id={`br-${b.id}`} className="input sm" maxLength={200} required value={rights} disabled={textLocked} onChange={(e) => setRights(e.target.value)} />
          </div>
          {b.released ? <p className="hint">購入者に配布済みのため文面は変更できません。止める必要があるときは管理者が配信停止します。</p> : (
            <div className="btn-row">
              <button className="btn ghost small" disabled={!canEdit || busy != null || !textDirty || !title.trim() || !desc.trim() || !rights.trim()}>保存</button>
              {b.approved && textDirty ? <span className="hint">保存すると承認はやり直しになります。</span> : null}
            </div>
          )}
        </form>

        {canEdit && !b.released ? (
          <label className="toggle">
            <input
              type="checkbox" checked={b.lotteryOnly} disabled={busy != null}
              onChange={(e) => void post("lottery", `bonuses/${b.id}/lottery-only`, { lotteryOnly: e.target.checked },
                e.target.checked ? "くじ専用にしました（購入特典としては配りません）" : "購入特典に戻しました")}
            />
            くじ専用（購入者全員には配らず、デジタル特典くじの賞にだけ使う）
          </label>
        ) : b.lotteryOnly ? <Status s="review" label="くじ専用" /> : null}
        <div className="btn-row">
          {onMove ? (
            <>
              <button type="button" className="icon-btn" aria-label={`${name}を前へ`} onClick={() => onMove(-1)} disabled={index === 0}>↑</button>
              <button type="button" className="icon-btn" aria-label={`${name}を後ろへ`} onClick={() => onMove(1)} disabled={index === total - 1}>↓</button>
            </>
          ) : null}
          {b.state === "ready" && !b.blocked && !b.released && canEdit ? (
            b.approved ? (
              <button type="button" className="btn danger small" disabled={busy != null} onClick={() => post("unapprove", `bonuses/${b.id}/review`, { approved: false, note: "承認を取り消し" }, "承認を取り消しました")}>承認を取り消す</button>
            ) : b.uploadedByMe ? (
              <span className="hint">自分が登録した特典は審査できません（別の担当者が審査します）。</span>
            ) : (
              <button type="button" className="btn small" disabled={busy != null || !hasText} onClick={() => post("approve", `bonuses/${b.id}/review`, { approved: true }, "承認しました")}>
                {hasText ? "内容と契約を確認して承認" : "題名・説明・契約番号を入れてから承認"}
              </button>
            )
          ) : null}
          {b.state === "failed" && canEdit ? <button type="button" className="btn ghost small" disabled={busy != null} onClick={() => post("retry", `bonuses/${b.id}/retry`, {}, "再処理を受け付けました")}>再処理</button> : null}
          {!b.released && canEdit && !working ? (
            <button
              type="button" className="btn danger small" disabled={busy != null}
              onClick={() => { if (window.confirm(`${name}を削除しますか？（元に戻せません）`)) void run("delete", async () => { await adm("DELETE", `bonuses/${b.id}`); await refresh(); }, "削除しました"); }}
            >
              削除
            </button>
          ) : null}
          {isAdmin && b.state === "ready" && !b.blocked ? <button type="button" className="btn danger small" aria-expanded={blockOpen} onClick={() => setBlockOpen(!blockOpen)}>配信停止…</button> : null}
        </div>

        {b.state === "ready" && !b.approved && !b.released && !b.blocked && canEdit && !b.uploadedByMe ? (
          <form className="btn-row" onSubmit={(e) => { e.preventDefault(); void post("reject", `bonuses/${b.id}/review`, { approved: false, note }, "差し戻しました").then(() => setNote("")); }}>
            <label className="visually-hidden" htmlFor={`brj-${b.id}`}>{name}の差し戻し理由</label>
            <input id={`brj-${b.id}`} className="input sm" style={{ flex: "1 1 200px" }} placeholder="差し戻し理由（3 文字以上）" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="btn danger small" disabled={busy != null || note.trim().length < 3}>差し戻す</button>
          </form>
        ) : null}

        {isAdmin && blockOpen && !b.blocked ? (
          <form className="form" onSubmit={(e) => { e.preventDefault(); void post("block", `bonuses/${b.id}/block`, { basis }, "配信を停止しました（購入者にも表示されません）").then(() => setBlockOpen(false)); }}>
            <div className="field">
              <label htmlFor={`bbk-${b.id}`}>根拠（権利者からの申し出・契約条項など、10 文字以上。操作ログに残ります）</label>
              <textarea id={`bbk-${b.id}`} className="input" minLength={10} maxLength={1000} required value={basis} onChange={(e) => setBasis(e.target.value)} />
            </div>
            <p className="hint">購入済みの人にも表示しなくなります（「配信を終了した特典」と表示）。すでに端末に保存された壁紙は消せません。</p>
            <button className="btn danger small" disabled={busy != null || basis.trim().length < 10}>{name}の配信を停止する</button>
          </form>
        ) : null}
        {isAdmin && b.blocked ? (
          <form className="btn-row" onSubmit={(e) => { e.preventDefault(); void post("unblock", `bonuses/${b.id}/unblock`, { note }, "配信を再開しました").then(() => setNote("")); }}>
            <label className="visually-hidden" htmlFor={`bub-${b.id}`}>{name}の再開理由</label>
            <input id={`bub-${b.id}`} className="input sm" style={{ flex: "1 1 200px" }} placeholder="再開の理由（3 文字以上）" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="btn ghost small" disabled={busy != null || note.trim().length < 3}>配信を再開</button>
          </form>
        ) : null}
        {toast.node}
      </div>
    </li>
  );
}
