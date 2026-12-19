"use client";
import { useEffect, useState } from "react";
import { adm, useAction, useToast } from "./ui";

/**
 * Typo and notation fixes on something on sale (ADR-0039): title and description only, with a
 * reason; sales and approvals continue. The server refuses if someone changed the text meanwhile
 * and records the old and new text in the audit log.
 */
export function TextCorrection({ path, title, description, onSaved, storeNameNote = false, onOpenChange }: {
  path: string;
  title: string;
  description: string | null;
  onSaved: () => Promise<void>;
  /** Products: the in-app purchase sheet shows the name set in each store, which this does not change. */
  storeNameNote?: boolean;
  /** While open, the page hides its own (locked) title and description so only one pair is on screen. */
  onOpenChange?: (open: boolean) => void;
}) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const [open, setOpen] = useState(false);
  useEffect(() => onOpenChange?.(open), [open, onOpenChange]);
  const blank = () => ({ title, description: description ?? "", reason: "" });
  const [f, setF] = useState(blank);
  useEffect(() => setF(blank()), [title, description]);
  const changed = f.title.trim() !== title.trim() || (f.description.trim() || null) !== (description?.trim() || null);
  const reasonOk = f.reason.trim().length >= 5;
  if (!open) {
    return (
      <div className="btn-row">
        <button type="button" className="btn ghost small" onClick={() => setOpen(true)}>誤字・表記を直す</button>
        <span className="hint">ストアの画面・購入者のライブラリにすぐ反映されます。</span>
        {toast.node}
      </div>
    );
  }
  return (
    <form
      className="form correction"
      aria-labelledby="fix-h"
      onSubmit={(e) => {
        e.preventDefault();
        void run("fix", async () => {
          await adm("POST", path, { from: { title, description }, title: f.title, description: f.description, reason: f.reason });
          setOpen(false);
          await onSaved();
        }, "修正を反映しました");
      }}
    >
      <h3 id="fix-h">誤字・表記を直す</h3>
      <p className="hint">直せるのはタイトルと説明文だけです。内容が変わる書き換えは、販売停止してから行ってください。修正前と修正後の文章と理由は操作ログに残ります。</p>
      <div className="field">
        <label htmlFor="fix-title">タイトル</label>
        <input id="fix-title" className="input" required maxLength={120} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      </div>
      <div className="field">
        <label htmlFor="fix-desc">説明</label>
        <textarea id="fix-desc" className="input" maxLength={4000} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
      </div>
      <div className="field">
        <label htmlFor="fix-reason">直す理由（5 文字以上）</label>
        <input id="fix-reason" className="input" maxLength={300} placeholder="例：「耳もと」を「耳元」に統一" value={f.reason} onChange={(e) => setF({ ...f, reason: e.target.value })} />
      </div>
      <p className="hint">
        {storeNameNote ? "App Store・Google Play の購入画面に出る商品名は、各ストアの管理画面で別に直します。" : ""}
        送信済みのお知らせメールの文面は変わりません。
      </p>
      {!changed ? <p className="hint">タイトルか説明文を直すと、反映ボタンを押せます。</p> : !reasonOk ? <p className="hint">理由を 5 文字以上入力すると、反映ボタンを押せます。</p> : null}
      <div className="btn-row">
        <button className="btn" disabled={busy != null || !changed || !reasonOk}>{busy ? "反映中…" : "修正を反映する"}</button>
        <button type="button" className="btn ghost small" onClick={() => { setF(blank()); setOpen(false); }}>やめる</button>
      </div>
      {toast.node}
    </form>
  );
}
