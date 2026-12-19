"use client";
import { type AdminTrack, type Chapter, CHAPTER_KIND_LABEL, CHAPTER_KINDS, type ChapterKind, chapterProblems, formatBreakdown, formatClock, isSleepLength, parseClock } from "@mimii/domain";
import { useState } from "react";
import { adm, Help, useAction, useToast } from "./ui";

interface Row { start: string; kind: ChapterKind; label: string }

const toRows = (c: Chapter[] | null): Row[] =>
  c?.length ? c.map((x) => ({ start: formatClock(x.startMs / 1000), kind: x.kind, label: x.label })) : [{ start: "0:00", kind: "voice", label: "" }];

/** Rows → chapters, or the first problem in words the editor can act on. */
function read(rows: Row[], durationMs: number | null): { chapters: Chapter[] } | { problem: string } {
  const chapters: Chapter[] = [];
  for (const [i, r] of rows.entries()) {
    const ms = parseClock(r.start);
    if (ms == null) return { problem: `${i + 1} 行目：開始時刻は「1:02:03」「62:03」の形で入力してください` };
    if (!r.label.trim()) return { problem: `${i + 1} 行目：名前を入力してください` };
    chapters.push({ startMs: ms, kind: r.kind, label: r.label.trim() });
  }
  if (chapters[0]?.startMs !== 0) return { problem: "最初のチャプターは 0:00 から始めてください" };
  for (let i = 1; i < chapters.length; i++) {
    if ((chapters[i] as Chapter).startMs - (chapters[i - 1] as Chapter).startMs < 10_000) {
      return { problem: `${i + 1} 行目：前のチャプターより 10 秒以上あとにしてください（時刻順に並べます）` };
    }
  }
  if (chapterProblems(chapters, durationMs).length) {
    return { problem: `最後のチャプターが音源の長さ（${formatClock((durationMs ?? 0) / 1000)}）を超えています` };
  }
  return { chapters };
}

/**
 * Breakdown of a long track (SPEC 2: ループ/環境音の内訳). Required to publish a sleep product, optional
 * otherwise. Buyers see it on the product page and use it as jump points in the player (ADR-0015).
 */
export function ChaptersPanel({ t, locked, onSaved }: { t: AdminTrack; locked: boolean; onSaved: () => Promise<void> }) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [rows, setRows] = useState<Row[]>(() => toRows(t.chapters));
  const parsed = read(rows, t.durationMs);
  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const long = isSleepLength(t.durationMs);

  return (
    <section className="panel" aria-labelledby="chapters">
      <h2 id="chapters">内訳（チャプター）</h2>
      <Help lead="長尺（睡眠）作品では必須です。">
        購入前の作品ページに「セリフ 約15分・環境音 約1時間30分」のように表示され、プレイヤーでは頭出しに使えます。
        {long ? "" : "60〜120 分の音源は長尺として販売できます。"}
      </Help>
      {locked ? (
        /* M31: nothing can be changed, so no inputs and no checks: just what is recorded. */
        <>
          <p className="sub">承認・公開済みの作品に入っているため編集できません。</p>
          {t.chapters?.length ? (
            <>
              <ol className="chapter-list">
                {t.chapters.map((c) => (
                  <li key={c.startMs}><span className="mono">{formatClock(c.startMs / 1000)}</span><span className="sub">{CHAPTER_KIND_LABEL[c.kind]}</span><span>{c.label}</span></li>
                ))}
              </ol>
              {t.durationMs ? <p className="sub">表示される内訳：{formatBreakdown(t.chapters, t.durationMs)}</p> : null}
            </>
          ) : <p className="empty">内訳は登録されていません。</p>}
        </>
      ) : (
      <form
        className="form"
        style={{ minWidth: 0 }}
        onSubmit={(e) => {
          e.preventDefault();
          if ("problem" in parsed) return;
          void run("chapters", async () => { await adm("PATCH", `tracks/${t.id}`, { chapters: parsed.chapters }); await onSaved(); }, "保存しました");
        }}
      >
        <fieldset disabled={busy != null} style={{ border: 0, padding: 0, margin: 0, display: "grid", gap: 10, minWidth: 0 }}>
          <div className="chapter-rows">
            <div className="chapter-row chapter-head" aria-hidden="true">
              <span className="c-start">開始</span><span className="c-kind">種類</span><span className="c-label">名前（40 文字まで）</span>
            </div>
            <ol>
              {rows.map((r, i) => (
                <li key={i} className="chapter-row">
                  <input className="input sm c-start" aria-label={`${i + 1} 行目の開始時刻`} placeholder="0:00" inputMode="numeric" value={r.start} onChange={(e) => set(i, { start: e.target.value })} />
                  <select className="input sm c-kind" aria-label={`${i + 1} 行目の種類`} value={r.kind} onChange={(e) => set(i, { kind: e.target.value as ChapterKind })}>
                    {CHAPTER_KINDS.map((k) => <option key={k} value={k}>{CHAPTER_KIND_LABEL[k]}</option>)}
                  </select>
                  <input className="input sm c-label" aria-label={`${i + 1} 行目の名前`} placeholder="名前（40 文字まで）" maxLength={40} value={r.label} onChange={(e) => set(i, { label: e.target.value })} />
                  <button type="button" className="btn ghost small c-del" disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={`${i + 1} 行目を削除`}>削除</button>
                </li>
              ))}
            </ol>
          </div>
          {"problem" in parsed ? (
            <p className="note warn" role="status">{parsed.problem}</p>
          ) : t.durationMs ? (
            <p className="sub" role="status">表示される内訳：{formatBreakdown(parsed.chapters, t.durationMs)}</p>
          ) : (
            <p className="sub" role="status">音源の変換が終わると、長さとの整合を確認します。</p>
          )}
          <div className="btn-row">
            <button type="button" className="btn ghost small" disabled={rows.length >= 50} onClick={() => setRows([...rows, { start: "", kind: rows.at(-1)?.kind ?? "ambient", label: "" }])}>行を追加</button>
            <button className="btn ghost" disabled={"problem" in parsed}>保存</button>
            {t.chapters ? (
              <button type="button" className="btn danger small" onClick={() => {
                if (!window.confirm("内訳を削除しますか？")) return;
                void run("chapters-clear", async () => { await adm("PATCH", `tracks/${t.id}`, { chapters: null }); setRows(toRows(null)); await onSaved(); }, "内訳を削除しました");
              }}>内訳を削除</button>
            ) : null}
          </div>
        </fieldset>
      </form>
      )}
      {toast.node}
    </section>
  );
}
