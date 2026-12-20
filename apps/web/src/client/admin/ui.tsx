"use client";
import { type AdminMe, type ContentStatus, jacketTone, type StaffRole } from "@mimii/domain";
import { createContext, type CSSProperties, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError } from "../api";

export const adm = <T,>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown) => api<T>(method, `/v1/admin/${path}`, body);

const MeCtx = createContext<AdminMe | null>(null);
export const MeProvider = MeCtx.Provider;
export function useMe(): AdminMe {
  const me = useContext(MeCtx);
  if (!me) throw new Error("useMe outside AdminGate");
  return me;
}
export const hasRole = (me: AdminMe, role: StaffRole) => me.roles.includes("admin") || me.roles.includes(role);

/** Loads JSON from the admin API; `reload` re-fetches; `poll` re-fetches while the predicate holds. */
export function useAdmin<T>(path: string | null, poll?: (data: T) => boolean) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const n = ++seq.current;
    try {
      const d = await adm<T>("GET", path);
      if (n === seq.current) {
        setData(d);
        setError(null);
      }
    } catch (e) {
      if (n === seq.current) setError(e);
    }
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  const shouldPoll = data != null && poll ? poll(data) : false;
  useEffect(() => {
    if (!shouldPoll) return;
    // Every 3 s while the page is visible, for at most 10 minutes (a forgotten tab stops asking).
    let n = 0;
    const t = setInterval(() => {
      if (++n > 200) return clearInterval(t);
      if (typeof document === "undefined" || !document.hidden) void reload();
    }, 3000);
    return () => clearInterval(t);
  }, [shouldPoll, reload]);
  return { data, error, reload, setData };
}

/** CMS error messages (Japanese). Server messages carry machine codes such as publish_blocked. */
export function adminErrorText(e: unknown): string {
  if (!(e instanceof ApiError)) return "通信できませんでした。接続を確認してください。";
  const m = e.message;
  if (e.status === 0) return m;
  if (e.status === 401) return "ログインの有効期限が切れました。ログインし直してください。";
  if (e.status === 403) return /MFA/.test(m) ? "二段階認証が必要です。" : "この操作の権限がありません（記録されました）。";
  if (/text_changed/.test(m)) return "ほかの人が先に文章を直しました。画面を読み込み直して、最新の文章から直してください。";
  if (/not_locked/.test(m)) return "下書き・公開待ちの作品は、作品情報の「保存」で編集してください。";
  if (/version_conflict/.test(m)) return "ほかの人が先に更新しました。画面を読み込み直してから操作してください。";
  if (/publish_blocked/.test(m)) return "公開条件を満たしていません。チェックリストを確認してください。";
  // scene photos of 写真集＋ボイス (ADR-0045)
  if (/scene starts outside the track/.test(m)) return "シーンの開始時刻は、トラックの長さより前にしてください。";
  if (/scenes must start at different times/.test(m)) return "同じ開始時刻のシーンが 2 つあります。時刻を変えてください。";
  if (/scene photo must be/.test(m)) return "この作品の、変換が終わった写真を選んでください。画面を読み込み直してからお試しください。";
  if (/at most 100 scenes/.test(m)) return "シーンは 1 トラックに 100 個までです。";
  if (/track in this work/.test(m)) return "このトラックは作品の収録内容に入っていません。画面を読み込み直してください。";
  if (/scene photos are for/.test(m)) return "シーンの写真は「写真集＋ボイス」の作品だけで使えます。";
  if (e.reason === "photos_frozen" || /photos_frozen/.test(m)) return "注文があるか審査中以降の写真集は、写真の追加・削除・並べ替えができません。";
  if (/photo_limit/.test(m)) return "写真は 1 冊 120 枚までです。";
  if (/sample_limit/.test(m)) return "見本は 3 枚までです。ほかの見本を外してから選んでください。";
  if (/only approved photos/.test(m)) return "審査済みの写真だけを見本にできます。";
  if (/composition_frozen/.test(m)) return "ストアの販売 ID を登録した作品と、審査中以降の作品は収録内容を変更できません。";
  if (/not_next_month/.test(m)) return "月は順番に確定します。前の月を先に確定してください。";
  if (/month_not_ended/.test(m)) return "月が終わってから確定できます。";
  if (e.reason === "report_duplicate") return "同じファイル（またはすべての行）はすでに取り込み済みです。";
  if (e.reason === "report_overlap") return "この期間の App Store のレポートはすでに取り込み済みです。";
  if (e.reason === "report_locked") return "確定した月の精算で使われているため削除できません。";
  if (e.reason === "month_closed" && /record a return/.test(m)) return "ロイヤリティを確定した月の記録なので削除できません。取り消すときは「返品」として記録してください。";
  if (e.reason === "month_closed" && /book it in an open month/.test(m)) return "ロイヤリティを確定した月には計上できません。計上日を確定していない月にしてください。";
  if (e.reason === "month_closed") return "確定済みの月は変更できません。翌月以降の調整で扱ってください。";
  if (/carried balance/.test(m)) return "繰越は削除できません。打ち消す場合は調整を追加してください。";
  if (/future month/.test(m)) return "まだ来ていない月には調整を入れられません。";
  if (/nothing_to_flag/.test(m)) return "この注文はすでに返金・停止済みです。画面を読み込み直してください。";
  if (/not_flagged/.test(m)) return "この注文はすでに確認済みです。画面を読み込み直してください。";
  if (/nothing_to_revoke/.test(m)) return "支払い済みでない注文の権利は停止できません。";
  if (/card orders have no provider/.test(m)) return "ダウンロードカードの注文は再確認するものがありません。";
  if (/no checkout session/.test(m)) return "決済画面が作られていない注文は再確認できません。";
  if (/account deleted/.test(m)) return "退会済みのため再確認できません。";
  if (/event is/.test(m)) return "この通知は処理済みのため再実行できません。";
  if (/published items keep price/.test(m)) return "公開後は価格・種類・販売開始日時を変えられません。文面・発送目安・販売終了だけ変更できます。";
  if (/prizes are fixed/.test(m)) return "公開したくじの賞は変更できません。";
  if (/only prizes of a draft/.test(m)) return "下書きのくじの賞だけ削除できます。";
  if (/digital prize is a lottery-only/.test(m)) return "デジタル賞には、この作品の「くじ専用」特典を選んでください。";
  if (/physical lotteries have no digital/.test(m)) return "グッズのくじにデジタル特典は入れられません。";
  if (/cannot take away more than is unsold/.test(m)) return "未販売の在庫より多くは減らせません。";
  if (/a reviewed image is required/.test(m)) return "公開には審査済みの画像が必要です。";
  if (/no stock/.test(m)) return "在庫（またはくじの賞の数）が 0 です。";
  if (/shipping fee or shipping note/.test(m)) return "送料と発送目安を入力してください。";
  if (/a lottery needs prizes/.test(m)) return "くじに賞を登録してください。";
  if (/lottery rules \(notes\)/.test(m)) return "くじのルール・注意事項を入力してください。";
  if (/every digital prize must be/.test(m)) return "デジタル賞はすべて、審査済みの「くじ専用」特典にしてください。";
  if (/already published/.test(m)) return "すでに公開されています。";
  if (/not on sale/.test(m)) return "販売中ではありません。";
  if (/store product id belongs to another item|store product id is a/.test(m)) return "このストア商品 ID はほかの商品で使われています。";
  if (/store products are for digital lotteries/.test(m)) return "ストア商品 ID はデジタル特典のくじにだけ設定できます。";
  if (/not waiting for shipment/.test(m)) return "発送待ちの注文ではありません。画面を読み込み直してください。";
  if (/no address or nothing to ship/.test(m)) return "住所が消去済みか、発送するものがありません。";
  if (/cannot change lottery_only/.test(m)) return "購入者に配布済みの特典は「くじ専用」に変更できません。";
  if (/prize of a published lottery/.test(m)) return "公開中のくじの賞になっている特典は変更できません。";
  if (e.reason === "already_void") return "このロットはすでに無効です。画面を読み込み直してください。";
  if (e.reason === "not_active") return "未使用のカードではないため無効にできません。画面を読み込み直してください。";
  if (e.reason === "not_redeemed") return "引き換え済みのカードではないため取り消せません。";
  if (e.reason === "more_than_issued") {
    const left = /\((\d+) left\)/.exec(m)?.[1];
    return `発行した枚数（無効にしたカードを除く）より多くは記録できません${left ? `（あと ${left} 枚）` : ""}。`;
  }
  if (e.reason === "more_than_sold") return "売れた枚数より多くは返品にできません。";
  if (e.reason === "batch_expired") return "有効期限より後に売れた分は記録できません（期限切れの売れ残りは数えません）。";
  if (/sold after booked/.test(m)) return "販売日は計上日と同じか、それより前の日にしてください。";
  if (e.reason === "batch_void") return "無効にしたロットには販売を記録できません（返品は記録できます）。";
  if (e.reason === "returns_exceed_sales") return "この販売を消すと返品の枚数が販売を上回ります。先に返品の記録を消してください。";
  if (/future date/.test(m)) return "今日より後の日付は記録できません。";
  if (/before the batch was issued/.test(m)) return "ロットを発行した日より前の日付は記録できません。";
  if (e.reason === "secret_changed") return "カード用の秘密鍵（CARD_CODE_SECRET）が発行時と違うため、コードを書き出せません。秘密鍵を発行時のものに戻してください。";
  if (/CARD_CODE_SECRET/.test(m)) return "カード用の秘密鍵（CARD_CODE_SECRET）がサーバーに設定されていません。";
  if (/WEB_BASE_URL/.test(m)) return "Web の URL（WEB_BASE_URL）が設定されていないため、引き換え URL を作れません。";
  if (/expires in the past/.test(m)) return "有効期限は今日以降の日付にしてください。";
  if (e.status === 429) return "操作が続いたため一時的に制限しています。少し待ってからお試しください。";
  if (/agencies_name_unique/.test(m)) return "同じ名前の事務所がすでに登録されています。";
  if (/already exists/.test(m)) return "同じ ID（URL 用 ID・販売 ID）がすでに使われています。";
  if (/read-only/.test(m)) return "販売中の作品は編集できません。先に販売停止してください。";
  if (/under review or on sale/.test(m)) return "審査中・販売中の作品に入っているトラックは編集できません。";
  if (/not_uploaded/.test(m)) return "ファイルがまだ保存先に届いていません。アップロードをやり直してください。";
  if (/size/.test(m)) return "保存されたファイルのサイズが申告と一致しません。アップロードをやり直してください。";
  if (/not a valid image/.test(m)) return "JPEG / PNG / WebP の画像ファイルを選んでください。";
  if (/30-90|preview/.test(m) && e.status === 400) return "試聴は 30〜90 秒で指定してください。";
  if (/job is/.test(m)) return "このジョブはすでに処理待ち、または処理中です。";
  if (e.status === 400) return "入力内容を確認してください。";
  if (e.status === 404) return "見つかりません（削除された可能性があります）。";
  if (e.status === 409) return "現在の状態ではこの操作はできません。";
  return "サーバーで問題が発生しました。時間をおいて再試行してください。";
}

const STATUS_LABEL: Record<string, string> = {
  draft: "下書き", review: "承認済み・公開待ち", published: "公開中", delisted: "販売停止",
  uploading: "アップロード中", queued: "処理待ち", processing: "処理中", ready: "完了", failed: "失敗",
};
export function Status({ s, label }: { s: ContentStatus | string; label?: string }) {
  return <span className={`st ${s}`}>{label ?? STATUS_LABEL[s] ?? s}</span>;
}

export const KIND_LABEL: Record<string, string> = { short: "シングル", story: "セット", sleep: "ロング", premium: "写真集＋ボイス", photobook: "写真集のみ" };
export const ROLE_LABEL: Record<StaffRole, string> = { admin: "管理者", editor: "編集", finance: "経理", support: "サポート" };
export const JOB_LABEL: Record<string, string> = { probe: "マスター検査", transcode_delivery: "配信用に変換", make_preview: "試聴を切り出し" };

/** Dates in the CMS read 「2026/12/18 14:30」 (docs/design/ui-rules.md rule 8). */
export const fmtDate = (s: string | null) =>
  s ? new Date(s).toLocaleString("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "—";
/** A calendar day: 「2026/12/18」. Takes YYYY-MM-DD (or an ISO timestamp, whose local day is shown). */
export const fmtDay = (s: string | null) => {
  if (!s) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s.replace(/-/g, "/");
  return new Date(s).toLocaleDateString("ja-JP", { year: "numeric", month: "2-digit", day: "2-digit" });
};
export const fmtDur = (ms: number | null) => (ms == null ? "—" : `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`);
export const fmtBytes = (n: number | null) =>
  n == null ? "—" : n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(2)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`;
export const yen = (n: number) => `¥${n.toLocaleString("ja-JP")}`;

/** One stacking container for all toasts on the page. */
function toastRoot(): HTMLElement {
  let el = document.getElementById("adm-toasts");
  if (!el) {
    el = document.createElement("div");
    el.id = "adm-toasts";
    el.className = "toasts";
    document.body.appendChild(el);
  }
  return el;
}

/** Small transient message (success or error). */
export function useToast() {
  const [toast, setToast] = useState<{ text: string; err: boolean } | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);
  const node =
    toast && typeof document !== "undefined"
      ? createPortal(
          <div className={`toast${toast.err ? " err" : ""}`} role={toast.err ? "alert" : "status"}>
            {toast.text}
          </div>,
          toastRoot(),
        )
      : null;
  return {
    node,
    ok: (text: string) => setToast({ text, err: false }),
    fail: (e: unknown) => setToast({ text: adminErrorText(e), err: true }),
    /** A message decided on this screen (no server error to translate). */
    warn: (text: string) => setToast({ text, err: true }),
  };
}

/** Runs an async action with a busy flag; reports errors through the toast. */
export function useAction(toast: ReturnType<typeof useToast>) {
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(
    async (key: string, fn: () => Promise<unknown>, okText?: string) => {
      setBusy(key);
      try {
        await fn();
        if (okText) toast.ok(okText);
        return true;
      } catch (e) {
        toast.fail(e);
        return false;
      } finally {
        setBusy(null);
      }
    },
    [toast],
  );
  return { busy, run };
}

/**
 * A product's square artwork placeholder in CMS lists (ADR-0042 §3: 1:1, radius 8). The summaries carry no
 * image, so it is a glow in a colour derived from the seed (the same work keeps the same colour). No purple.
 */
export function ArtThumb({ seed }: { seed: string }) {
  // same colour as the work shows in the store and the app (ADR-0042 §3)
  return <span className="art" aria-hidden="true" style={{ "--art": jacketTone(seed).glow } as CSSProperties} />;
}

export function PageHead({ title, crumbs, children }: { title: ReactNode; crumbs?: { href: string; label: string }[]; children?: ReactNode }) {
  return (
    <div className="adm-head">
      <div>
        {crumbs?.length ? (
          <nav className="crumbs" aria-label="パンくず">
            {/* M07: a slash only between links, not after the last one (the page title follows on its own line). */}
            {crumbs.map((c, i) => (
              <span key={c.href}>
                {i ? <span aria-hidden="true">/ </span> : null}
                <a href={c.href}>{c.label}</a>
              </span>
            ))}
          </nav>
        ) : null}
        <h1>{title}</h1>
      </div>
      {children ? <div className="btn-row">{children}</div> : null}
    </div>
  );
}

/**
 * Help text (docs/design/ui-rules.md rule 9): the first line is always visible; the rest opens with
 * 「説明を見る」. `field` is for the note under a form field (hint size). Important irreversible or expiry
 * notices are not help: they are a `.note.caution` band.
 */
export function Help({ lead, children, field, id }: { lead: ReactNode; children?: ReactNode; field?: boolean; id?: string }) {
  return (
    <div className={field ? "help field-help" : "help"} id={id}>
      <p className={field ? "hint" : "sub"}>{lead}</p>
      {children ? (
        <details>
          <summary>説明を見る</summary>
          <div className="help-more">{children}</div>
        </details>
      ) : null}
    </div>
  );
}

/** The same test-environment band on every screen (rule 9): a grey notice, one wording. */
export function TestEnvNote() {
  return <p className="note env">テスト環境です。サンドボックス（テスト決済）の注文で集計しています。</p>;
}

export function Loading({ error }: { error?: unknown }) {
  if (error) return <p className="note warn">{adminErrorText(error)}</p>;
  return (
    <div className="center" role="status">
      <div className="spinner" />
      <p className="sub">読み込み中…</p>
    </div>
  );
}
