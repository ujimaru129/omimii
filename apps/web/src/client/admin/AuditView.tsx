"use client";
import type { AdminAuditEntry } from "@mimii/domain";
import { useState } from "react";
import { adm, fmtDate, Loading, PageHead, Status, useAction, useAdmin, useToast } from "./ui";

const ACTION_LABEL: Record<string, string> = {
  "product.create": "作品を作成", "product.update": "作品を編集", "product.tracks": "収録内容を変更", "product.approve": "作品を承認",
  "product.publish": "作品を公開", "product.delist": "販売停止", "cast.create": "キャストを作成", "cast.update": "キャストを編集",
  "contract.upsert": "契約を登録", "track.create": "トラックを作成", "track.update": "トラックを編集", "sku.create": "SKU を登録",
  "sku.update": "SKU を変更", "asset.upload_begin": "マスターのアップロード開始", "asset.upload_complete": "マスターのアップロード完了",
  "asset.listen": "音源を試聴（QC）", "asset.review": "音源の QC 判定", "media_job.retry": "処理を再実行", "image.upload_begin": "画像のアップロード開始",
  "image.upload_complete": "画像のアップロード完了", "image.review": "画像の審査", "track.block_playback": "再生を停止",
};

/** Append-only audit log (admin only). Denied attempts are listed too. */
export function AuditView() {
  const { data, error } = useAdmin<{ items: AdminAuditEntry[] }>("audit");
  const [more, setMore] = useState<AdminAuditEntry[]>([]);
  const [done, setDone] = useState(false);
  const toast = useToast();
  const { busy, run } = useAction(toast);
  if (!data) return <Loading error={error} />;
  const items = [...data.items, ...more];
  const last = items.at(-1);
  return (
    <>
      <PageHead title="操作ログ" />
      <p className="sub">すべての管理操作と、権限がなく拒否された操作の記録です。記録は変更・削除できません。</p>
      <section className="panel">
        <table className="t">
          <thead><tr><th>日時</th><th>操作</th><th>結果</th><th>実行者</th><th>対象</th><th>内容</th></tr></thead>
          <tbody>
            {items.map((a) => (
              <tr key={a.id}>
                <td className="num sub">{fmtDate(a.createdAt)}</td>
                <td>{ACTION_LABEL[a.action] ?? a.action}</td>
                <td><Status s={a.outcome === "ok" ? "ok" : "ng"} label={a.outcome === "ok" ? "成功" : a.outcome === "denied" ? "拒否" : "エラー"} /></td>
                <td className="sub">{a.actorEmail ?? a.actor?.slice(0, 8) ?? "—"}</td>
                <td className="mono">{a.entityId?.slice(0, 8) ?? "—"}</td>
                <td className="mono" style={{ maxWidth: 360 }}>{a.detail && Object.keys(a.detail as object).length ? JSON.stringify(a.detail) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!done && last ? (
          <button
            type="button"
            className="btn ghost small"
            disabled={busy != null}
            onClick={() => run("more", async () => {
              const r = await adm<{ items: AdminAuditEntry[] }>("GET", `audit?before=${last.id}`);
              setMore((m) => [...m, ...r.items]);
              if (r.items.length < 100) setDone(true);
            })}
          >
            さらに読み込む
          </button>
        ) : null}
      </section>
      {toast.node}
    </>
  );
}
