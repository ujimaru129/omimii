"use client";
import type { AdminFileDownload } from "@mimii/domain";
import { useEffect, useState } from "react";
import { adm, fmtDate, Help, hasRole, Loading, Status, useAction, useAdmin, useMe, useToast } from "./ui";

/**
 * File downloads on the Web (ADR-0023): whether buyers of this product may keep the files (voice as
 * AAC, photos as their own copies with the purchase code). Allowing needs a contract reference and a
 * second staff member; stopping applies at once. The server decides every rule; hidden buttons here
 * are a convenience, not authorization.
 */
export function FileDownloadPanel({ productId }: { productId: string }) {
  const { data, error, reload } = useAdmin<AdminFileDownload>(`products/${productId}/file-download`);
  if (!data) return <section className="panel" aria-labelledby="file-download"><h2 id="file-download">ファイルのダウンロード</h2><Loading error={error} /></section>;
  return <Panel d={data} refresh={reload} />;
}

const what = (audio: boolean, photos: boolean) =>
  [audio ? "音声（AAC）" : null, photos ? "写真（購入コード入り）" : null].filter(Boolean).join("・") || "なし";

function Panel({ d, refresh }: { d: AdminFileDownload; refresh: () => Promise<void> }) {
  const me = useMe();
  const canEdit = hasRole(me, "editor");
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [audio, setAudio] = useState(d.audio);
  const [photos, setPhotos] = useState(d.photos);
  const [rights, setRights] = useState(d.rightsRef ?? "");
  const [note, setNote] = useState("");
  useEffect(() => { setAudio(d.audio); setPhotos(d.photos); setRights(d.rightsRef ?? ""); }, [d.audio, d.photos, d.rightsRef]);
  const widening = (audio && !d.audio) || (photos && !d.photos);
  const changed = audio !== d.audio || photos !== d.photos;
  const none = !d.applicable.audio && !d.applicable.photos;

  const save = () =>
    run("save", async () => {
      const r = await adm<{ result: "applied" | "pending" }>("PUT", `products/${d.productId}/file-download`, { audio, photos, ...(widening ? { rightsRef: rights.trim() } : {}) });
      await refresh();
      toast.ok(r.result === "pending" ? "申請しました。別の担当者が承認すると購入者に表示されます" : "保存しました（すぐに反映されます）");
    });
  const review = (approved: boolean) =>
    run("review", async () => {
      await adm("POST", `products/${d.productId}/file-download/review`, approved ? { approved } : { approved, note });
      setNote("");
      await refresh();
    }, approved ? "承認しました" : "差し戻しました");

  return (
    <section className="panel" aria-labelledby="file-download">
      <div className="panel-head">
        <h2 id="file-download">ファイルのダウンロード</h2>
        {d.audio || d.photos ? <Status s="ok" label="ダウンロード可" /> : <Status s="draft" label="ダウンロード不可" />}
      </div>
      <Help lead="許可すると、この作品の購入者全員が Web のライブラリからファイルを保存できます。">
        <p>アプリ・Web のどちらで買った人も対象です。音声は配信用の AAC、写真は購入者ごとの購入コード入りのコピーです。</p>
        <p>権利者の契約で配布が認められている作品だけ許可してください。</p>
      </Help>
      <p className="note caution">保存されたファイルは、返金・停止の後も取り戻せません。</p>
      {!d.enabled ? <p className="note">機能フラグ（FEATURE_FILE_DOWNLOAD）が OFF のため、いまは購入者に表示されません。設定は先に準備できます。</p> : null}
      <p className="sub">
        いまの設定：{what(d.audio, d.photos)}
        {d.audio || d.photos ? `（契約 ${d.rightsRef ?? "—"}・承認 ${d.approvedAt ? fmtDate(d.approvedAt) : "—"}）` : ""}・直近 30 日のダウンロード {d.downloads30d} 回
      </p>
      {d.reviewNote && !d.pending ? <p className="sub">前回の差し戻し理由：{d.reviewNote}</p> : null}

      {d.pending ? (
        <div className="stack" style={{ gap: 8 }}>
          <p>
            <Status s="review" label="承認待ち" /> {what(d.pending.audio, d.pending.photos)}を許可する申請（契約 {d.pending.rightsRef}・{fmtDate(d.pending.requestedAt)}）
          </p>
          {canEdit && !d.pending.requestedByMe ? (
            <form className="btn-row" onSubmit={(e) => { e.preventDefault(); void review(false); }}>
              <button type="button" className="btn small" disabled={busy !== null} onClick={() => void review(true)}>承認する</button>
              <label className="visually-hidden" htmlFor="fd-note">差し戻しの理由</label>
              <input id="fd-note" className="input sm" placeholder="差し戻しの理由" value={note} onChange={(e) => setNote(e.target.value)} />
              <button type="submit" className="btn danger small" disabled={busy !== null || note.trim().length < 3}>差し戻す</button>
            </form>
          ) : d.pending.requestedByMe ? <p className="hint">自分の申請は承認できません（別の担当者が承認します）。</p> : null}
        </div>
      ) : null}

      {canEdit && !none ? (
        <form className="stack" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <fieldset className="stack" style={{ gap: 4, border: 0, padding: 0, margin: 0 }}>
            <legend className="sub">購入者が保存できるもの</legend>
            {d.applicable.audio ? (
              <label><input type="checkbox" checked={audio} onChange={(e) => setAudio(e.target.checked)} /> 音声（AAC 256kbps、トラックごと）</label>
            ) : null}
            {d.applicable.photos ? (
              <label><input type="checkbox" checked={photos} onChange={(e) => setPhotos(e.target.checked)} /> 写真（購入コード入りのコピー、1 枚ずつ・まとめて ZIP）</label>
            ) : null}
          </fieldset>
          {widening ? (
            <div className="field">
              <label htmlFor="fd-rights">配布を認める契約（契約番号・文書番号。購入者には表示しません）</label>
              <input id="fd-rights" className="input sm" maxLength={200} required value={rights} onChange={(e) => setRights(e.target.value)} />
            </div>
          ) : null}
          <div className="btn-row">
            <button type="submit" className="btn small" disabled={busy !== null || !changed || (widening && rights.trim() === "")}>
              {widening ? "許可を申請する" : "保存"}
            </button>
            {widening ? <span className="hint">許可は別の担当者の承認で反映されます。止めるときはすぐに反映されます。</span> : null}
          </div>
        </form>
      ) : none ? <p className="hint">この作品には保存できるファイルがありません。</p> : null}
      {toast.node}
    </section>
  );
}
