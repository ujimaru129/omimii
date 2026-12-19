"use client";
import { buildZip, type DownloadFile, type FileDownloadRequest, type FileDownloadResponse, type FileProductSummary, type ProductFiles, REFUND_FILE_NOTE } from "@mimii/domain";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError, errorText } from "./api";
import { useAuth } from "./auth";
import { usePreparingPoll } from "./poll";
import { Ja } from "./Ja";
import { LoginPrompt } from "./ui";

const fmtLen = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;
const fmtSize = (n: number | null) => (n == null ? "" : n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

function downloadText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 429) return "短い時間にたくさん保存しています。少し時間をおいてからもう一度お試しください。";
    if (e.status === 403) return "このファイルはいま保存できません（返金・配信終了など）。ページを読み込み直してください。";
    if (e.reason === "not_ready") return "写真を準備しています。数秒後にもう一度お試しください。";
  }
  return errorText(e);
}

/**
 * Buyer's file downloads for one product (ADR-0023, FEATURE_FILE_DOWNLOAD; Web only). The API
 * decides access (owned tracks, the photobook) and whether the rights holder allowed downloads.
 * Each file comes from a short-lived attachment ticket on the media Worker: voice as the delivery
 * AAC, photos as the buyer's own copies with the purchase code marked in. "All photos" fetches the
 * buyer's copies with the ticket in a header and writes a ZIP here, in the browser.
 */
export function FileDownloads({ id }: { id: string }) {
  const { ready, signedIn } = useAuth();
  const [data, setData] = useState<ProductFiles | null>(null);
  const [error, setError] = useState<{ text: string; denied: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; warn: boolean } | null>(null);
  const [zip, setZip] = useState<{ done: number; total: number } | null>(null);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  const refresh = useCallback(async () => {
    try {
      const d = await api<ProductFiles>("GET", `/v1/products/${id}/files`);
      if (live.current) { setData(d); setError(null); }
    } catch (e) {
      if (!live.current) return;
      const denied = e instanceof ApiError && (e.status === 403 || e.status === 404);
      setError({ text: denied ? "この作品のファイルは、購入した方だけが保存できます。" : errorText(e), denied });
      setData(null);
    }
  }, [id]);
  useEffect(() => { if (ready && signedIn) void refresh(); }, [ready, signedIn, refresh]);
  // The buyer's marked photo copies are made right after the purchase: look again in a few seconds.
  usePreparingPoll(data?.photos.allowed === true && data.photos.status === "preparing", data, refresh);

  const tickets = (req: FileDownloadRequest) => api<FileDownloadResponse>("POST", `/v1/products/${id}/files/download`, req);

  /** The Worker answers with Content-Disposition: attachment, so the page stays where it is. */
  const saveOne = async (key: string, req: FileDownloadRequest) => {
    setBusy(key);
    setMessage(null);
    try {
      const r = await tickets(req);
      const f = r.files[0];
      if (!f) throw new Error("no file");
      const a = document.createElement("a");
      a.href = f.url;
      a.rel = "noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setMessage({ text: `「${f.name}」の保存を始めました。`, warn: false });
    } catch (e) {
      setMessage({ text: downloadText(e), warn: true });
    } finally {
      setBusy(null);
    }
  };

  const saveZip = async () => {
    if (!data) return;
    setBusy("zip");
    setMessage(null);
    try {
      const r = await tickets({ kind: "photos" });
      setZip({ done: 0, total: r.files.length });
      const entries: Array<{ name: string; data: Uint8Array }> = [];
      for (const f of r.files) {
        entries.push({ name: f.name, data: await fetchFile(f) });
        setZip({ done: entries.length, total: r.files.length });
      }
      const blob = new Blob(buildZip(entries) as BlobPart[], { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = data.photos.zipName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      setMessage({ text: `写真${entries.length}枚を「${data.photos.zipName}」として保存しました。`, warn: false });
    } catch (e) {
      setMessage({ text: downloadText(e), warn: true });
    } finally {
      setBusy(null);
      setZip(null);
    }
  };

  if (!ready) return <main className="wrap"><p className="sub">読み込み中…</p></main>;
  if (!signedIn) {
    return (
      <main className="wrap narrow proc" style={{ paddingTop: 48 }}>
        <h1 className="page-title">ファイルの保存</h1>
        <LoginPrompt next={`/library/files/${id}`} reason="ファイルは、作品を購入したアカウントでログインすると保存できます。" />
      </main>
    );
  }
  if (error) {
    return (
      <main className="wrap files-page">
        <h1>ファイルの保存</h1>
        <p className={error.denied ? "sub" : "note warn"} role="alert">{error.text}</p>
        <div className="cta"><a className="btn ghost" href="/library">ライブラリへ</a></div>
      </main>
    );
  }
  if (!data) return <main className="wrap"><p className="sub" aria-live="polite">読み込み中…</p></main>;
  const photosReady = data.photos.status === "ready";
  const photoCount = data.photos.items.filter((p) => p.available).length;
  return (
    // W49: one rhythm (16px inside, 32px before each block) and one width (760px) for the note and the lists
    <main className="wrap files-page" style={{ paddingTop: 16 }}>
      {/* W46: the way back to the library, in the same place as on the photobook page */}
      <div className="page-head">
        <a href="/library" className="back-link">‹ ライブラリ</a>
        <p className="sub"><a href={`/products/${data.slug}`}>{data.title}</a></p>
        <h1>ファイルの保存</h1>
      </div>
      {!data.audio.allowed && !data.photos.allowed ? (
        <p className="empty">この作品はファイルの保存に対応していません。ライブラリで再生・閲覧できます。</p>
      ) : (
        <p className="note">{REFUND_FILE_NOTE}</p>
      )}
      <p aria-live="polite" className={message?.warn ? "note warn live" : "sub live"}>{message?.text ?? ""}</p>

      {data.audio.allowed ? (
        <section aria-labelledby="files-audio" className="files">
          <h2 id="files-audio">音声（AAC）</h2>
          <ul className="file-list">
            {data.audio.items.map((t) => (
              <li key={t.trackId} className={t.available ? undefined : "off"}>
                <span className="n">{String(t.position).padStart(2, "0")}</span>
                <span className="t">{t.title}<span className="sub">{fmtLen(t.durationMs)}{t.bytes ? `・${fmtSize(t.bytes)}` : ""}</span></span>
                {t.available ? (
                  <button type="button" className="btn small" disabled={busy !== null} aria-label={`${t.title}を保存`}
                    onClick={() => void saveOne(t.trackId, { kind: "audio", trackId: t.trackId })}>
                    {busy === t.trackId ? "準備中…" : "保存"}
                  </button>
                ) : <span className="sub">保存できません</span>}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {data.photos.allowed ? (
        <section aria-labelledby="files-photos" className="files">
          <h2 id="files-photos">写真</h2>
          {data.photos.status === "preparing" ? <p className="note" aria-live="polite">あなた専用の写真を用意しています。数秒で保存できるようになります。</p> : null}
          {data.photos.status === "failed" ? <p className="note warn" role="alert">写真の準備に失敗しました。時間をおいて開き直してください。続く場合はお問い合わせください。</p> : null}
          <div className="btn-row">
            <button type="button" className="btn" style={{ whiteSpace: "normal", maxWidth: "100%", textAlign: "center" }} disabled={busy !== null || !photosReady || photoCount === 0} onClick={() => void saveZip()}>
              <Ja>{zip ? `まとめています… ${zip.done}/${zip.total}` : `写真をまとめて保存（ZIP・${photoCount}枚）`}</Ja>
            </button>
          </div>
          {zip ? <progress max={zip.total} value={zip.done} aria-label="写真をまとめています" style={{ width: "100%", maxWidth: 360 }} /> : null}
          <details>
            <summary>1枚ずつ保存する</summary>
            <ul className="file-list">
              {data.photos.items.map((p) => (
                <li key={p.photoId} className={p.available ? undefined : "off"}>
                  <span className="n">{String(p.position).padStart(3, "0")}</span>
                  <span className="t">{p.fileName}</span>
                  {p.available ? (
                    <button type="button" className="btn small ghost" disabled={busy !== null || !photosReady} aria-label={`写真${p.position}を保存`}
                      onClick={() => void saveOne(p.photoId, { kind: "photo", photoId: p.photoId })}>
                      {busy === p.photoId ? "準備中…" : "保存"}
                    </button>
                  ) : <span className="sub">掲載終了</span>}
                </li>
              ))}
            </ul>
          </details>
        </section>
      ) : null}

      <p className="sub files-foot">
        保存したファイルは、購入者ご本人が楽しむためのものです。{data.photos.allowed ? "写真にはご購入を識別する情報が含まれます。" : null}再配布・転載・AI 学習への利用は禁止されています。
        返金を受けた作品は利用の権利がなくなるため、保存したファイルを削除してください。
      </p>
    </main>
  );
}

/** One of the buyer's files, with the ticket in a header (never in a URL that logs could keep). */
async function fetchFile(f: DownloadFile): Promise<Uint8Array> {
  const res = await fetch(f.stream.url, { headers: f.stream.headers, cache: "no-store" });
  if (!res.ok) throw new ApiError(res.status, "media", `file ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Web library: the caller's products that offer file downloads (nothing while the flag is off). */
export function LibraryFiles() {
  const { signedIn } = useAuth();
  const [items, setItems] = useState<FileProductSummary[] | null>(null);
  useEffect(() => {
    if (!signedIn) return;
    let live = true;
    api<{ items: FileProductSummary[] }>("GET", "/v1/files")
      .then((r) => live && setItems(r.items))
      // Not offered (flag off) or unavailable: the library works without this list.
      .catch(() => live && setItems([]));
    return () => { live = false; };
  }, [signedIn]);
  if (!items?.length) return null;
  return (
    <section className="section" aria-labelledby="lib-files">
      <h2 id="lib-files">ファイルを保存できる作品</h2>
      {/* W42: a narrow mark column, and the same width as the track list below */}
      <ul className="file-list lib-file-list">
        {items.map((f) => (
          <li key={f.productId}>
            <span className="n" aria-hidden="true">↓</span>
            <span className="t"><Ja>{f.title}</Ja><span className="sub">{[f.audio ? "音声" : null, f.photos ? "写真" : null].filter(Boolean).join("・")}</span></span>
            <a className="btn small ghost" href={`/library/files/${f.productId}`} aria-label={`${f.title}のファイルを保存する`}>保存する</a>
          </li>
        ))}
      </ul>
    </section>
  );
}
