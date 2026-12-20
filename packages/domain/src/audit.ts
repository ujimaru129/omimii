import { z } from "zod";
import type { AdminAuditEntry } from "./admin";
import { CARD_SALE_CHANNEL_LABEL } from "./cards";
import { ORDER_PROVIDER_LABEL, ORDER_STATE_LABEL } from "./orders";

/**
 * The CMS audit log (操作ログ, admin only): Japanese names for every action the server writes, which actions are
 * only views (閲覧), the filters of GET /v1/admin/audit, and a plain sentence for an entry's detail (M81–M83).
 */

/** Every action written by the server (audit() / requireStaff() in packages/server, public.audit() in SQL). */
export const AUDIT_ACTION_LABEL: Record<string, string> = {
  // 作品・キャスト・トラック
  "product.list": "作品一覧を表示", "product.read": "作品を表示", "product.create": "作品を作成", "product.update": "作品を編集",
  "product.tracks": "収録内容を変更", "product.approve": "作品を承認", "product.publish": "作品を公開", "product.delist": "販売停止", "product.correct": "販売中の作品の誤字・表記を修正",
  "cast.list": "キャスト一覧を表示", "cast.read": "キャストを表示", "cast.create": "キャストを作成", "cast.update": "キャストを編集",
  "cast.payment_contact": "キャストの支払い連絡先を変更", "contract.upsert": "契約を登録", "contract.card_rate": "カードの料率を変更",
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
  "photo.sample": "見本の写真を変更", "photo.spread": "見開きの設定を変更", "photo.scenes": "シーンの写真を変更", "photo.block": "写真の表示を停止", "photo.unblock": "写真の表示停止を解除",
  // 購入特典・ダウンロード
  "bonus.read": "購入特典を表示", "bonus.upload_begin": "特典のアップロード開始", "bonus.upload_complete": "特典のアップロード完了",
  "bonus.review": "特典の確認結果を登録", "bonus.retry": "特典の処理を再実行", "bonus.reorder": "特典の並び替え", "bonus.delete": "特典を削除",
  "bonus.text": "特典の説明を変更", "bonus.block": "特典の提供を停止", "bonus.unblock": "特典の提供停止を解除", "bonus.lottery_only": "特典をくじ専用に変更",
  "file_download.read": "ダウンロード設定を表示", "file_download.request": "ダウンロード提供を申請", "file_download.review": "ダウンロード提供を判断",
  "file_download.narrow": "ダウンロード提供の範囲を変更",
  // 注文・返金・決済通知
  "order.search": "注文を検索", "order.read": "注文を表示", "order.review": "要確認の注文を判断",
  "order.review.keep": "要確認の注文を判断（そのまま）", "order.review.revoke": "要確認の注文を判断（権利を停止）", "order.recheck": "注文を再確認",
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
  "card.batch_void": "カードのロットを無効にした", "card.sale_read": "カードの販売の記録を表示", "card.sale": "カードの販売を記録", "card.sale_return": "カードの返品を記録",
  "card.sale_delete": "カードの販売の記録を削除", "card.sale_export": "カードのお店ごとの集計を書き出し", "card.void": "カードを無効にした", "card.revoke": "カードで受け取った作品の権利を取り消し",
  // ショップ（グッズ・くじ）
  "shop.items_read": "ショップ商品を表示", "shop.orders_read": "発送管理を表示", "shop.item_create": "ショップ商品を作成",
  "shop.item_update": "ショップ商品を編集", "shop.item_publish": "ショップ商品を公開", "shop.item_close": "ショップ商品の販売を終了",
  "shop.sku_set": "ショップ商品の販売 ID を設定", "shop.stock_adjust": "在庫を調整", "shop.prize_save": "くじの賞を保存", "shop.prize_delete": "くじの賞を削除",
  "shop.ship": "発送済みにした", "shop.shipped": "発送済みにした", "shop.tracking": "追跡番号を登録", "shop.hold": "発送を保留",
  "shop.release_hold": "発送の保留を解除", "shop.birth_month_clear": "生年月の登録を消去", "shop.birth_month_cleared": "生年月の登録を消去",
  // その他
  "admin.overview": "ダッシュボードを表示", "admin.me": "管理画面にログイン", "audit.read": "操作ログを表示", "auth.review_login": "審査用アカウントでログイン",
};

/** Areas, for the action filter and for an action the list above does not know yet. */
export const AUDIT_AREA_LABEL: Record<string, string> = {
  product: "作品", cast: "キャスト", contract: "契約", agency: "事務所", track: "トラック", sku: "販売 ID", asset: "音源", media_job: "処理",
  image: "画像", photobook: "写真集", photo: "写真", photo_rights: "写真の権利", bonus: "購入特典", file_download: "ダウンロード",
  order: "注文", billing: "決済", billing_event: "決済通知", sales: "売上", royalty: "ロイヤリティ精算", statement: "明細", payout: "支払レポート",
  payee: "支払先", card: "ダウンロードカード", shop: "ショップ", admin: "管理画面", audit: "操作ログ", auth: "ログイン",
};

export function auditActionLabel(a: string): string {
  const known = AUDIT_ACTION_LABEL[a];
  if (known) return known;
  const area = AUDIT_AREA_LABEL[a.split(".")[0] ?? ""];
  return area ? `${area}の操作（${a}）` : a;
}

/**
 * Actions that only look at something (閲覧). 「閲覧の記録を隠す」 hides their successful entries; a refused view
 * stays visible (someone tried to see what they may not).
 */
export const AUDIT_VIEW_ACTIONS: readonly string[] = [
  "admin.overview", "admin.me", "agency.read", "asset.listen", "audit.read", "billing.read", "bonus.read", "card.read", "card.sale_read",
  "cast.list", "cast.read", "file_download.read", "order.read", "order.search", "payee.read", "payout.read", "photobook.read",
  "product.list", "product.read", "royalty.read", "sales.read", "shop.items_read", "shop.orders_read", "track.read",
];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** GET /v1/admin/audit query. action: one action, or an area as `card.*`. from/to: Japan days, inclusive. */
export const AdminAuditQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  action: z.string().regex(/^[a-z_]+(\.[a-z_]+){0,2}$|^[a-z_]+\.\*$/).optional(),
  actor: z.string().uuid().optional(),
  from: day.optional(),
  to: day.optional(),
  hideViews: z.enum(["1"]).optional(),
}).strict().refine((q) => !q.from || !q.to || q.from <= q.to, { message: "from after to" });
export type AdminAuditQuery = z.infer<typeof AdminAuditQuery>;

export type AuditEntityKind =
  | "product" | "cast" | "track" | "order" | "card_batch" | "card" | "card_sale" | "shop_item" | "shop_prize" | "shop_order"
  | "agency" | "asset" | "photo" | "bonus" | "contract" | "payout_report" | "royalty_adjustment";
export const AUDIT_ENTITY_LABEL: Record<AuditEntityKind, string> = {
  product: "作品", cast: "キャスト", track: "トラック", order: "注文", card_batch: "カードのロット", card: "カード", card_sale: "カードの販売",
  shop_item: "ショップ商品", shop_prize: "くじの賞", shop_order: "グッズの注文", agency: "事務所", asset: "音源", photo: "写真",
  bonus: "購入特典", contract: "契約", payout_report: "支払レポート", royalty_adjustment: "精算の調整",
};
/** What an entry's entity_id points at, when it still exists: a name to show and a CMS page to open. */
export interface AuditEntityRef { kind: AuditEntityKind; name: string; href: string | null }
export interface AdminAuditRow extends AdminAuditEntry { entity: AuditEntityRef | null }
export interface AdminAuditPage {
  items: AdminAuditRow[];
  /** Staff who can appear as 実行者 (for the filter). */
  actors: { id: string; email: string | null }[];
  /** More entries match after the last one (load with before = last id). */
  hasMore: boolean;
}
export const AUDIT_PAGE_SIZE = 100;

// ----------------------------------------------------------------------------------- detail → sentence
const ROLE: Record<string, string> = { admin: "管理者", editor: "編集", finance: "経理", support: "サポート" };
const FIELD: Record<string, string> = {
  title: "題名", description: "説明", name: "名前", slug: "URL 用の ID", bio: "紹介文", priceJpy: "価格", kind: "種類", contactName: "担当者名",
  contactEmail: "メールアドレス", tags: "タグ", saleStartsAt: "販売開始", saleEndsAt: "販売終了", published: "公開", sortOrder: "並び順",
  taxRateBps: "消費税率", withholdingBps: "源泉徴収率", withholdingHighBps: "源泉徴収率（超過部分）", withholdingThreshold: "超過部分の基準額",
  fee_apple_bps: "App Store 手数料", fee_google_bps: "Google Play 手数料", fee_stripe_bps: "Web 手数料", fee_card_bps: "カード手数料",
  tax_rate_bps: "消費税率", withholding_bps: "源泉徴収率", withholding_high_bps: "源泉徴収率（超過部分）", withholding_threshold: "超過部分の基準額",
  apple: "App Store 手数料", google: "Google Play 手数料", stripe: "Web 手数料", card: "カード手数料",
  externalId: "販売 ID", active: "有効", approved: "承認", passed: "合格", note: "メモ",
};
const STATUS: Record<string, string> = { draft: "下書き", review: "公開待ち", published: "公開中", delisted: "販売停止", closed: "販売終了" };

const yen = (n: number) => `${n < 0 ? "−" : ""}¥${Math.abs(n).toLocaleString("ja-JP")}`;
const pctBps = (v: unknown) => (typeof v === "number" ? `${v / 100}%` : "契約と同じ");
/** 「2026/12/18」 from YYYY-MM-DD or a timestamp (Japan day). */
function dayText(v: unknown): string {
  if (typeof v !== "string") return "—";
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v.replace(/-/g, "/");
  const t = Date.parse(v);
  if (Number.isNaN(t)) return v;
  return new Date(t + 9 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, "/");
}
const monthText = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}/.test(v) ? `${Number(v.slice(0, 4))}年${Number(v.slice(5, 7))}月` : String(v));
const quote = (v: unknown) => `「${String(v).length > 40 ? `${String(v).slice(0, 40)}…` : String(v)}」`;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const fieldValue = (k: string, v: unknown): string => {
  if (v == null) return "なし";
  if (typeof v === "boolean") return v ? "はい" : "いいえ";
  if (/Bps$|_bps$/.test(k) || ["apple", "google", "stripe", "card"].includes(k)) return pctBps(v);
  if (/Jpy$|threshold/i.test(k) && typeof v === "number") return yen(v);
  if (typeof v === "string" || typeof v === "number") return quote(v);
  return "変更";
};
/** 「消費税率 10%→8%」 for the keys that differ between two flat (or one level nested) objects. */
function diffText(before: unknown, after: unknown): string[] {
  const flat = (o: unknown, out: Record<string, unknown> = {}) => {
    if (isObj(o)) for (const [k, v] of Object.entries(o)) if (isObj(v)) flat(v, out); else out[k] = v;
    return out;
  };
  const a = flat(before), b = flat(after);
  return Object.keys(b)
    .filter((k) => FIELD[k] && JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((k) => `${FIELD[k]} ${k in a ? fieldValue(k, a[k]) : "—"}→${fieldValue(k, b[k])}`);
}

/**
 * The detail of an entry as one plain line (「販売日 2026/11/29・計上日 2026/12/01・1枚・¥480／枚」). Ids and
 * technical keys are left out (the raw data stays one click away in the CMS).
 */
export function describeAuditDetail(action: string, outcome: AdminAuditEntry["outcome"], detail: unknown): string {
  if (!isObj(detail)) return "";
  const d = detail;
  const out: string[] = [];
  if (outcome === "denied") {
    const roles = Array.isArray(d.roles) ? d.roles.map((r) => ROLE[String(r)] ?? String(r)).join("・") : "";
    if (d.reason === "mfa_required") return "二段階認証をしていないため拒否";
    if (d.reason === "role") return `権限がないため拒否${roles ? `（必要な役割：${roles}）` : ""}`;
    if (d.reason === "staff") return "スタッフのアカウントでは使えないため拒否";
  }
  const card = action.startsWith("card.");
  const has = (k: string) => k in d && d[k] !== undefined;
  // Order matters: the most telling facts first.
  if (has("kind") && action === "card.sale_delete") out.push(d.kind === "return" ? "返品の記録" : "販売の記録");
  if (has("channel") && typeof d.channel === "string") out.push(CARD_SALE_CHANNEL_LABEL[d.channel as "direct"] ?? d.channel);
  if (has("counterparty") && d.counterparty) out.push(String(d.counterparty));
  if (has("soldOn")) out.push(`販売日 ${dayText(d.soldOn)}`);
  if (has("bookedOn") && d.bookedOn) out.push(`計上日 ${dayText(d.bookedOn)}`);
  if (has("ref")) out.push(`ロット ${String(d.ref)}`);
  if (has("label") && typeof d.label === "string") out.push(quote(d.label));
  if (typeof d.quantity === "number") out.push(card ? `${d.quantity.toLocaleString("ja-JP")}枚` : `数量 ${d.quantity}`);
  if (typeof d.unitAmountJpy === "number") out.push(`${yen(d.unitAmountJpy)}／枚`);
  if (typeof d.unitPriceJpy === "number") out.push(`定価 ${yen(d.unitPriceJpy)}／枚`);
  if (has("royaltyBps") && d.royaltyBps != null) out.push(`料率 ${pctBps(d.royaltyBps)}`);
  if (has("expiresAt")) out.push(d.expiresAt ? `有効期限 ${dayText(d.expiresAt)}` : "有効期限なし");
  if (typeof d.voided === "number") out.push(`${d.voided}枚を無効`);
  if (has("format")) out.push(d.format === "print" ? "入稿用" : "一覧");
  if (has("month")) out.push(monthText(d.month));
  if (typeof d.from === "string" && typeof d.to === "string") out.push(`期間 ${dayText(d.from)}〜${dayText(d.to)}`);
  if (has("period_start") && has("period_end")) out.push(`期間 ${dayText(d.period_start)}〜${dayText(d.period_end)}`);
  if (typeof d.provider === "string") out.push(ORDER_PROVIDER_LABEL[d.provider as "apple"] ?? d.provider);
  if (typeof d.amount === "number") out.push(yen(d.amount));
  if (typeof d.price === "number") out.push(yen(d.price));
  if (typeof d.delta === "number") out.push(`在庫 ${d.delta > 0 ? "+" : ""}${d.delta}`);
  if (typeof d.lines === "number") out.push(`${d.lines}行${typeof d.duplicates === "number" && d.duplicates ? `（重複 ${d.duplicates}行）` : ""}`);
  if (typeof d.entries === "number") out.push(`明細 ${d.entries}件`);
  if (typeof d.rows === "number") out.push(`${d.rows.toLocaleString("ja-JP")}行`);
  if (typeof d.results === "number") out.push(`${d.results}件見つかった`);
  if (typeof d.count === "number") out.push(`${d.count}件`);
  if (has("decision")) out.push(d.decision === "revoke" ? "権利を停止" : "そのまま有効");
  if (typeof d.passed === "boolean") out.push(d.passed ? "合格" : "不合格");
  if (typeof d.approved === "boolean") out.push(d.approved ? "承認" : "却下");
  if (has("card_only")) out.push(d.card_only ? "カード限定にした" : "カード限定を解除");
  if (typeof d.status === "string") out.push(STATUS[d.status] ?? d.status);
  if (typeof d.state === "string" && action.startsWith("order")) out.push(ORDER_STATE_LABEL[d.state as "paid"] ?? d.state);
  if (has("carrier") && d.carrier) out.push(String(d.carrier));
  if (has("tracking") && d.tracking) out.push(`追跡番号 ${String(d.tracking)}`);
  if (typeof d.audio === "boolean" || typeof d.photos === "boolean") {
    out.push([d.audio ? "音声" : null, d.photos ? "写真" : null].filter(Boolean).join("・") || "提供なし");
  }
  if (typeof d.name === "string") out.push(`名前${quote(d.name)}`);
  if (typeof d.slug === "string" && !has("name")) out.push(`URL 用の ID${quote(d.slug)}`);
  if (action === "contract.card_rate") out.push(`料率 ${pctBps(d.before)}→${pctBps(d.after)}`);
  else if (has("before") && has("after")) out.push(...diffText(d.before, d.after));
  if (isObj(d.from) && isObj(d.to)) out.push(...diffText(d.from, d.to));
  if (Array.isArray(d.fields)) {
    const names = d.fields.map((f) => FIELD[String(f)] ?? null).filter(Boolean);
    if (names.length) out.push(`変更した項目：${names.join("・")}`);
  }
  if (["product.update", "cast.update", "track.update", "sku.update", "shop.item_update"].includes(action)) {
    const names = Object.keys(d).filter((k) => FIELD[k] && !["name", "slug", "status"].includes(k)).map((k) => FIELD[k]);
    if (names.length) out.push(`変更した項目：${names.join("・")}`);
  }
  if (has("note") && typeof d.note === "string" && d.note) out.push(`メモ${quote(d.note)}`);
  if (typeof d.reason === "string" && d.reason) out.push(`理由${quote(d.reason)}`);
  if (d.environment === "sandbox") out.push("テスト環境");
  return [...new Set(out)].join("・");
}
