"use client";
import {
  type AdminBillingAttention,
  type AdminBillingEvent,
  type AdminOrderDetail,
  type AdminOrderPage,
  type AdminOrderSummary,
  billingNoteText,
  EVENT_STATUS_LABEL,
  GIFT_STATE_LABEL,
  type GiftState,
  ORDER_STATE_LABEL,
  type OrderState,
  ORDER_PROVIDER_LABEL,
  REFUND_MAX_PLAYED_RATIO,
  REFUND_REASON_LABEL,
  REFUND_WINDOW_DAYS,
} from "@mimii/domain";
import { useSearchParams } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { Ja } from "../Ja";
import { setTabParam, Tabs } from "./Tabs";
import { adm, fmtDate, Help, hasRole, Loading, PageHead, Status, useAction, useAdmin, useMe, useToast, yen } from "./ui";

const STATE_TONE: Record<OrderState, string> = {
  created: "review", pending: "review", paid: "ok", partially_refunded: "review",
  failed: "draft", canceled: "draft", refunded: "ng", revoked: "ng",
};
const EVENT_TONE: Record<AdminBillingEvent["status"], string> = { received: "review", processing: "review", done: "ok", retry: "review", dead: "ng" };
const OrderStatus = ({ o }: { o: Pick<AdminOrderSummary, "state" | "needsReview"> }) => (
  <span className="stack-inline">
    <Status s={STATE_TONE[o.state]} label={ORDER_STATE_LABEL[o.state]} />
    {o.needsReview ? <Status s="ng" label="要確認" /> : null}
  </span>
);
const money = (o: Pick<AdminOrderSummary, "amount" | "currency">) => (o.amount == null ? "—" : o.currency === "JPY" ? yen(o.amount) : `${o.amount} ${o.currency}`);
const isSupportNote = (e: AdminBillingEvent) => e.status === "done" && !!e.note && (e.note.startsWith("rejected:") || e.note === "transfer_needs_support");

/** Server-written review notes are short English codes; show them in Japanese (operator notes pass through). */
const REVIEW_NOTE_JA: [RegExp, string][] = [
  [/gift canceled before it was received: refund /g, "受け取り前にプレゼントが取り消された。全額返金："],
  [/duplicate payment: refund /g, "二重の支払い。返金："],
  [/amount mismatch/g, "金額が一致しない"],
  [/ownership conflict/g, "別アカウントで購入済みの取引"],
  [/oversold: paid after the reservation lapsed and nothing is left; refund/g, "在庫の確保が切れた後の支払いで在庫なし。返金"],
  [/shipping address missing/g, "発送先住所がない"],
  [/ after shipping/g, "（発送後）"],
];
const reviewNoteText = (note: string) => REVIEW_NOTE_JA.reduce((t, [re, ja]) => t.replace(re, ja), note);

/** Counts that need a person; shown on the dashboard and on the orders page. */
const MARK_STATE = { queued: "作成待ち", ready: "作成済み", failed: "作成に失敗（自動で再試行）", purged: "削除済み（返金・取消・退会）" } as const;

export function BillingAttentionCards() {
  const { data } = useAdmin<AdminBillingAttention>("billing/attention");
  if (!data) return null;
  // Each card says what the number means and what to do, in plain words (no store jargon needed).
  // M10: 0 is faint; a to-do is yellow, a stopped notification (an error) red; "wait only" stays plain.
  const card = (n: number, label: string, help: string, href: string, tone: "alert" | "todo" | "" = "todo") => (
    <a className={`stat${n === 0 ? " zero" : tone ? ` ${tone}` : ""}`} href={href}>
      <b>{n}</b>
      <span>{label}</span>
      <small>{help}</small>
    </a>
  );
  return (
    <div className="cards">
      {card(data.needsReview, "要確認の注文", "開いて扱いを決めます", "/admin/orders?review=1")}
      {card(data.deadEvents, "停止した決済通知", "開いて再実行します", "/admin/orders?tab=events&status=dead", "alert")}
      {card(data.supportEvents, "サポート対応が必要な通知", "内容を見て対応します", "/admin/orders?tab=events&status=support")}
      {card(data.retryEvents, "再試行待ちの通知", "自動でやり直します（待つだけ）", "/admin/orders?tab=events&status=retry", "")}
      {card(data.staleCheckouts, "1時間以上 支払い待ちの Web 注文", "多くは自然に期限切れになります", "/admin/orders?state=pending&provider=stripe", "")}
    </div>
  );
}

/**
 * The same counts as the dashboard tiles, as one line (UI review M52): only what needs doing, each a link to the
 * list it opens. The orders list starts right below instead of on the second screen of a phone.
 */
function BillingAttentionLine() {
  const { data } = useAdmin<AdminBillingAttention>("billing/attention");
  if (!data) return null;
  const items = [
    { n: data.needsReview, label: "要確認", href: "/admin/orders?review=1", tone: "review" },
    { n: data.deadEvents, label: "停止した通知", href: "/admin/orders?tab=events&status=dead", tone: "ng" },
    { n: data.supportEvents, label: "サポート対応", href: "/admin/orders?tab=events&status=support", tone: "review" },
    { n: data.retryEvents, label: "再試行待ち", href: "/admin/orders?tab=events&status=retry", tone: "draft" },
    { n: data.staleCheckouts, label: "支払い待ち（1時間以上）", href: "/admin/orders?state=pending&provider=stripe", tone: "draft" },
  ].filter((x) => x.n > 0);
  return (
    <p className="attention-line" role="status">
      {items.length === 0 ? <span className="sub">対応が必要な注文・通知はありません。</span> : items.map((x) => (
        <a key={x.label} href={x.href}><Status s={x.tone} label={`${x.label} ${x.n}`} /></a>
      ))}
    </p>
  );
}

export function OrdersView() {
  const params = useSearchParams();
  const [tab, setTab] = useState<"orders" | "events">(params.get("tab") === "events" ? "events" : "orders");
  const choose = (t: "orders" | "events") => {
    setTab(t);
    setTabParam(t, "orders", ["status", "review", "state", "provider", "q"]);
  };
  return (
    <>
      <PageHead title="注文・返金" />
      <Help lead="注文を調べ、「要確認」の注文の扱いを決め、止まった通知を再実行します。">
        <p>返金そのものは App Store Connect・Google Play Console・Stripe ダッシュボードで行います。返金の通知が届くと、その注文の権利は自動で止まります（返金済みの注文が復活することはありません）。</p>
        <p>「要確認」は、一部返金などで自動では判断できない注文です。</p>
      </Help>
      <BillingAttentionLine />
      <Tabs label="表示" value={tab} onChange={choose} items={[{ key: "orders", label: "注文" }, { key: "events", label: "決済会社からの通知" }]}>
        {tab === "orders" ? <OrderSearch initial={params} /> : <EventList initialStatus={params.get("status")} />}
      </Tabs>
    </>
  );
}

function OrderSearch({ initial }: { initial: URLSearchParams }) {
  const [form, setForm] = useState({
    q: initial.get("q") ?? "",
    state: initial.get("state") ?? "",
    provider: initial.get("provider") ?? "",
    review: initial.get("review") === "1",
  });
  const [query, setQuery] = useState(form);
  const [pages, setPages] = useState<AdminOrderPage[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);

  const qs = (cursor?: string) => {
    const p = new URLSearchParams();
    if (query.q.trim()) p.set("q", query.q.trim());
    if (query.state) p.set("state", query.state);
    if (query.provider) p.set("provider", query.provider);
    if (query.review) p.set("review", "1");
    if (cursor) p.set("cursor", cursor);
    const s = p.toString();
    return s ? `orders?${s}` : "orders";
  };
  const load = async (cursor?: string) => {
    setLoading(true);
    try {
      const page = await adm<AdminOrderPage>("GET", qs(cursor));
      setPages((prev) => (cursor ? [...prev, page] : [page]));
      setError(null);
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, [query]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setQuery(form);
  };
  const items = pages.flatMap((p) => p.items);
  const next = pages[pages.length - 1]?.nextCursor ?? null;

  return (
    <>
      <form className="roy-tools order-search" onSubmit={submit} role="search">
        <label className="visually-hidden" htmlFor="order-q">注文を検索</label>
        <input id="order-q" className="input sm" type="search" value={form.q} onChange={(e) => setForm({ ...form, q: e.target.value })}
          placeholder="メール・問い合わせ ID・注文 ID など" aria-describedby="order-q-help" />
        <label className="visually-hidden" htmlFor="order-state">状態</label>
        <select id="order-state" className="input sm" value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value })}>
          <option value="">すべての状態</option>
          {Object.entries(ORDER_STATE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <label className="visually-hidden" htmlFor="order-provider">決済</label>
        <select id="order-provider" className="input sm" value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })}>
          <option value="">すべての決済</option>
          <option value="apple">{ORDER_PROVIDER_LABEL.apple}</option>
          <option value="google">{ORDER_PROVIDER_LABEL.google}</option>
          <option value="stripe">{ORDER_PROVIDER_LABEL.stripe}</option>
          <option value="card">{ORDER_PROVIDER_LABEL.card}</option>
        </select>
        <label className="toggle">
          <input type="checkbox" checked={form.review} onChange={(e) => setForm({ ...form, review: e.target.checked })} /> 要確認のみ
        </label>
        <button type="submit" className="btn small">検索</button>
      </form>
      <Help field id="order-q-help" lead="メール（前方一致）・問い合わせ ID・注文 ID・取引 ID・写真集の購入コードで検索できます。">
        <p>メールは前方一致、そのほかの ID は完全一致です。取引 ID は pi_… / cs_… やストアの取引 ID です。</p>
        <p>問い合わせ ID はアプリの「お問い合わせ」に表示される英数字（例：1a2b3c4d-202612121530）です。</p>
        <p>写真集の購入コード（例：K7Q2-M9XD）は、流出した写真から読み取ったコードで購入者の注文を探すときに使います（読み取り手順は運営者向け手順書）。</p>
        <p>検索した記録は操作ログに残ります（検索語そのものは残しません）。</p>
      </Help>
      {error ? <Loading error={error} /> : !pages.length ? <Loading /> : (
        <section className="panel">
          <table className="t">
            <thead>
              <tr><th scope="col">注文日時</th><th scope="col">作品</th><th scope="col">購入者</th><th scope="col">決済</th><th scope="col" className="num">金額</th><th scope="col">状態</th><th scope="col"><span className="visually-hidden">詳細</span></th></tr>
            </thead>
            <tbody>
              {items.map((o) => (
                // M55: the whole row opens the order (the title stays the keyboard / screen reader link); 「›」 at the end shows it.
                <tr key={o.id} className="row-link" onClick={(e) => { if (!(e.target as HTMLElement).closest("a, button")) location.href = `/admin/orders/${o.id}`; }}>
                  <td className="sub nowrap">{fmtDate(o.createdAt)}</td>
                  <td className="col-title"><a className="title" href={`/admin/orders/${o.id}`}><Ja>{o.productTitle}</Ja></a><div className="sub">{o.castName}</div></td>
                  <td className="sub">{o.userEmail ?? (o.userId ? "—" : "退会済み")}</td>
                  <td className="sub nowrap">{ORDER_PROVIDER_LABEL[o.provider]}</td>
                  <td className="num">{money(o)}</td>
                  <td><OrderStatus o={o} />{o.recheckPending ? <div className="sub">再確認待ち</div> : null}</td>
                  <td className="row-go"><a href={`/admin/orders/${o.id}`} tabIndex={-1} aria-hidden="true">›</a></td>
                </tr>
              ))}
            </tbody>
          </table>
          {items.length === 0 ? <p className="empty">該当する注文はありません。</p> : null}
          {next ? (
            <div className="btn-row">
              <button type="button" className="btn ghost small" disabled={loading} onClick={() => load(next)}>{loading ? "読み込み中…" : "さらに表示"}</button>
            </div>
          ) : null}
        </section>
      )}
    </>
  );
}

const EVENT_FILTERS = [
  { key: "attention", label: "対応が必要なもの" },
  { key: "dead", label: "停止" },
  { key: "retry", label: "再試行待ち" },
  { key: "support", label: "サポート対応" },
] as const;

function EventList({ initialStatus }: { initialStatus: string | null }) {
  const [status, setStatus] = useState<string>(EVENT_FILTERS.some((f) => f.key === initialStatus) ? (initialStatus as string) : "attention");
  const { data, error, reload } = useAdmin<{ items: AdminBillingEvent[] }>(`billing-events?status=${status}`);
  const toast = useToast();
  const act = useAction(toast);
  return (
    <>
      {toast.node}
      <div className="chips" role="group" aria-label="通知の種類">
        {EVENT_FILTERS.map((f) => (
          <button key={f.key} type="button" className="chip" aria-pressed={status === f.key} onClick={() => setStatus(f.key)}>{f.label}</button>
        ))}
      </div>
      <Help field lead="「停止」は原因（商品 ID の登録漏れなど）を直してから「再実行」します。">
        <p>通知は受け取った順に自動で処理し、失敗したものは間隔を空けて最大 8 回まで再試行します。それでも処理できないと「停止」になります。</p>
        <p>「サポート対応」は処理は終わったものの人の判断が要る通知です（登録のない商品、別アカウントへの移行など）。</p>
      </Help>
      {!data ? <Loading error={error} /> : <EventsTable events={data.items} onRequeue={(e) => act.run(`rq:${e.eventId}`, async () => {
        await adm("POST", "billing-events/requeue", { provider: e.provider, eventId: e.eventId });
        await reload();
      }, "再実行の待ち行列に入れました。1 分以内に処理されます。")} busy={act.busy} />}
    </>
  );
}

function EventsTable({ events, onRequeue, busy, showOrder = true, title }: { events: AdminBillingEvent[]; onRequeue?: (e: AdminBillingEvent) => void; busy?: string | null; showOrder?: boolean; title?: string }) {
  // M56: with a title (the order page) the list sits in a panel with its heading, like the other sections.
  const head = title ? <div className="panel-head"><h2>{title}</h2></div> : null;
  if (events.length === 0) return title ? <section className="panel">{head}<p className="empty">該当する通知はありません。</p></section> : <p className="empty">該当する通知はありません。</p>;
  return (
    <section className="panel">
      {head}
      <table className="t">
        <thead>
          <tr>
            <th scope="col">受信</th><th scope="col">通知</th><th scope="col">状態</th><th scope="col">内容</th>
            {showOrder ? <th scope="col">注文</th> : null}
            {onRequeue ? <th scope="col"><span className="visually-hidden">操作</span></th> : null}
          </tr>
        </thead>
        <tbody>
          {events.map((e) => (
            <tr key={`${e.provider}:${e.eventId}`}>
              <td className="sub">{fmtDate(e.receivedAt)}</td>
              <td><span className="mono small">{e.eventType}</span><div className="sub">{ORDER_PROVIDER_LABEL[e.provider]}・<span className="mono">{e.eventId}</span></div></td>
              <td>
                <Status s={isSupportNote(e) ? "ng" : EVENT_TONE[e.status]} label={isSupportNote(e) ? "要対応" : EVENT_STATUS_LABEL[e.status]} />
                {e.attempts > 1 || e.status !== "done" ? <div className="sub">{e.attempts} 回目{e.status === "retry" ? `・次回 ${fmtDate(e.nextAttemptAt)}` : ""}</div> : null}
              </td>
              <td>{billingNoteText(e.note) || "—"}{e.note && billingNoteText(e.note) !== e.note ? <div className="sub mono">{e.note}</div> : null}</td>
              {showOrder ? <td>{e.orderId ? <a href={`/admin/orders/${e.orderId}`}>開く</a> : <span className="sub">—</span>}</td> : null}
              {onRequeue ? (
                <td className="num">
                  {e.status === "dead" || e.status === "retry" ? (
                    <button type="button" className="btn ghost small" disabled={busy === `rq:${e.eventId}`} onClick={() => onRequeue(e)}>再実行</button>
                  ) : null}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

export function OrderView({ id }: { id: string }) {
  const me = useMe();
  const { data, error, reload } = useAdmin<AdminOrderDetail>(`orders/${id}`);
  const toast = useToast();
  const act = useAction(toast);
  if (!data) return <Loading error={error} />;
  const o = data;
  const canRecheck = !!o.userId && o.provider !== "card" && (o.provider !== "stripe" || !!o.providerSessionId);
  return (
    <>
      {toast.node}
      <PageHead title={<>注文：<Ja>{o.productTitle}</Ja></>} crumbs={[{ href: "/admin/orders", label: "注文・返金" }]}>
        {canRecheck ? (
          <button type="button" className="btn ghost" disabled={o.recheckPending || act.busy === "recheck"}
            onClick={() => act.run("recheck", async () => { await adm("POST", `orders/${o.id}/recheck`); await reload(); }, "再確認を依頼しました。1 分以内に決済会社へ問い合わせます。")}>
            {o.recheckPending ? "再確認待ち…" : "決済会社に再確認"}
          </button>
        ) : null}
      </PageHead>
      <div className="stack-inline order-head"><OrderStatus o={o} /><span className="sub">{o.castName}・{ORDER_PROVIDER_LABEL[o.provider]}・{o.environment === "sandbox" ? "サンドボックス" : "本番"}</span></div>

      {o.needsReview ? <ReviewPanel o={o} canRevoke={hasRole(me, "finance")} onDone={reload} toast={toast} /> : null}

      <div className="cols">
        <section className="panel">
          <div className="panel-head"><h2>注文</h2></div>
          <dl className="kv">
            <dt>金額</dt><dd>{money(o)}</dd>
            <dt>購入者</dt><dd>{o.userEmail ?? (o.userId ? "—" : "退会済み（記録は匿名で保存）")}{o.userId ? <div className="sub mono">{o.userId}</div> : null}</dd>
            <dt>注文日時</dt><dd>{fmtDate(o.createdAt)}</dd>
            <dt>支払い</dt><dd>{fmtDate(o.paidAt)}</dd>
            <dt>返金・取消</dt><dd>{fmtDate(o.refundedAt)}</dd>
            <dt>注文 ID</dt><dd className="mono">{o.id}</dd>
            <dt>取引 ID</dt><dd className="mono">{o.externalTxId ?? "—"}</dd>
            {o.provider === "stripe" ? <><dt>決済セッション</dt><dd className="mono">{o.providerSessionId ?? "—"}</dd></> : null}
            {o.reviewNote ? <><dt>確認メモ</dt><dd>{reviewNoteText(o.reviewNote)}</dd></> : null}
            {o.reviewedAt ? <><dt>確認</dt><dd>{fmtDate(o.reviewedAt)}・{o.reviewedByEmail ?? "—"}</dd></> : null}
            {o.gift ? <><dt>プレゼント</dt><dd>{`贈った人：${o.gift.buyerEmail ?? "退会済み"}・状態：${GIFT_STATE_LABEL[o.gift.state as GiftState] ?? o.gift.state}`}<div className="sub">{`返金は贈った人のカードへ。受け取り：${o.gift.claimedAt ? fmtDate(o.gift.claimedAt) : "まだ"}・取り消し：${o.gift.canceledAt ? fmtDate(o.gift.canceledAt) : "なし"}・期限：${fmtDate(o.gift.expiresAt)}`}</div></dd></> : null}
            {o.photobookMark ? <><dt>写真集の購入コード</dt><dd><span className="mono">{o.photobookMark.code}</span><div className="sub">{MARK_STATE[o.photobookMark.state]}・透かし入りの写真 {o.photobookMark.copies} 枚</div></dd></> : null}
            {o.recheckedAt ? <><dt>再確認</dt><dd>{fmtDate(o.recheckedAt)}・{billingNoteText(o.recheckNote) || o.recheckNote}</dd></> : null}
          </dl>
        </section>
        <section className="panel">
          <div className="panel-head"><h2>この注文で付与した権利</h2></div>
          <table className="t">
            <thead><tr><th scope="col">トラック</th><th scope="col">状態</th></tr></thead>
            <tbody>
              {o.items.map((i) => (
                <tr key={i.trackId}>
                  <td>{i.title}{i.alsoOwnedElsewhere ? <div className="sub">別の注文でも所有</div> : null}</td>
                  <td>
                    {!i.grantedAt ? <Status s="draft" label="未付与" /> : i.revokedAt ? <Status s="ng" label={`停止 ${fmtDate(i.revokedAt)}`} /> : <Status s="ok" label="再生可" />}
                    {i.revokedReason ? <div className="sub">{i.revokedReason}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="hint">有効なオフライン再生ライセンス：{o.activeLicenses} 件（権利を止めると、端末は次回オンライン時に失効を受け取ります）。</p>
        </section>
      </div>

      <RefundGuidePanel o={o} />

      <EventsTable events={o.events} showOrder={false} title="決済通知の履歴" />
    </>
  );
}

function ReviewPanel({ o, canRevoke, onDone, toast }: { o: AdminOrderDetail; canRevoke: boolean; onDone: () => Promise<void>; toast: ReturnType<typeof useToast> }) {
  const act = useAction(toast);
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState(false);
  const why =
    o.state === "partially_refunded"
      ? "一部返金がありました。権利は自動では止めていません。"
      : /ownership/.test(o.reviewNote ?? "")
        ? "この取引は別のアカウントですでに使われています。自動では移していません。"
        : /payout report refund/.test(o.reviewNote ?? "")
          ? "支払レポートに返金があります（返金の通知は届いていません）。決済会社の管理画面で返金を確かめてください。"
        : /amount/.test(o.reviewNote ?? "")
          ? "支払額が作品の価格と一致しません。"
          : "自動では判断できない注文です。";
  const send = (decision: "keep" | "revoke") =>
    act.run(decision, async () => {
      await adm("POST", `orders/${o.id}/review`, { decision, note });
      setNote("");
      setConfirm(false);
      await onDone();
    }, decision === "keep" ? "権利を残して確認済みにしました。" : "この注文の権利を停止しました。");
  const noteOk = note.trim().length >= 5;
  return (
    <section className="panel review-panel" aria-labelledby="review-h">
      <div className="panel-head"><h2 id="review-h">要確認：{why}</h2></div>
      <p className="sub">決済会社側の返金額・問い合わせ内容を確認し、判断の理由を残してください。理由は操作ログに保存されます。</p>
      <div className="form">
        <label htmlFor="review-note">判断の理由（5 文字以上）</label>
        <textarea id="review-note" className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="例：一部返金 ¥330 は付属特典分。作品の提供は継続" />
        {!noteOk ? <p className="hint">理由を 5 文字以上入力すると、下のボタンを押せるようになります。</p> : null}
        <div className="btn-row">
          <button type="button" className="btn" disabled={!noteOk || act.busy !== null} onClick={() => send("keep")}>権利を残して確認済みにする</button>
          <span className="hint">購入者はこれまでどおり再生できます。</span>
        </div>
        {canRevoke ? (
          <div className="btn-row">
            <label className="confirm"><input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> 権利停止は取り消せないことを確認した</label>
            <button type="button" className="btn danger" disabled={!noteOk || !confirm || act.busy !== null} onClick={() => send("revoke")}>この注文の権利を停止</button>
          </div>
        ) : (
          <p className="hint">権利の停止は経理・管理者が行います。</p>
        )}
      </div>
    </section>
  );
}

/**
 * Refund policy facts for support staff (ADR-0024). Staff decide; the refund itself is made in the
 * provider's dashboard and its notification closes access. Shown for every order, decided by no button.
 */
function RefundGuidePanel({ o }: { o: AdminOrderDetail }) {
  const g = o.refundGuide;
  const pct = (r: number) => `${Math.floor(r * 100)}%`;
  return (
    <section className="panel" aria-labelledby="refund-guide">
      <div className="panel-head">
        <h2 id="refund-guide">返金の目安（利用規約）</h2>
        {g.handledBy === "store" ? <Status s="draft" label="ストアが判断" />
          : g.giftRefundDue ? <Status s="review" label="全額を返金する" />
          : g.accidental === "eligible" ? <Status s="ok" label="誤購入の返金の条件を満たす" />
          : <Status s="draft" label="誤購入の返金の条件を満たさない" />}
      </div>
      {g.giftRefundDue ? (
        <p className="note">贈った方が、相手が受け取る前にプレゼントを取り消しました。誤購入の条件に関係なく、Stripe のダッシュボードで全額を返金してください。返金の通知が届くまで、この注文は「確認済み」にできません。</p>
      ) : null}
      {g.handledBy === "store" ? (
        <p className="note">{ORDER_PROVIDER_LABEL[o.provider]}の購入は、ストアが返金を判断します（運営からは返金も、返金を断ることもできません）。購入者にはストアでの手続きを案内してください。ストアが返金すると、その通知で再生できなくなります。</p>
      ) : (
        <p className="sub">
          原則として返品・返金はできません。例外は (1) 作品の不具合でサポートでも解決できない場合（期間に関係なく）と、
          (2) 誤購入：購入日を含めて {REFUND_WINDOW_DAYS} 日以内・ファイルを保存していない・再生が {pct(REFUND_MAX_PLAYED_RATIO)} 未満、のすべてを満たす場合です。
          返金は Stripe のダッシュボードで行います。返金した作品は再生できなくなります。
        </p>
      )}
      <dl className="kv">
        <dt>購入日から</dt>
        <dd>{g.day === null ? "—（支払い前）" : `${g.day} 日目`}{g.deadline && g.handledBy === "operator" ? <div className="sub">誤購入の申し出の期限：{fmtDate(g.deadline)}</div> : null}</dd>
        <dt>ファイルの保存</dt><dd>{g.filesSaved === 0 ? "なし" : `${g.filesSaved} 回`}</dd>
        <dt>再生</dt>
        <dd>
          {g.playedRatio === null ? "—（音声なし）" : pct(g.playedRatio)}
          {g.playedRatio === null ? null : <div className="sub">最後に聴いた位置からの目安です（オフライン再生は反映が遅れることがあります）。</div>}
          {g.photobookViewingUnknown ? <div className="sub">写真集の閲覧は記録していません。購入者の申し出から判断してください。</div> : null}
        </dd>
        <dt>この購入者の過去の返金</dt><dd>{g.pastRefunds === 0 ? "なし" : `${g.pastRefunds} 件`}{g.pastRefunds >= 2 ? <div className="sub">返金が続いている場合は、誤購入の返金をお断りできます。</div> : null}</dd>
      </dl>
      {g.handledBy === "operator" && g.reasons.length > 0 ? (
        <ul className="sub">
          {g.reasons.map((r) => <li key={r}>{REFUND_REASON_LABEL[r]}</li>)}
        </ul>
      ) : null}
    </section>
  );
}
