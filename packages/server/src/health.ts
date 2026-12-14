import type { BillingEnvironment } from "@mimii/domain";
import type { Db } from "./db";

/**
 * Monitoring (release gate「監視」, ADR-0014).
 *
 * - `checkHealth`: liveness for an uptime monitor. Public, so it says only ok / not ok and how long
 *   the database took — no versions, hosts or error text.
 * - `opsStatus`: what needs a person. Behind CRON_SECRET. Each alert has a severity: `page` (money
 *   or access is affected now) or `ticket` (look at it today). Thresholds are deliberately simple.
 */
export interface HealthResult {
  ok: boolean;
  checks: { database: { ok: boolean; ms: number } };
}

export async function checkHealth(db: Db, timeoutMs = 2000): Promise<HealthResult> {
  const t0 = Date.now();
  const ok = await Promise.race([
    db.query("select 1").then(() => true, () => false),
    new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs)),
  ]);
  return { ok, checks: { database: { ok, ms: Date.now() - t0 } } };
}

export type OpsSeverity = "page" | "ticket";
export interface OpsAlert {
  code: string;
  severity: OpsSeverity;
  count: number;
  message: string;
}
export interface OpsStatus {
  ok: boolean;
  environment: BillingEnvironment;
  alerts: OpsAlert[];
  /** Raw counts, also when zero, so a dashboard can graph them. */
  counts: Record<string, number>;
}

/** Threshold minutes; exported for the runbook and tests. */
export const OPS_THRESHOLDS = {
  /** Webhook queue: something received or waiting to retry for longer than this is stuck. */
  inboxStuckMinutes: 15,
  /** Web checkouts paid at Stripe are reconciled within ~11 minutes (ADR-0012). */
  checkoutStaleMinutes: 60,
  /** Media jobs are leased; one still processing after this has lost its worker. */
  jobStuckMinutes: 60,
  /** Account deletion is processed inline; a request left open this long failed somewhere. */
  deletionStuckMinutes: 60,
  /** Notifications: the worker runs every 5 minutes; a due delivery waiting longer means it is not running. */
  notifyBacklogMinutes: 30,
} as const;

export async function opsStatus(db: Db, env: BillingEnvironment): Promise<OpsStatus> {
  const t = OPS_THRESHOLDS;
  const r = (
    await db.query(
      `select
         (select count(*) from public.billing_events where environment = $1 and status = 'dead') as dead_events,
         (select count(*) from public.billing_events where environment = $1 and status in ('received','retry','processing')
             and received_at < now() - make_interval(mins => $2)) as stuck_events,
         (select count(*) from public.orders where environment = $1 and needs_review) as needs_review,
         (select count(*) from public.orders where environment = $1 and provider = 'stripe' and state in ('created','pending')
             and created_at < now() - make_interval(mins => $3) and created_at > now() - interval '2 days') as stale_checkouts,
         (select count(*) from public.media_jobs where state = 'failed' and updated_at > now() - interval '7 days') as failed_jobs,
         (select count(*) from public.media_jobs where state = 'processing' and coalesce(locked_at, updated_at) < now() - make_interval(mins => $4)) as stuck_jobs,
         (select count(*) from public.account_deletions where state = 'failed'
             or (state = 'requested' and requested_at < now() - make_interval(mins => $5))) as stuck_deletions,
         (select count(*) from public.notification_deliveries where state = 'queued'
             and scheduled_at < now() - make_interval(mins => $6)) as notify_backlog,
         (select count(*) from public.notification_deliveries where state in ('failed','unknown')
             and updated_at > now() - interval '1 day') as notify_failed`,
      [env, t.inboxStuckMinutes, t.checkoutStaleMinutes, t.jobStuckMinutes, t.deletionStuckMinutes, t.notifyBacklogMinutes],
    )
  ).rows[0] as Record<string, unknown>;
  const counts = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v ?? 0)]));
  const rules: [string, OpsSeverity, string][] = [
    ["dead_events", "page", "決済通知の処理が止まっています（管理画面「注文・返金」→ 決済通知）"],
    ["stuck_events", "page", `決済通知が ${t.inboxStuckMinutes} 分以上処理されていません（cron が動いているか確認）`],
    ["stuck_deletions", "page", "退会の処理が完了していません（個人データが残っている可能性）"],
    ["stale_checkouts", "ticket", `Web の決済が ${t.checkoutStaleMinutes} 分以上確定していません`],
    ["needs_review", "ticket", "要確認の注文があります"],
    ["stuck_jobs", "ticket", `音源の変換が ${t.jobStuckMinutes} 分以上止まっています（変換ワーカーを確認）`],
    ["failed_jobs", "ticket", "音源・写真・購入特典の変換に失敗したものがあります（7 日以内。購入者用の透かし入りコピーを含む）"],
    ["notify_backlog", "ticket", `新作のお知らせが ${t.notifyBacklogMinutes} 分以上送信されていません（通知 cron を確認）`],
    ["notify_failed", "ticket", "新作のお知らせの送信に失敗したものがあります（24 時間以内）"],
  ];
  const alerts = rules.filter(([k]) => (counts[k] ?? 0) > 0).map(([code, severity, message]) => ({ code, severity, count: counts[code] ?? 0, message }));
  return { ok: !alerts.some((a) => a.severity === "page"), environment: env, alerts, counts };
}
