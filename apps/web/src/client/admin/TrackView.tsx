"use client";
import type { AdminAsset, AdminJob, AdminTrack } from "@mimii/domain";
import { useEffect, useRef, useState } from "react";
import { ChaptersPanel } from "./Chapters";
import { TextCorrection } from "./Correction";
import { ImageField } from "./ImageField";
import { inspectMaster, type MasterCheck, putSigned, sha256OfFile } from "./upload";
import { adm, fmtBytes, fmtDate, fmtDur, Help, hasRole, JOB_LABEL, Loading, PageHead, Status, useAction, useAdmin, useMe, useToast } from "./ui";

const busyJobs = (t: AdminTrack) => t.jobs.some((j) => j.state === "queued" || j.state === "processing") || t.assets.some((a) => a.state === "uploading" || a.state === "queued");

export function TrackView({ id }: { id: string }) {
  const { data: t, error, reload } = useAdmin<AdminTrack>(`tracks/${id}`, busyJobs);
  if (!t) return <Loading error={error} />;
  const versions = [...new Set(t.assets.map((a) => a.version))].sort((a, b) => b - a);
  const locked = t.products.some((p) => p.status !== "draft");
  return (
    <>
      <PageHead title={t.title} crumbs={[{ href: "/admin/casts", label: "キャスト" }, { href: `/admin/casts/${t.castId}`, label: t.castName }]}>
        <Status s={t.status} />
        {t.playbackBlocked ? <Status s="blocked" label="再生停止中" /> : null}
        {/* M34: say what the number is. */}
        <span className="sub nowrap">長さ {fmtDur(t.durationMs)}</span>
      </PageHead>
      {t.products.length ? (
        <p className="sub">収録作品：{t.products.map((p, i) => <span key={p.id}>{i ? "、" : ""}<a href={`/admin/products/${p.id}`}>{p.title}</a>（<Status s={p.status} />）</span>)}</p>
      ) : <p className="sub">まだどの作品にも入っていません。作品の「収録トラック」から追加します。</p>}

      {/* M35: when the master cannot be replaced, one line instead of an upload panel with only that text in it. */}
      {t.contentLocked ? (
        <div className="note">
          <Help lead="審査中・販売中（または販売停止）の作品に入っているため、音源は差し替えられません。">
            購入者が審査前の音声を聴くことになるためです。差し替えるときは、作品を編集して下書きに戻してから行い、再度「聴いて確認」・承認・公開します。
          </Help>
        </div>
      ) : null}
      <div className="cols">
        <div className="stack">
          {t.contentLocked ? null : <Upload trackId={id} onDone={reload} />}
          <section className="panel" aria-labelledby="versions">
            <h2 id="versions">音源と聴いて確認</h2>
            <Help lead="配信用と試聴をそれぞれ聴いて、問題がなければ「合格」を押します（QC＝品質確認）。">
              「v1」「v2」は、音源を差し替えるたびに増える番号です。ノイズ・音切れ・音量・試聴の切り出し位置を確かめます。
            </Help>
            {versions.length === 0 ? <p className="empty">まだ音源がありません。</p> : versions.map((v) => (
              <Version key={v} version={v} latest={v === versions[0]} assets={t.assets.filter((a) => a.version === v)} jobs={t.jobs.filter((j) => j.sourceVersion === v)} onChanged={reload} />
            ))}
          </section>
          {/* M35: the picture sits under the audio, so the two columns end closer together. */}
          <section className="panel" aria-labelledby="artwork">
            <h2 id="artwork">このトラックのジャケット画像</h2>
            <ImageField target="track" id={id} url={t.artworkUrl} approved={t.artworkApproved} hideLabel onChanged={reload} />
          </section>
        </div>
        <div className="stack">
          <Meta t={t} locked={locked} onSaved={reload} />
          <ChaptersPanel key={JSON.stringify(t.chapters)} t={t} locked={locked} onSaved={reload} />
          {t.products.some((p) => p.status === "published" || p.status === "delisted") || t.playbackBlocked ? <Playback t={t} onChanged={reload} /> : null}
        </div>
      </div>
    </>
  );
}

function Upload({ trackId, onDone }: { trackId: string; onDone: () => Promise<void> }) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [check, setCheck] = useState<MasterCheck | null>(null);
  const [preview, setPreview] = useState({ start: 0, seconds: 60 });
  const [phase, setPhase] = useState<{ label: string; pct: number } | null>(null);

  const choose = async (f: File) => {
    setFile(f);
    const c = await inspectMaster(f);
    setCheck(c);
    if (c.ok && c.seconds != null) setPreview({ start: Math.max(0, Math.min(60, c.seconds - 60)), seconds: Math.min(60, Math.max(30, c.seconds)) });
    else setPreview({ start: 0, seconds: 60 });
  };

  const start = async () => {
    if (!file || !check?.ok) return;
    try {
      setPhase({ label: "ファイルを確認中（ハッシュ計算）", pct: 0 });
      const sha256 = await sha256OfFile(file, (r) => setPhase({ label: "ファイルを確認中（ハッシュ計算）", pct: r }));
      const begin = await adm<{ assetId: string; upload: { url: string; headers: Record<string, string> } }>("POST", "assets/upload", {
        trackId, bytes: file.size, sha256, contentType: check.contentType,
      });
      await putSigned(begin.upload, file, (r) => setPhase({ label: "アップロード中", pct: r }));
      setPhase({ label: "保存を確認中", pct: 1 });
      await adm("POST", `assets/${begin.assetId}/complete`, { previewStartSec: preview.start, previewSeconds: preview.seconds });
      toast.ok("アップロードしました。検査・変換が始まります");
      setFile(null);
      setCheck(null);
      await onDone();
    } catch (e) {
      toast.fail(e);
    } finally {
      setPhase(null);
    }
  };

  return (
    <section className="panel" aria-labelledby="upload">
      <h2 id="upload">収録マスターをアップロード</h2>
      <div className={`drop${phase ? " busy" : ""}`}>
        <p className="sub">WAV（PCM）または FLAC、48kHz / 24bit / ステレオ。FLAC は音質が同じままサイズが約半分になり、アップロードが早く終わります。左右の入れ替え・モノラル化はしないでください。音量の自動調整は行いません。</p>
        <input ref={input} type="file" accept=".wav,.flac,audio/wav,audio/x-wav,audio/flac,audio/x-flac" className="visually-hidden" aria-label="WAV または FLAC ファイルを選ぶ" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void choose(f); }} />
        <button type="button" className="btn ghost small" disabled={phase != null} onClick={() => input.current?.click()}>ファイルを選ぶ</button>
        {file ? (
          <div style={{ display: "grid", gap: 10, width: "100%" }}>
            <div><b>{file.name}</b> <span className="sub">{fmtBytes(file.size)}{check?.ok ? `・${check.format.toUpperCase()}${check.seconds != null ? `・約 ${fmtDur(check.seconds * 1000)}` : ""}` : ""}</span></div>
            {check && !check.ok ? <p className="error" role="alert">{check.reason}</p> : null}
            {check?.ok ? (
              <div className="form">
                <div className="two">
                  <div className="field"><label htmlFor="pv-start">試聴の開始位置（秒）</label><input id="pv-start" className="input sm" type="number" min={0} max={check.seconds != null ? Math.max(0, check.seconds - 30) : undefined} value={preview.start} onChange={(e) => setPreview({ ...preview, start: Number(e.target.value) })} /></div>
                  <div className="field"><label htmlFor="pv-len">試聴の長さ（30〜90 秒）</label><input id="pv-len" className="input sm" type="number" min={30} max={90} value={preview.seconds} onChange={(e) => setPreview({ ...preview, seconds: Number(e.target.value) })} /></div>
                </div>
                <p className="hint">試聴は本編とは別のファイルとして切り出します（本編の URL は公開されません）。</p>
              </div>
            ) : null}
          </div>
        ) : null}
        {phase ? (
          <div style={{ width: "100%", display: "grid", gap: 6 }}>
            <span className="sub">{phase.label}… {Math.round(phase.pct * 100)}%</span>
            <div className="progress" role="progressbar" aria-label={phase.label} aria-valuenow={Math.round(phase.pct * 100)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${phase.pct * 100}%` }} /></div>
          </div>
        ) : null}
        {file && check?.ok ? <button type="button" className="btn" disabled={phase != null} onClick={() => void start()}>アップロードして変換</button> : null}
      </div>
      {toast.node}
    </section>
  );
}

function Version({ version, latest, assets, jobs, onChanged }: { version: number; latest: boolean; assets: AdminAsset[]; jobs: AdminJob[]; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const master = assets.find((a) => a.kind === "master");
  const outputs = assets.filter((a) => a.kind !== "master").sort((a) => (a.kind === "delivery" ? -1 : 1));
  const probe = jobs.find((j) => j.kind === "probe")?.result;
  return (
    <div className="version">
      <div className="version-head">
        <b>v{version}</b>
        {latest ? <Status s="ok" label="最新" /> : <Status s="draft" label="旧版" />}
        {master ? <span className="sub">マスター {fmtBytes(master.bytes)}・{fmtDate(master.createdAt)}</span> : null}
        {master ? <Status s={master.state} /> : null}
      </div>
      {probe?.loudness ? (
        <p className="sub">
          ラウドネス {probe.loudness.integratedLufs.toFixed(1)} LUFS・トゥルーピーク {probe.loudness.truePeakDbtp.toFixed(1)} dBTP（測定のみ。目安 −24〜−20 LUFS / −2 dBTP 以下）
        </p>
      ) : null}
      {probe?.warnings?.length ? <p className="note">{probe.warnings.map((w) => <span key={w} style={{ display: "block" }}>注意：{w}</span>)}</p> : null}
      <div className="jobs">
        {jobs.map((j) => (
          <div className="job" key={j.id}>
            <span>{JOB_LABEL[j.kind]}</span>
            <Status s={j.state} />
            <span className="sub err">{j.state === "failed" ? j.lastError : j.kind === "make_preview" ? `${String(j.params.startSec ?? 0)} 秒から ${String(j.params.seconds ?? 60)} 秒` : ""}</span>
            {j.state === "failed" ? <button type="button" className="btn ghost small" disabled={busy != null} onClick={() => run(j.id, async () => { await adm("POST", `jobs/${j.id}/retry`, {}); await onChanged(); }, "再実行を受け付けました")}>再実行</button> : <span />}
          </div>
        ))}
      </div>
      {outputs.map((a) => <Qc key={a.id} asset={a} recut={a.kind === "preview" ? jobs.find((j) => j.kind === "make_preview") : undefined} onChanged={onChanged} />)}
      {toast.node}
    </div>
  );
}

function Qc({ asset, recut, onChanged }: { asset: AdminAsset; recut: AdminJob | undefined; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [src, setSrc] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [cut, setCut] = useState({ start: Number(recut?.params.startSec ?? 0), seconds: Number(recut?.params.seconds ?? 60) });
  useEffect(() => setSrc(null), [asset.id, asset.qcAt]);
  const label = asset.kind === "delivery" ? "配信用（購入者が聴く本編）" : "試聴（ストアで公開）";
  const reviewed = asset.qcAt != null;
  const reviewForm = (
    <div className="form">
      <div className="field"><label htmlFor={`note-${asset.id}`}>メモ（差し戻し理由など）</label><input id={`note-${asset.id}`} className="input sm" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></div>
      <div className="btn-row">
        {asset.qcPassed ? null : <button type="button" className="btn small" disabled={busy != null || asset.state !== "ready" || src == null} onClick={() => run("pass", async () => { await adm("POST", `assets/${asset.id}/review`, { passed: true, ...(note ? { note } : {}) }); setNote(""); await onChanged(); }, "合格にしました")}>合格</button>}
        <button type="button" className="btn danger small" disabled={busy != null || asset.state !== "ready"} onClick={() => { if (asset.qcPassed && !window.confirm("合格を取り消して差し戻しますか？")) return; void run("fail", async () => { await adm("POST", `assets/${asset.id}/review`, { passed: false, ...(note ? { note } : {}) }); setNote(""); await onChanged(); }, "差し戻しました"); }}>差し戻し</button>
        {src == null && !asset.qcPassed ? <span className="hint">合格は聴いてから押せます。</span> : null}
      </div>
    </div>
  );
  return (
    <div className="qc" id={`qc-${asset.id}`}>
      <div className="qc-head">
        <b>{label}</b>
        <span className="btn-row">
          <span className="sub">{fmtDur(asset.durationMs)}・{asset.codec?.toUpperCase()} {asset.channels === 2 ? "ステレオ" : `${asset.channels}ch`}・{fmtBytes(asset.bytes)}</span>
          <Status s={asset.qcPassed ? "ok" : reviewed ? "ng" : "review"} label={asset.qcPassed ? "確認済み（合格）" : reviewed ? "差し戻し" : "確認待ち"} />
        </span>
      </div>
      {asset.kind === "preview" ? <p className="hint">{asset.bucket === "public" ? "公開中の試聴です。" : "合格にするまで公開されません。"}</p> : null}
      {asset.qcNote ? <p className="sub">メモ：{asset.qcNote}</p> : null}
      {src ? (
        <audio controls src={src} preload="metadata" />
      ) : (
        <button type="button" className="btn ghost small" disabled={busy != null || asset.state !== "ready"} onClick={() => run("listen", async () => setSrc((await adm<{ url: string }>("GET", `assets/${asset.id}/listen`)).url))}>
          聴いて確認する
        </button>
      )}
      {/* M33: a passed (and often public) file keeps 「差し戻し」 behind 「問題を報告する」. */}
      {asset.qcPassed ? (
        <details>
          <summary className="sub">問題を報告する（差し戻す）</summary>
          <div style={{ marginTop: 10 }}>{reviewForm}</div>
        </details>
      ) : (
        <>
          <p className="hint">左右の定位（L/R）、途切れ・ノイズ、冒頭と末尾を確認してください。聴いた記録は操作ログに残ります。</p>
          {reviewForm}
        </>
      )}
      {recut && recut.state !== "queued" && recut.state !== "processing" ? (
        <details>
          <summary className="sub">試聴の切り出し位置を変える</summary>
          <form className="form" style={{ marginTop: 10 }} onSubmit={(e) => { e.preventDefault(); void run("recut", async () => { await adm("POST", `jobs/${recut.id}/retry`, { startSec: cut.start, seconds: cut.seconds }); await onChanged(); }, "切り出し直しを受け付けました"); }}>
            <div className="two">
              <div className="field"><label htmlFor={`cs-${asset.id}`}>開始（秒）</label><input id={`cs-${asset.id}`} className="input sm" type="number" min={0} value={cut.start} onChange={(e) => setCut({ ...cut, start: Number(e.target.value) })} /></div>
              <div className="field"><label htmlFor={`cl-${asset.id}`}>長さ（30〜90 秒）</label><input id={`cl-${asset.id}`} className="input sm" type="number" min={30} max={90} value={cut.seconds} onChange={(e) => setCut({ ...cut, seconds: Number(e.target.value) })} /></div>
            </div>
            <p className="hint">切り出し直すと、今の試聴はすぐにストアから外れ、新しい試聴をもう一度聴いて確認する必要があります。</p>
            <button className="btn ghost small" disabled={busy != null}>切り出し直す</button>
          </form>
        </details>
      ) : null}
      {toast.node}
    </div>
  );
}

function Meta({ t, locked, onSaved }: { t: AdminTrack; locked: boolean; onSaved: () => Promise<void> }) {
  const onSale = t.products.some((p) => p.status === "published" || p.status === "delisted");
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [f, setF] = useState({ title: t.title, description: t.description ?? "", tags: t.tags.join("、") });
  useEffect(() => setF((cur) => ({ ...cur, title: t.title, description: t.description ?? "" })), [t.title, t.description]);
  const [fixing, setFixing] = useState(false);
  return (
    <section className="panel" aria-labelledby="meta">
      <h2 id="meta">トラック情報</h2>
      {locked ? (
        <p className="note">承認・公開済みの作品に入っているため、音源・内訳・タグは編集できません。{onSale ? "タイトルと説明文の誤字・表記ゆれだけは、下の「誤字・表記を直す」から販売を止めずに直せます。" : ""}</p>
      ) : null}
      {onSale ? <TextCorrection path={`tracks/${t.id}/correct`} title={t.title} description={t.description} onSaved={onSaved} onOpenChange={setFixing} /> : null}
      <form className="form" onSubmit={(e) => { e.preventDefault(); void run("meta", async () => { await adm("PATCH", `tracks/${t.id}`, { title: f.title, description: f.description || null, tags: f.tags.split(/[,、\s]+/).map((s) => s.trim()).filter(Boolean) }); await onSaved(); }, "保存しました"); }}>
        <fieldset disabled={locked || busy != null} style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 14 }}>
          {fixing ? null : <>
          <div className="field"><label htmlFor="tm-title">タイトル</label><input id="tm-title" className="input sm" required maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></div>
          <div className="field"><label htmlFor="tm-desc">説明</label><textarea id="tm-desc" className="input" maxLength={4000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
          </>}
          <div className="field"><label htmlFor="tm-tags">タグ（読点・カンマ区切り、10 個まで）</label><input id="tm-tags" className="input sm" value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} /></div>
          <div className="btn-row"><button className="btn ghost">保存</button></div>
        </fieldset>
      </form>
      {toast.node}
    </section>
  );
}

/**
 * Stopping playback for people who already bought the track (SPEC 7). Separate from delisting and
 * admin-only on the server; the form is hidden from other roles only for convenience.
 */
function Playback({ t, onChanged }: { t: AdminTrack; onChanged: () => Promise<void> }) {
  const me = useMe();
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [text, setText] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const isAdmin = hasRole(me, "admin");
  const done = async () => { setText(""); setConfirmed(false); await onChanged(); };
  return (
    <section className="panel" aria-labelledby="playback">
      <h2 id="playback">購入者の再生</h2>
      {t.playbackBlocked ? (
        <>
          <p className="note warn"><b>再生を停止しています。</b>購入済みの人もストリーミング・ダウンロードとも再生できません（ライブラリには「再生停止」と表示）。</p>
          <p className="sub">根拠：{t.playbackBlockedReason}</p>
        </>
      ) : (
        <p className="sub">購入済みの人は再生できます。販売停止をしても再生は止まりません。再生を止めるのは、法的・契約上の根拠がある場合だけです（管理者のみ）。</p>
      )}
      {!isAdmin ? <p className="hint">再生の停止・再開は管理者が行います。</p> : t.playbackBlocked ? (
        <form className="form" onSubmit={(e) => { e.preventDefault(); void run("unblock", async () => { await adm("POST", `tracks/${t.id}/playback-unblock`, { note: text }); await done(); }, "再生を再開しました"); }}>
          <div className="field">
            <label htmlFor="pb-note">再開する理由（操作ログに残ります）</label>
            <input id="pb-note" className="input sm" required minLength={3} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          <button className="btn ghost" disabled={busy != null || text.trim().length < 3}>再生を再開する</button>
        </form>
      ) : (
        <form className="form" onSubmit={(e) => { e.preventDefault(); void run("block", async () => { await adm("POST", `tracks/${t.id}/playback-block`, { basis: text }); await done(); }, "再生を停止しました"); }}>
          <div className="field">
            <label htmlFor="pb-basis">法的・契約上の根拠（10 文字以上、操作ログに残ります）</label>
            <textarea id="pb-basis" className="input sm" rows={3} required minLength={10} maxLength={1000} value={text} onChange={(e) => setText(e.target.value)} placeholder="例：権利者からの差止請求（2026-12-01 受領、法務確認済み）" />
          </div>
          <label className="confirm"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> 購入済みのすべての人が再生できなくなることを確認しました</label>
          <button className="btn danger" disabled={busy != null || text.trim().length < 10 || !confirmed}>購入者の再生を停止する</button>
        </form>
      )}
      {toast.node}
    </section>
  );
}
