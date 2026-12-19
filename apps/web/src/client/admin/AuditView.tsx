"use client";
import type { AdminAuditEntry } from "@mimii/domain";
import { useState } from "react";
import { adm, fmtDate, Loading, PageHead, Status, useAction, useAdmin, useToast } from "./ui";

const ACTION_LABEL: Record<string, string> = {
  // 作品・キャスト・トラック
  "product.list": "作品一覧を表示", "product.read": "作品を表示", "product.create": "作品を作成", "product.update": "作品を編集",
  "product.tracks": "収録内容を変更", "product.approve": "作品を承認", "product.publish": "作品を公開", "product.delist": "販売停止", "product.correct": "販売中の作品の誤字・表記を修正",
  "cast.list": "キャスト一覧を表示", "cast.read": "キャストを表示", "cast.create": "キャストを作成", "cast.update": "キャストを編集",
  "cast.payment_contact": "キャストの支払い連絡先を変更", "contract.upsert": "契約を登録",
  "agency.read": "事務所を表示", "agency.create": "事務所を作成", "agency.update": "事務所を編集",
  "track.read": "トラックを表示", "track.create": "トラックを作成", "track.update": "トラックを編集", "track.correct": "販売中のトラックの誤字・表記を修正",
  "track.block_playback": "再生を停止", "track.unblock_playback": "再生の停止を解除",
  "sku.create": "販売 ID（SKU）を登録", "sku.update": "販売 ID（SKU）を変更",
  // 音源・画像（QC = 公開前に聴いて・見て確認すること）
  "asset.upload_begin": "音源のアップロード開始", "asset.upload_complete": "音源のアップロード完了",
  "asset.listen": "音源を確認のため再生", "asset.review": "音源の確認結果を登録", "media_job.retry": "処理を再実行",
  "image.upload_begin": "画像のアップロード開始", "image.upload_complete": "画像のアップロード完了", "image.review": "画像の確認結果を登録",
  // 写真集
  "photobook.read": "写真集を表示", "photo_rights.upsert": "写真の権利情報を登録",
  "photo.upload_begin": "写真のアップロード開始", "photo.upload_complete": "写真のアップロード完了", "photo.review": "写真の確認結果を登録",
  "photo.retry": "写真の処理を再実行", "photo.reorder": "写真の並び替え", "photo.delete": "写真を削除", "photo.alt": "写真の説明文を変更",
  "photo.sample": "見本の写真を変更", "photo.block": "写真の表示を停止", "photo.unblock": "写真の表示停止を解除",
  // 購入特典・ダウンロード
  "bonus.read": "購入特典を表示", "bonus.upload_begin": "特典のアップロード開始", "bonus.upload_complete": "特典のアップロード完了",
  "bonus.review": "特典の確認結果を登録", "bonus.retry": "特典の処理を再実行", "bonus.reorder": "特典の並び替え", "bonus.delete": "特典を削除",
  "bonus.text": "特典の説明を変更", "bonus.block": "特典の提供を停止", "bonus.unblock": "特典の提供停止を解除", "bonus.lottery_only": "特典をくじ専用に変更",
  "file_download.read": "ダウンロード設定を表示", "file_download.request": "ダウンロード提供を申請", "file_download.review": "ダウンロード提供を判断",
  "file_download.narrow": "ダウンロード提供の範囲を変更",
  // 注文・返金・決済通知
  "order.search": "注文を検索", "order.read": "注文を表示", "order.review": "要確認の注文を判断", "order.recheck": "注文を再確認",
  "order.recheck_request": "注文の再確認を依頼", "order.flag_payout": "注文に支払いレポートの印を付けた",
  "billing.read": "決済の対応待ちを表示", "billing_event.requeue": "決済通知を再実行",
  // 売上・精算・支払
  "sales.read": "売上を表示", "sales.csv": "売上 CSV を書き出し", "sales.export": "売上を書き出し",
  "royalty.read": "ロイヤリティ精算を表示", "royalty.export": "精算を書き出し", "royalty.settings": "精算の率を変更", "royalty.close": "月を確定",
  "royalty.adjust": "精算の調整を登録", "royalty.adjust_delete": "精算の調整を削除", "statement.csv": "明細 CSV を書き出し",
  "payout.read": "支払レポートを表示", "payout.import": "支払レポートを取り込み", "payout.delete": "支払レポートを削除",
  "payout.ack": "照合の差を確認済みにした", "payout.flag": "照合の差に印を付けた", "payee.read": "支払先・担当者を表示",
  // ダウンロードカード
  "product.card_only": "配信のしかた（カード限定）を変更", "card.read": "ダウンロードカードを表示", "card.issue": "ダウンロードカードを発行", "card.export": "カードのコードを書き出し",
  "card.batch_void": "カードのロットを無効にした", "card.sale_read": "カードの販売の記録を表示", "card.sale": "カードの販売を記録", "card.sale_return": "カードの返品を記録", "card.sale_delete": "カードの販売の記録を削除", "card.sale_export": "カードのお店ごとの集計を書き出し", "card.void": "カードを無効にした", "card.revoke": "カードで受け取った作品の権利を取り消し",
  // ショップ（グッズ・くじ）
  "shop.items_read": "ショップ商品を表示", "shop.orders_read": "発送管理を表示", "shop.item_create": "ショップ商品を作成",
  "shop.item_update": "ショップ商品を編集", "shop.item_publish": "ショップ商品を公開", "shop.item_close": "ショップ商品の販売を終了",
  "shop.sku_set": "ショップ商品の販売 ID を設定", "shop.stock_adjust": "在庫を調整", "shop.prize_save": "くじの賞を保存", "shop.prize_delete": "くじの賞を削除",
  "shop.ship": "発送済みにした", "shop.shipped": "発送済みにした", "shop.tracking": "追跡番号を登録", "shop.hold": "発送を保留",
  "shop.release_hold": "発送の保留を解除", "shop.birth_month_clear": "生年月の登録を消去", "shop.birth_month_cleared": "生年月の登録を消去",
  // その他
  "admin.overview": "ダッシュボードを表示", "admin.me": "管理画面にログイン", "audit.read": "操作ログを表示", "auth.review_login": "審査用アカウントでログイン",
};

/** Unknown actions still read as Japanese: area label + the raw key for support. */
const AREA_LABEL: Record<string, string> = {
  product: "作品", cast: "キャスト", track: "トラック", asset: "音源", image: "画像", photo: "写真", bonus: "購入特典", order: "注文",
  billing: "決済", billing_event: "決済通知", sales: "売上", royalty: "精算", payout: "支払レポート", payee: "支払先", shop: "ショップ",
};
function actionLabel(a: string): string {
  const known = ACTION_LABEL[a];
  if (known) return known;
  const area = AREA_LABEL[a.split(".")[0] ?? ""];
  return area ? `${area}の操作（${a}）` : a;
}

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
                <td>{actionLabel(a.action)}</td>
                <td><Status s={a.outcome === "ok" ? "ok" : "ng"} label={a.outcome === "ok" ? "成功" : a.outcome === "denied" ? "拒否" : "エラー"} /></td>
                <td className="sub">{a.actorEmail ?? a.actor?.slice(0, 8) ?? "—"}</td>
                <td className="mono">{a.entityId?.slice(0, 8) ?? "—"}</td>
                <td className="mono" style={{ maxWidth: 360 }}>{a.detail && Object.keys(a.detail as object).length ? JSON.stringify(a.detail) : ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!done && data.items.length >= 100 && last ? (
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
