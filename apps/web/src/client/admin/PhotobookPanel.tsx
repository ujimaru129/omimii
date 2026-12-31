"use client";
import {
  type AdminPhoto, type AdminPhotobook, type AdminPhotoRights, type AdminProductDetail,
  PHOTO_ALT_MAX, PHOTO_SCENES_MAX, PHOTO_CONTENT_TYPES, PHOTO_MASTER_MAX_BYTES, PHOTO_SAMPLES_MAX, type PhotoContentType, PHOTOS_MAX,
} from "@mimii/domain";
import { useEffect, useRef, useState } from "react";
import { putSigned, sha256OfFile } from "./upload";
import { Ja } from "../Ja";
import { adm, fmtBytes, fmtDate, fmtDur, Help, hasRole, Loading, Status, useAction, useAdmin, useMe, useToast } from "./ui";

const toLocalInput = (iso: string | null) => (iso ? new Date(new Date(iso).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) : "");
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

/**
 * PREMIUM photobook editor (ADR-0018). Photos are private: reviewers see them through short-lived
 * signed URLs; only photos picked as samples are copied to the public bucket. The server decides every
 * rule (freeze, review, limits, roles); hidden buttons here are a convenience, not authorization.
 */
export function PhotobookPanel({ p, onProductChanged }: { p: AdminProductDetail; onProductChanged: () => Promise<void> }) {
  const { data: book, error, reload } = useAdmin<AdminPhotobook>(`products/${p.id}/photobook`, (b) => b.photos.some((x) => x.state === "queued" || x.state === "processing"));
  const refresh = async () => { await Promise.all([reload(), onProductChanged()]); };
  if (!book) return <section className="panel" aria-labelledby="photos"><h2 id="photos">写真集</h2><Loading error={error} /></section>;
  return (
    <>
      <Photos book={book} productId={p.id} refresh={refresh} />
      {p.kind === "premium" ? <Scenes book={book} p={p} refresh={reload} /> : null}
      <Rights book={book} productId={p.id} refresh={refresh} />
    </>
  );
}

function Photos({ book, productId, refresh }: { book: AdminPhotobook; productId: string; refresh: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const input = useRef<HTMLInputElement>(null);
  const [phase, setPhase] = useState<{ label: string; pct: number } | null>(null);
  const [order, setOrder] = useState<string[]>(book.photos.map((x) => x.id));
  const serverOrder = book.photos.map((x) => x.id).join();
  useEffect(() => setOrder(serverOrder ? serverOrder.split(",") : []), [serverOrder]);
  const byId = new Map(book.photos.map((x) => [x.id, x]));
  const dirty = order.join() !== serverOrder;
  const samples = book.photos.filter((x) => x.sampleUrl).length;

  const upload = async (files: File[]) => {
    const room = PHOTOS_MAX - book.photos.length;
    const bad = files.find((f) => !(f.type in PHOTO_CONTENT_TYPES) || f.size > PHOTO_MASTER_MAX_BYTES || f.size === 0);
    if (bad) { toast.warn(`「${bad.name}」は JPEG / PNG / WebP・${fmtBytes(PHOTO_MASTER_MAX_BYTES)} までの画像ではありません。`); return; }
    if (files.length > room) { toast.warn(`写真は ${PHOTOS_MAX} 枚までです（あと ${room} 枚）。`); return; }
    let done = 0;
    try {
      for (const [i, file] of files.entries()) {
        const step = `${i + 1}/${files.length} 枚目`;
        setPhase({ label: `${step}：確認中`, pct: 0 });
        const sha256 = await sha256OfFile(file, (r) => setPhase({ label: `${step}：確認中`, pct: r }));
        const begin = await adm<{ photoId: string; upload: { url: string; headers: Record<string, string> } }>("POST", "photos/upload", {
          productId, bytes: file.size, sha256, contentType: file.type as PhotoContentType,
        });
        await putSigned(begin.upload, file, (r) => setPhase({ label: `${step}：アップロード中`, pct: r }));
        await adm("POST", `photos/${begin.photoId}/complete`, {});
        done += 1;
      }
      toast.ok(`${done} 枚をアップロードしました。変換後に審査してください`);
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
    <section className="panel" aria-labelledby="photos">
      <div className="panel-head">
        <h2 id="photos">写真集（{book.photos.length}枚）</h2>
        <span className="sub">見本 {samples}/{PHOTO_SAMPLES_MAX}</span>
      </div>
      <Help lead="契約で使用が認められた写真だけを登録します。">
        露出の多い写真はアプリ審査の前に別途確認します。位置情報などの撮影データは変換時に取り除かれ、購入者には変換後の画像だけを届けます。
      </Help>
      {book.locked ? (
        <p className="note">{book.readOnly ? "公開済みの写真集は写真の追加・削除・並べ替えができません。説明文の修正と掲載停止（管理者）だけができます。" : "注文があるか、承認済みのため写真の構成は確定しています。"}</p>
      ) : (
        <div className={`drop${phase ? " busy" : ""}`}>
          <p className="sub">JPEG / PNG / WebP、1 枚 {fmtBytes(PHOTO_MASTER_MAX_BYTES)} まで・最大 {PHOTOS_MAX} 枚。縦長 2:3・2000×3000px 以上を推奨します（見る用に長辺 3000px まで縮めます。小さい画像は拡大しません。作品ページの見本とライブラリは 2:3 の枠で表示します）。見開きの写真は横長 4:3〜3:2 の 1 枚（4000×3000・4500×3000 など、高さをページと同じに）で登録し、「見開き」に印を付けてください（縦向きの画面では左右 2 ページに分けて表示します。4:3 より横長だと、2:3 のページにそろえるため左右の端を少し切ります。横向きでは全体を表示します）。</p>
          <p className="sub">HDR で仕上げた写真は、ゲインマップ付きの JPEG で登録してください。HDR に対応した画面（iPhone・Android・Chrome など）では、明るいところを HDR のまま表示します（実機での確認はこれからです）。Lightroom・Lightroom Classic・Camera Raw なら、書き出しの形式を JPEG にして「HDR 出力」と「互換性を最大化」をオンにします。AVIF・JPEG XL・HEIC の HDR は登録できません。HDR に対応していない画面では、ふつうの写真として表示されます。一覧の小さな画像はいつもふつうの写真です。</p>
          <input
            ref={input} type="file" multiple accept="image/jpeg,image/png,image/webp" className="visually-hidden" aria-label="写真を選ぶ（複数可）"
            onChange={(e) => { const fs = [...(e.target.files ?? [])]; e.target.value = ""; if (fs.length) void upload(fs); }}
          />
          <button type="button" className="btn ghost small" disabled={phase != null || busy != null} onClick={() => input.current?.click()}>写真を選ぶ</button>
          {phase ? (
            <div style={{ display: "grid", gap: 6, width: "100%" }}>
              <span className="sub" aria-live="polite">{phase.label}</span>
              <div className="progress" role="progressbar" aria-label={phase.label} aria-valuenow={Math.round(phase.pct * 100)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${phase.pct * 100}%` }} /></div>
            </div>
          ) : null}
        </div>
      )}

      {book.photos.length === 0 ? <p className="empty">まだ写真がありません。</p> : (
        <ol className="photos" aria-label="掲載順">
          {order.map((id, i) => {
            const ph = byId.get(id);
            return ph ? (
              <PhotoRow
                key={id} ph={ph} index={i} total={order.length} book={book} samples={samples} refresh={refresh}
                onMove={book.locked ? null : (d) => move(i, d)}
              />
            ) : null;
          })}
        </ol>
      )}
      {!book.locked && book.photos.length > 1 ? (
        <div className="btn-row">
          <button
            type="button" className="btn" disabled={!dirty || busy != null}
            onClick={() => run("order", async () => { await adm("PUT", `products/${productId}/photos/order`, { expectedVersion: book.version, photoIds: order }); await refresh(); }, "並び順を保存しました")}
          >
            並び順を保存
          </button>
          {dirty ? <span className="hint">保存すると、承認はやり直しになります。</span> : null}
        </div>
      ) : null}
      {toast.node}
    </section>
  );
}

function PhotoRow({ ph, index, total, book, samples, refresh, onMove }: {
  ph: AdminPhoto; index: number; total: number; book: AdminPhotobook; samples: number; refresh: () => Promise<void>; onMove: ((d: -1 | 1) => void) | null;
}) {
  const me = useMe();
  const isAdmin = me.roles.includes("admin");
  const canEdit = hasRole(me, "editor");
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [alt, setAlt] = useState(ph.altText ?? "");
  useEffect(() => setAlt(ph.altText ?? ""), [ph.altText]);
  const [note, setNote] = useState("");
  const [basis, setBasis] = useState("");
  const [blockOpen, setBlockOpen] = useState(false);
  const name = `${index + 1}枚目`;
  const post = (key: string, path: string, body: unknown, ok: string) => run(key, async () => { await adm("POST", path, body); await refresh(); }, ok);
  const working = ph.state === "queued" || ph.state === "processing" || ph.state === "uploading";

  return (
    <li className={ph.blocked ? "blocked" : undefined}>
      <div className="photo-thumb">
        {ph.viewUrl && ph.thumbUrl ? (
          <a href={ph.viewUrl} target="_blank" rel="noreferrer" aria-label={`${name}を大きく表示（新しいタブ）`}>
            <img className="thumb" src={ph.thumbUrl} alt={ph.altText ?? `${name}（説明未入力）`} />
          </a>
        ) : <div className="thumb" aria-hidden="true" />}
        <span className="n">{index + 1}</span>
      </div>
      <div className="photo-body">
        <div className="btn-row">
          <Status s={ph.state} />
          {ph.state === "ready" ? <Status s={ph.approved ? "ok" : "review"} label={ph.approved ? "審査済み" : "未審査"} /> : null}
          {ph.sampleUrl ? <Status s="published" label="見本（公開）" /> : null}
          {ph.blocked ? <Status s="ng" label="掲載停止" /> : null}
          {ph.spread ? <Status s="published" label="見開き" /> : null}
          <span className="sub">{ph.width && ph.height ? `${ph.width}×${ph.height}・` : ""}{fmtBytes(ph.masterBytes)}</span>
        </div>
        {ph.lastError ? <p className="error">変換に失敗しました：{ph.lastError}</p> : null}
        {ph.reviewNote && !ph.approved ? <p className="sub">差し戻し理由：{ph.reviewNote}</p> : null}
        {ph.blocked && ph.blockedReason ? <p className="sub">停止理由：{ph.blockedReason}</p> : null}

        <form className="photo-alt" onSubmit={(e) => { e.preventDefault(); void run("alt", async () => { await adm("PUT", `photos/${ph.id}/alt`, { altText: alt }); await refresh(); }, "説明文を保存しました"); }}>
          <label htmlFor={`alt-${ph.id}`}>{name}の説明（読み上げ用・必須）</label>
          <div className="btn-row">
            <input id={`alt-${ph.id}`} className="input sm" maxLength={PHOTO_ALT_MAX} required value={alt} disabled={!canEdit} onChange={(e) => setAlt(e.target.value)} placeholder="例：窓辺で本を読む横顔" />
            <button className="btn ghost small" disabled={!canEdit || busy != null || alt.trim() === (ph.altText ?? "") || alt.trim() === ""}>保存</button>
          </div>
        </form>

        <div className="btn-row">
          {onMove ? (
            <>
              <button type="button" className="icon-btn" aria-label={`${name}を前へ`} onClick={() => onMove(-1)} disabled={index === 0}>↑</button>
              <button type="button" className="icon-btn" aria-label={`${name}を後ろへ`} onClick={() => onMove(1)} disabled={index === total - 1}>↓</button>
            </>
          ) : null}
          {ph.state === "ready" && !book.readOnly && !ph.blocked && canEdit ? (
            ph.approved ? (
              <>
                <button
                  type="button" className="btn ghost small" disabled={busy != null || (!ph.sampleUrl && samples >= PHOTO_SAMPLES_MAX)}
                  onClick={() => post("sample", `photos/${ph.id}/sample`, { sample: !ph.sampleUrl }, ph.sampleUrl ? "見本から外しました" : "見本にしました（作品ページに表示されます）")}
                >
                  {ph.sampleUrl ? "見本から外す" : "見本にする"}
                </button>
                <button type="button" className="btn danger small" disabled={busy != null} onClick={() => post("unapprove", `photos/${ph.id}/review`, { approved: false, note: "承認を取り消し" }, "承認を取り消しました")}>承認を取り消す</button>
              </>
            ) : (
              <button type="button" className="btn small" disabled={busy != null || !ph.altText} onClick={() => post("approve", `photos/${ph.id}/review`, { approved: true }, "承認しました")}>
                {ph.altText ? "審査して承認" : "説明を入れてから承認"}
              </button>
            )
          ) : null}
          {/* ADR-0043: a landscape photo can be a two-page spread (split into halves on upright screens) */}
          {ph.state === "ready" && canEdit && !book.locked && ph.width && ph.height && (ph.spread || ph.width > ph.height) ? (
            <label className="check-inline">
              <input
                type="checkbox" checked={ph.spread} disabled={busy != null}
                onChange={(e) => { const spread = e.currentTarget.checked; void run("spread", async () => { await adm("PUT", `photos/${ph.id}/spread`, { spread }); await refresh(); }, spread ? "見開きにしました（縦向きの画面では左右 2 ページに分けて表示します）" : "見開きをやめました"); }}
              />
              見開き
            </label>
          ) : null}
          {/* Two 2:3 pages make 4:3. Wider spreads (up to a camera's 3:2) have their upright halves cut to 2:3
              (spreadHalfFraction, ADR-0043 §2a); narrower ones make each half taller than the other pages,
              and much wider ones lose a lot at the edges. */}
          {ph.spread && ph.width && ph.height && (ph.width / ph.height < (4 / 3) * 0.97 || ph.width / ph.height > 1.5 * 1.03) ? (
            <p className="note warn">見開きは 4:3〜3:2（例：4000×3000、4500×3000）にしてください。この写真（{ph.width}×{ph.height}）では、{ph.width / ph.height < 4 / 3 ? "縦向きの画面で左右のページがほかのページより縦長になります" : "縦向きの画面で左右の端が大きく切れます"}。</p>
          ) : null}
          {ph.state === "failed" && canEdit && !book.locked ? <button type="button" className="btn ghost small" disabled={busy != null} onClick={() => post("retry", `photos/${ph.id}/retry`, {}, "再処理を受け付けました")}>再処理</button> : null}
          {!book.locked && canEdit && !working ? (
            <button
              type="button" className="btn danger small" disabled={busy != null}
              onClick={() => { if (window.confirm(`${name}を削除しますか？（元に戻せません）`)) void run("delete", async () => { await adm("DELETE", `photos/${ph.id}`); await refresh(); }, "削除しました"); }}
            >
              削除
            </button>
          ) : null}
          {isAdmin && ph.state === "ready" ? (
            ph.blocked ? null : <button type="button" className="btn danger small" aria-expanded={blockOpen} onClick={() => setBlockOpen(!blockOpen)}>掲載停止…</button>
          ) : null}
        </div>

        {ph.state === "ready" && !ph.approved && !book.readOnly && !ph.blocked && canEdit ? (
          <form className="btn-row" onSubmit={(e) => { e.preventDefault(); void post("reject", `photos/${ph.id}/review`, { approved: false, note }, "差し戻しました").then(() => setNote("")); }}>
            <label className="visually-hidden" htmlFor={`rej-${ph.id}`}>{name}の差し戻し理由</label>
            <input id={`rej-${ph.id}`} className="input sm" style={{ flex: "1 1 200px" }} placeholder="差し戻し理由（3 文字以上）" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="btn danger small" disabled={busy != null || note.trim().length < 3}>差し戻す</button>
          </form>
        ) : null}

        {isAdmin && blockOpen && !ph.blocked ? (
          <form className="form" onSubmit={(e) => { e.preventDefault(); void post("block", `photos/${ph.id}/block`, { basis }, "掲載を停止しました（購入者にも表示されません）").then(() => setBlockOpen(false)); }}>
            <div className="field">
              <label htmlFor={`blk-${ph.id}`}>根拠（権利者からの申し出・契約条項など、10 文字以上。操作ログに残ります）</label>
              <textarea id={`blk-${ph.id}`} className="input" minLength={10} maxLength={1000} required value={basis} onChange={(e) => setBasis(e.target.value)} />
            </div>
            <p className="hint">購入済みの人にも表示しなくなります（「掲載を終了した写真」と表示）。見本からも外れます。</p>
            <button className="btn danger small" disabled={busy != null || basis.trim().length < 10}>{name}の掲載を停止する</button>
          </form>
        ) : null}
        {isAdmin && ph.blocked ? (
          <form className="btn-row" onSubmit={(e) => { e.preventDefault(); void post("unblock", `photos/${ph.id}/unblock`, { note }, "掲載を再開しました").then(() => setNote("")); }}>
            <label className="visually-hidden" htmlFor={`unb-${ph.id}`}>{name}の再開理由</label>
            <input id={`unb-${ph.id}`} className="input sm" style={{ flex: "1 1 200px" }} placeholder="再開の理由（3 文字以上）" maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
            <button className="btn ghost small" disabled={busy != null || note.trim().length < 3}>掲載を再開</button>
          </form>
        ) : null}
      </div>
      {toast.node}
    </li>
  );
}

// ------------------------------------------------------------------------------ scene photos
/** 「2:30」「1:02:30」 (and full-width digits / colon typed with a Japanese keyboard) → ms; null if not a time. */
function parseClock(v: string): number | null {
  const t = v.trim().replace(/[\uFF10-\uFF19\uFF1A]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  const m = /^(?:(\d{1,2}):)?(\d{1,3}):([0-5]\d)$/.exec(t);
  if (!m) return null;
  return ((Number(m[1] ?? 0) * 60 + Number(m[2])) * 60 + Number(m[3])) * 1000;
}

type SceneRow = { key: number; time: string; photoId: string | null };
let sceneKey = 0;
const toRows = (scenes: AdminPhotobook["scenes"], trackId: string): SceneRow[] =>
  scenes.filter((s) => s.trackId === trackId).sort((a, b) => a.startMs - b.startMs).map((s) => ({ key: ++sceneKey, time: fmtDur(s.startMs), photoId: s.photoId }));

/**
 * 写真集＋ボイス (ADR-0045): per voice track, "from this time show this photo" while the buyer listens.
 * How the photos are shown, not what was sold: editable after release and while the photo set is fixed.
 * The server checks the role, the times and the photos; the checks here only give earlier, clearer messages.
 */
function Scenes({ book, p, refresh }: { book: AdminPhotobook; p: AdminProductDetail; refresh: () => Promise<void> }) {
  const photos = book.photos.filter((x) => x.state === "ready");
  return (
    <section className="panel" aria-labelledby="scenes">
      <div className="panel-head"><h2 id="scenes">シーンの写真</h2></div>
      <p className="sub">再生中、この時刻からこの写真に切り替わります。最初のシーンより前は表紙が出ます。販売後も変えられます。</p>
      {p.tracks.length === 0 ? <p className="empty">収録内容にトラックを入れると設定できます。</p>
        : photos.length === 0 ? <p className="empty">変換が終わった写真がまだありません。写真を登録すると設定できます。</p>
        : p.tracks.map((t, i) => <TrackScenes key={t.id} n={i + 1} track={t} book={book} photos={photos} productId={p.id} refresh={refresh} />)}
    </section>
  );
}

function TrackScenes({ n, track, book, photos, productId, refresh }: {
  n: number; track: AdminProductDetail["tracks"][number]; book: AdminPhotobook; photos: AdminPhoto[]; productId: string; refresh: () => Promise<void>;
}) {
  const me = useMe();
  const canEdit = hasRole(me, "editor");
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const server = book.scenes.filter((s) => s.trackId === track.id).map((s) => `${s.startMs}@${s.photoId}`).sort().join();
  const [rows, setRows] = useState<SceneRow[]>(() => toRows(book.scenes, track.id));
  const [open, setOpen] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // A new answer from the server (after saving, or someone else's change) replaces the rows; the same
  // answer again (the panel polls while photos are converting) does not.
  const scenesRef = useRef(book.scenes);
  scenesRef.current = book.scenes;
  useEffect(() => { setRows(toRows(scenesRef.current, track.id)); setProblem(null); }, [server, track.id]);
  const order = new Map(book.photos.map((x, i) => [x.id, i + 1]));
  const byId = new Map(photos.map((x) => [x.id, x]));
  const current = rows.map((r) => `${parseClock(r.time) ?? r.time}@${r.photoId ?? ""}`).sort().join();
  const dirty = current !== server;
  const duration = track.durationMs;
  const label = `${n}. ${track.title}`;

  const add = () => {
    const last = rows.at(-1);
    const lastMs = last ? parseClock(last.time) : null;
    const nextMs = lastMs == null ? (last ? null : 0) : lastMs + 30_000;
    const lastIdx = last?.photoId ? photos.findIndex((x) => x.id === last.photoId) : -1;
    const photo = photos[lastIdx + 1] ?? photos[0];
    const key = ++sceneKey;
    setRows([...rows, { key, time: nextMs != null && (duration == null || nextMs < duration) ? fmtDur(nextMs) : "", photoId: photo?.id ?? null }]);
    setOpen(null);
    setProblem(null);
  };
  const change = (key: number, patch: Partial<SceneRow>) => { setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r))); setProblem(null); };

  const save = () => {
    const parsed = rows.map((r, i) => ({ r, i, ms: parseClock(r.time) }));
    const bad = parsed.find((x) => x.ms == null);
    if (bad) return setProblem(`${bad.i + 1}行目の開始時刻を「分:秒」で入れてください（例：2:30）。`);
    const noPhoto = parsed.find((x) => !x.r.photoId);
    if (noPhoto) return setProblem(`${noPhoto.i + 1}行目の写真を選んでください。`);
    const late = duration == null ? undefined : parsed.find((x) => (x.ms ?? 0) >= duration);
    if (late) return setProblem(`${late.i + 1}行目の開始時刻がトラックの長さ（${fmtDur(duration)}）を過ぎています。`);
    const dup = parsed.find((x, i) => parsed.findIndex((y) => y.ms === x.ms) !== i);
    if (dup) return setProblem(`開始時刻 ${fmtDur(dup.ms)} のシーンが 2 つあります。時刻を変えてください。`);
    const sorted = [...parsed].sort((a, b) => (a.ms ?? 0) - (b.ms ?? 0));
    setRows(sorted.map((x) => ({ ...x.r, time: fmtDur(x.ms) })));
    setOpen(null);
    void run("scenes", async () => {
      await adm("PUT", `products/${productId}/tracks/${track.id}/scenes`, { scenes: sorted.map((x) => ({ startMs: x.ms, photoId: x.r.photoId })) });
      await refresh();
    }, sorted.length ? `「${track.title}」のシーンを保存しました（${sorted.length}個）` : `「${track.title}」のシーンをなくしました（表紙だけを表示します）`);
  };

  return (
    <div className="scene-track">
      <h3 className="scene-track-head"><Ja>{label}</Ja> <span className="sub">{fmtDur(duration)}</span></h3>
      {duration == null ? <p className="hint">音声の変換が終わると設定できます（長さがまだ分かりません）。</p> : null}
      {rows.length === 0 ? <p className="hint">シーンはありません。再生中は表紙を表示します。</p> : (
        <ol className="scene-rows" aria-label={`${track.title}のシーン`}>
          {rows.map((r, i) => {
            const ph = r.photoId ? byId.get(r.photoId) : undefined;
            const no = r.photoId ? order.get(r.photoId) : undefined;
            const name = `${i + 1}行目`;
            const ms = parseClock(r.time);
            const invalid = r.time !== "" && (ms == null || (duration != null && ms >= duration));
            return (
              <li key={r.key} className="scene-row">
                <label className="visually-hidden" htmlFor={`sc-${r.key}`}>{`${name}の開始時刻（分:秒）`}</label>
                <input
                  id={`sc-${r.key}`} className="input sm scene-time" inputMode="text" autoComplete="off" placeholder="0:00" maxLength={8}
                  value={r.time} disabled={!canEdit || busy != null} aria-invalid={invalid || undefined}
                  onChange={(e) => change(r.key, { time: e.target.value })}
                />
                <button
                  type="button" className="scene-pick" aria-expanded={open === r.key} aria-controls={`scg-${r.key}`} disabled={!canEdit || busy != null}
                  aria-label={`${name}の写真：${no ? `${no}枚目${ph?.altText ? `（${ph.altText}）` : ""}` : "未選択"}。選び直す`}
                  onClick={() => setOpen(open === r.key ? null : r.key)}
                >
                  {ph?.thumbUrl ? <img src={ph.thumbUrl} alt="" /> : <span className="scene-ph" aria-hidden="true" />}
                  <span>{no ? `${no}枚目` : "写真を選ぶ"}</span>
                  {ph?.blocked ? <Status s="ng" label="掲載停止" /> : ph && !ph.approved ? <Status s="review" label="未審査" /> : null}
                </button>
                <button type="button" className="btn danger small" disabled={!canEdit || busy != null} aria-label={`${name}（${r.time || "時刻なし"}）を削除`} onClick={() => { setRows(rows.filter((x) => x.key !== r.key)); setProblem(null); }}>削除</button>
                {open === r.key ? (
                  <div className="scene-grid" id={`scg-${r.key}`} role="radiogroup" aria-label={`${name}の写真`}>
                    {photos.map((x) => {
                      const k = order.get(x.id) ?? 0;
                      return (
                        <button
                          key={x.id} type="button" role="radio" aria-checked={x.id === r.photoId} className={x.blocked ? "off" : undefined}
                          aria-label={`${k}枚目${x.altText ? `：${x.altText}` : ""}${x.blocked ? "（掲載停止中）" : !x.approved ? "（未審査）" : ""}`}
                          onClick={() => { change(r.key, { photoId: x.id }); setOpen(null); }}
                        >
                          {x.thumbUrl ? <img src={x.thumbUrl} alt="" loading="lazy" /> : null}
                          <span className="n" aria-hidden="true">{k}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
      {problem ? <p className="error" role="alert">{problem}</p> : null}
      {canEdit ? (
        <div className="btn-row">
          <button type="button" className="btn ghost small" disabled={busy != null || duration == null || rows.length >= PHOTO_SCENES_MAX} onClick={add}>＋ シーンを追加</button>
          <button type="button" className="btn small" disabled={busy != null || !dirty || duration == null} onClick={save}>保存</button>
          {dirty ? <span className="hint">保存すると時刻の順に並びます。</span> : null}
        </div>
      ) : null}
      {toast.node}
    </div>
  );
}

const emptyRights = () => ({ id: null as string | null, holder: "", termsRef: "", startsAt: toLocalInput(new Date().toISOString()), endsAt: "", continuingAccess: false });

function Rights({ book, productId, refresh }: { book: AdminPhotobook; productId: string; refresh: () => Promise<void> }) {
  const me = useMe();
  const isAdmin = me.roles.includes("admin");
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [f, setF] = useState(emptyRights);
  const edit = (r: AdminPhotoRights) => setF({ id: r.id, holder: r.holder, termsRef: r.termsRef, startsAt: toLocalInput(r.startsAt), endsAt: toLocalInput(r.endsAt), continuingAccess: r.continuingAccess });
  return (
    <section className="panel" aria-labelledby="photo-rights">
      <div className="panel-head">
        <h2 id="photo-rights">写真の権利</h2>
        <Status s={book.rightsActive ? "ok" : "ng"} label={book.rightsActive ? "有効な許諾あり" : "有効な許諾なし（販売できません）"} />
      </div>
      <Help lead="写真の使用許諾（撮影者・事務所など）は音声の契約とは別に登録します。">
        有効な許諾がないと新規販売は止まります（購入済みの人の閲覧は自動では止めません）。契約で終了後の閲覧が認められていない場合は、管理者が写真ごとに掲載停止します。AI 学習への利用は常に禁止です。
      </Help>
      {book.rights === null ? <p className="note">許諾の詳細は管理者・経理だけが見られます。</p> : book.rights.length === 0 ? <p className="empty">まだ登録されていません。</p> : (
        <table className="t">
          <thead><tr><th>権利者</th><th>契約書の参照</th><th>期間</th><th>終了後</th><th>状態</th>{isAdmin ? <th /> : null}</tr></thead>
          <tbody>
            {book.rights.map((r) => (
              <tr key={r.id}>
                <td>{r.holder}</td>
                <td className="mono">{r.termsRef}</td>
                <td className="sub">{fmtDate(r.startsAt)} 〜 {r.endsAt ? fmtDate(r.endsAt) : "期限なし"}</td>
                <td className="sub">{r.continuingAccess ? "購入者の閲覧継続可" : "閲覧継続不可（要掲載停止）"}</td>
                <td><Status s={r.active ? "ok" : "draft"} label={r.active ? "有効" : "期間外"} /></td>
                {isAdmin ? <td className="num"><button type="button" className="btn ghost small" onClick={() => edit(r)}>編集</button></td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {isAdmin ? (
        <form
          className="form"
          onSubmit={(e) => {
            e.preventDefault();
            void run("rights", async () => {
              await adm("POST", `products/${productId}/photo-rights`, {
                id: f.id, holder: f.holder, termsRef: f.termsRef, startsAt: fromLocalInput(f.startsAt), endsAt: fromLocalInput(f.endsAt), continuingAccess: f.continuingAccess,
              });
              setF(emptyRights());
              await refresh();
            }, "写真の権利を保存しました");
          }}
        >
          <h3 className="sub" style={{ margin: 0 }}>{f.id ? "許諾を編集" : "許諾を追加"}（管理者）</h3>
          <div className="two">
            <div className="field"><label htmlFor="pr-holder">権利者</label><input id="pr-holder" className="input sm" required maxLength={100} value={f.holder} onChange={(e) => setF({ ...f, holder: e.target.value })} /></div>
            <div className="field"><label htmlFor="pr-terms">契約書の参照（番号など）</label><input id="pr-terms" className="input sm" required maxLength={200} value={f.termsRef} onChange={(e) => setF({ ...f, termsRef: e.target.value })} /></div>
          </div>
          <div className="two">
            <div className="field"><label htmlFor="pr-start">開始</label><input id="pr-start" className="input sm" type="datetime-local" required value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></div>
            <div className="field"><label htmlFor="pr-end">終了（空欄＝期限なし）</label><input id="pr-end" className="input sm" type="datetime-local" value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} /></div>
          </div>
          <label className="toggle"><input type="checkbox" checked={f.continuingAccess} onChange={(e) => setF({ ...f, continuingAccess: e.target.checked })} />契約終了後も購入済みの人の閲覧を認める（契約書の条項どおりに）</label>
          <div className="btn-row">
            <button className="btn ghost" disabled={busy != null}>{f.id ? "保存" : "許諾を追加"}</button>
            {f.id ? <button type="button" className="btn ghost small" onClick={() => setF(emptyRights())}>やめる</button> : null}
          </div>
        </form>
      ) : null}
      {toast.node}
    </section>
  );
}
