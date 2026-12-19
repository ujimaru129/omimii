"use client";
import type { ImageTarget } from "@mimii/domain";
import { useRef, useState } from "react";
import { putSigned } from "./upload";
import { adm, Status, useAction, useToast } from "./ui";

/** Upload → server checks the file signature → a reviewer approves before it is shown anywhere. */
const LABEL: Record<ImageTarget, string> = { cast: "キャスト画像", track: "ジャケット画像", shop_item: "商品画像", prize: "賞の画像" };

export function ImageField({ target, id, url, approved, round, label: labelOverride, hideLabel, onChanged }: {
  target: ImageTarget;
  label?: string;
  id: string;
  url: string | null;
  approved: boolean;
  round?: boolean;
  /** The panel heading already names the image (M32): show only its state here. */
  hideLabel?: boolean;
  onChanged: () => Promise<void>;
}) {
  const toast = useToast();
  const { busy, run } = useAction(toast);
  const input = useRef<HTMLInputElement>(null);
  const [pct, setPct] = useState<number | null>(null);
  const label = labelOverride ?? LABEL[target];

  const upload = (file: File) =>
    run("upload", async () => {
      const begin = await adm<{ key: string; upload: { url: string; headers: Record<string, string> } }>("POST", "images/upload", {
        target, id, bytes: file.size, contentType: file.type,
      });
      setPct(0);
      await putSigned(begin.upload, file, setPct);
      await adm("POST", "images/complete", { target, id, key: begin.key });
      setPct(null);
      await onChanged();
    }, "アップロードしました。審査して承認してください").finally(() => setPct(null));

  return (
    <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
      {url ? <img className={`thumb${round ? " round-art" : ""}`} src={url} alt={label} /> : <div className={`thumb${round ? " round-art" : ""}`} aria-hidden="true" />}
      <div style={{ display: "grid", gap: 8, minWidth: 220 }}>
        <div className="btn-row">
          {hideLabel ? null : <b>{label}</b>}
          {url ? <Status s={approved ? "ok" : "review"} label={approved ? "審査済み" : "未審査（非表示）"} /> : <Status s="draft" label="未設定" />}
        </div>
        <span className="hint">JPEG / PNG / WebP、5MB まで。審査で承認するまでストアには表示されません。</span>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="visually-hidden"
          aria-label={`${label}を選ぶ`}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void upload(f);
          }}
        />
        {pct != null ? <div className="progress" role="progressbar" aria-valuenow={Math.round(pct * 100)} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${pct * 100}%` }} /></div> : null}
        <div className="btn-row">
          <button type="button" className="btn ghost small" disabled={busy != null} onClick={() => input.current?.click()}>
            {url ? "差し替える" : "アップロード"}
          </button>
          {url ? (
            <button
              type="button"
              className={`btn small${approved ? " danger" : ""}`}
              disabled={busy != null}
              onClick={() => run("review", async () => { await adm("POST", "images/review", { target, id, approved: !approved }); await onChanged(); }, approved ? "非表示にしました" : "承認しました")}
            >
              {approved ? "承認を取り消す" : "審査して承認"}
            </button>
          ) : null}
        </div>
      </div>
      {toast.node}
    </div>
  );
}
