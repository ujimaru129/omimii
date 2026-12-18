import {
  EMAIL_NOTICE_BATCH,
  EMAIL_NOTICE_MAX_ATTEMPTS,
  EMAIL_NOTICE_WINDOW_HOURS,
  type EmailNoticeItem,
  type EmailNoticeKind,
  emailNoticeContent,
  type EmailSettings,
  EmailSettingsUpdate,
} from "@mimii/domain";
import { createHash } from "node:crypto";
import type { ApiDeps } from "./api";
import { requireUser } from "./auth";
import type { Db } from "./db";
import { AppError } from "./errors";
import { handle, json, readJson, type Handler } from "./http";
import { rateLimit } from "./ratelimit";

/**
 * Order e-mails (ADR-0033, FEATURE_EMAIL_NOTICES). The queue is filled by database triggers when a gift
 * is received / sent back or goods ship; this worker sends what is due, one e-mail per user per run.
 * Push goes first: the claim cancels an e-mail whose push went out and holds one whose push is still
 * waiting. Addresses are read when sending and are never logged or stored in the queue.
 */
export type EmailSettingsDeps = Pick<ApiDeps, "db" | "log" | "verifyJwt" | "emailNoticesEnabled" | "giftsEnabled" | "shopGoodsEnabled" | "shopLotteryEnabled">;

function enabled(deps: Pick<ApiDeps, "emailNoticesEnabled">) {
  if (!deps.emailNoticesEnabled) throw new AppError("not_found", "e-mail notices are not enabled", undefined, "feature_disabled");
}

async function loadEmailSettings(deps: EmailSettingsDeps, userId: string): Promise<EmailSettings> {
  const shop = deps.shopGoodsEnabled === true || deps.shopLotteryEnabled === true;
  const r = await deps.db.query<{ updates: boolean; has_address: boolean; sent_gift: boolean }>(
    `select coalesce((select p.updates from public.email_prefs p where p.user_id = $1), true) as updates,
            exists (select 1 from auth.users u where u.id = $1 and u.email is not null and u.email <> '') as has_address,
            $2 and exists (select 1 from public.gifts g where g.buyer_id = $1) as sent_gift`,
    [userId, deps.giftsEnabled === true],
  );
  const row = r.rows[0];
  return { updates: row?.updates ?? true, hasAddress: row?.has_address ?? false, applies: shop || row?.sent_gift === true };
}

/** GET /v1/account/email-settings */
export function getEmailSettings(deps: EmailSettingsDeps): Handler {
  return handle(async (req) => {
    enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    return json(await loadEmailSettings(deps, user.id));
  }, deps.log);
}

/** PUT /v1/account/email-settings — turning e-mails off also drops what is already queued. */
export function putEmailSettings(deps: EmailSettingsDeps): Handler {
  return handle(async (req) => {
    enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    const body = await readJson(req, EmailSettingsUpdate);
    await rateLimit(deps.db, "emailSettings", user.id);
    await deps.db.query(
      `insert into public.email_prefs(user_id, updates) values ($1, $2)
       on conflict (user_id) do update set updates = excluded.updates, updated_at = now()`,
      [user.id, body.updates],
    );
    if (!body.updates) {
      await deps.db.query(
        "update public.email_notifications set state = 'cancelled', reason = 'disabled', updated_at = now() where user_id = $1 and state = 'queued'",
        [user.id],
      );
    }
    return json(await loadEmailSettings(deps, user.id));
  }, deps.log);
}

// ------------------------------------------------------------------------------------- senders
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  /** Same key for the same e-mail: a retry after a timeout is not delivered twice by the service. */
  idempotencyKey: string;
}

export type EmailSendResult =
  | { status: "ok"; id: string }
  /** The service refused this e-mail (bad address, unverified sender...): retrying will not help. */
  | { status: "rejected"; error: string }
  /** Not accepted for now (outage, timeout): retried later with the same key. */
  | { status: "unsent"; error: string }
  /**
   * Stop this run and send nothing more (the rest waits, no attempt is used): rate limited, or the
   * sender itself is misconfigured (bad key, unverified domain), which needs the operator (`alert`).
   */
  | { status: "halt"; error: string; alert: boolean };

export interface EmailSender {
  name: string;
  send(message: EmailMessage): Promise<EmailSendResult>;
}

/**
 * Resend HTTP API (POST https://api.resend.com/emails with an Idempotency-Key header). Plain text only.
 * UNVERIFIED against the real service (verification C57): the request shape follows its public docs.
 */
export function createResendEmailSender(opts: {
  apiKey: string;
  /** e.g. "memimi <no-reply@mail.example.com>" — the domain must be verified at the service (SPF / DKIM). */
  from: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): EmailSender {
  if (!opts.apiKey) throw new Error("RESEND_API_KEY is required");
  if (!opts.from) throw new Error("EMAIL_FROM is required");
  const url = `${(opts.baseUrl ?? "https://api.resend.com").replace(/\/+$/, "")}/emails`;
  const f = opts.fetchImpl ?? fetch;
  return {
    name: "resend",
    async send(m) {
      let res: Response;
      try {
        res = await f(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${opts.apiKey}`,
            "content-type": "application/json",
            "idempotency-key": m.idempotencyKey,
          },
          body: JSON.stringify({ from: opts.from, to: [m.to], subject: m.subject, text: m.text }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
        });
      } catch (err) {
        return { status: "unsent", error: err instanceof Error ? err.name : "network" };
      }
      const out = (await res.json().catch(() => null)) as { id?: unknown; name?: unknown } | null;
      if (res.ok && out && typeof out.id === "string" && out.id.length <= 200) return { status: "ok", id: out.id };
      const error = `${res.status}${typeof out?.name === "string" ? ` ${out.name.slice(0, 60)}` : ""}`;
      if (res.status === 429) return { status: "halt", error, alert: false };
      if (res.status === 401 || res.status === 403) return { status: "halt", error, alert: true };
      if (res.ok || res.status >= 500 || res.status === 409) return { status: "unsent", error };
      return { status: "rejected", error };
    },
  };
}

/** Development only: accepts everything and logs counts (never addresses or content). Refused in prod by the caller. */
export function createLogEmailSender(log?: (msg: string, f: Record<string, unknown>) => void): EmailSender {
  return {
    name: "log",
    async send(m) {
      log?.("email (log sender)", { chars: m.text.length });
      return { status: "ok", id: `log-${crypto.randomUUID()}` };
    },
  };
}

// ------------------------------------------------------------------------------------- worker
export interface EmailRunDeps {
  db: Db;
  emailEnabled?: boolean;
  /** FEATURE_GIFTS: gift e-mails only while gifts are on. */
  giftsEnabled?: boolean;
  /** FEATURE_SHOP_GOODS or FEATURE_SHOP_LOTTERY: shipped e-mails only while the shop is on. */
  shopEnabled?: boolean;
  sender?: EmailSender;
  webBaseUrl: string;
  brandName: string;
  log?: (msg: string, f: Record<string, unknown>) => void;
}

export interface EmailRunResult {
  enabled: boolean;
  /** E-mails handed to the service (one per user). */
  emails: number;
  sent: number;
  retried: number;
  failed: number;
  /** Why the run stopped early (rate limit, sender misconfigured, time budget); null when it finished. */
  halted: string | null;
  /** The operator must act (the sender refused our key or domain): the cron route answers 503. */
  alert: boolean;
}

interface EmailClaimRow {
  notice_id: string;
  user_id: string;
  email: string;
  kind: EmailNoticeKind;
  ref_id: string;
  title: string;
  batch_key: string | null;
}

const GIFT_KINDS = ["gift_claimed", "gift_returned"];

/** The scheduled worker (every 5 minutes). `now` is injectable for tests. */
export async function runEmailNotices(deps: EmailRunDeps, opts: { now?: Date; limit?: number; budgetMs?: number } = {}): Promise<EmailRunResult> {
  const now = opts.now ?? new Date();
  const started = Date.now();
  const budgetMs = opts.budgetMs ?? 40_000;
  const result: EmailRunResult = { enabled: !!deps.emailEnabled, emails: 0, sent: 0, retried: 0, failed: 0, halted: null, alert: false };
  const { db } = deps;
  if (!deps.emailEnabled) {
    // Nothing is saved up: turning e-mails on later never sends old news.
    await db.query("update public.email_notifications set state = 'cancelled', reason = 'feature_disabled', updated_at = $1 where state = 'queued'", [now]);
    await prune(db, now);
    return result;
  }
  if (!deps.sender) throw new Error("e-mail notices are on but no sender is configured (EMAIL_SENDER)");
  const off: string[] = [];
  if (!deps.giftsEnabled) off.push(...GIFT_KINDS);
  if (!deps.shopEnabled) off.push("shop_shipped");
  if (off.length > 0) {
    await db.query(
      "update public.email_notifications set state = 'cancelled', reason = 'feature_disabled', updated_at = $1 where state = 'queued' and kind = any($2)",
      [now, off],
    );
  }

  const rows = (await db.query<EmailClaimRow>("select * from public.email_notices_claim($1, $2, $3)", [now, opts.limit ?? EMAIL_NOTICE_BATCH, EMAIL_NOTICE_WINDOW_HOURS])).rows;
  // One e-mail per batch: rows retried from an earlier attempt keep their batch (same content, same key);
  // a user's new rows form one new batch.
  const batches = new Map<string, EmailClaimRow[]>();
  for (const row of rows) {
    const k = row.batch_key ?? `new:${row.user_id}`;
    batches.set(k, [...(batches.get(k) ?? []), row]);
  }
  const pending = [...batches.entries()];
  /** Puts claimed rows back without using an attempt (nothing was handed over). */
  const release = async (ids: string[], at: Date) =>
    db.query("update public.email_notifications set state = 'queued', attempts = greatest(attempts - 1, 0), scheduled_at = $2, updated_at = $3 where id = any($1) and state = 'sending'", [ids, at, now]);

  for (let next = pending[0]; next; next = pending[0]) {
    const [key, group] = next;
    const ids = group.map((r) => r.notice_id);
    if (Date.now() - started > budgetMs) {
      result.halted = "time_budget";
      break;
    }
    const hash = (x: string) => createHash("sha256").update(x).digest("hex").slice(0, 48);
    let batchKey = key;
    if (key.startsWith("new:")) {
      batchKey = `b-${hash([...ids].sort().join(","))}`;
      await db.query("update public.email_notifications set batch_key = $2 where id = any($1) and state = 'sending'", [ids, batchKey]);
    }
    // Same batch and same rows → same key. If a row dropped out (refunded meanwhile) the content differs,
    // so the key does too (the service refuses a reused key with another body).
    const idempotencyKey = `notice-${hash(`${batchKey}:${[...ids].sort().join(",")}`)}`;
    const to = group[0]?.email ?? "";
    const items: EmailNoticeItem[] = group.map((r) => ({ kind: r.kind, refId: r.ref_id, title: r.title }));
    const content = emailNoticeContent(items, { brandName: deps.brandName, webBaseUrl: deps.webBaseUrl });
    let r: EmailSendResult;
    try {
      r = await deps.sender.send({ to, subject: content.subject, text: content.text, idempotencyKey });
    } catch (err) {
      r = { status: "unsent", error: err instanceof Error ? err.name : "error" };
    }
    if (r.status === "halt") {
      deps.log?.(r.alert ? "email sender refused our credentials" : "email sender rate limited", { error: r.error });
      result.halted = r.error;
      result.alert = r.alert;
      break;
    }
    pending.shift();
    result.emails++;
    if (r.status === "ok") {
      const u = await db.query("update public.email_notifications set state = 'sent', sent_at = $2, updated_at = $2, provider_id = $3 where id = any($1) and state = 'sending'", [ids, now, r.id]);
      result.sent += u.rowCount ?? 0;
      continue;
    }
    deps.log?.("email not sent", { status: r.status, error: r.error, notices: ids.length });
    const retry = r.status === "unsent";
    const out = await db.query<{ state: string }>(
      `update public.email_notifications
          set state = case when $3 and attempts < $4 then 'queued' else 'failed' end,
              reason = case when $3 and attempts < $4 then 'retry' else $5 end,
              scheduled_at = $2::timestamptz + make_interval(mins => 5 * attempts), updated_at = $2
        where id = any($1) and state = 'sending' returning state`,
      [ids, now, retry, EMAIL_NOTICE_MAX_ATTEMPTS, retry ? "unsent" : "rejected"],
    );
    for (const row of out.rows) {
      if (row.state === "queued") result.retried++;
      else result.failed++;
    }
  }
  // Stopped early: what was not tried goes back, unchanged (a rate limit waits 5 minutes).
  const rest = pending.flatMap(([, g]) => g.map((r) => r.notice_id));
  if (rest.length > 0) await release(rest, result.halted === "time_budget" ? now : new Date(now.getTime() + 5 * 60_000));
  await prune(db, now);
  return result;
}

/** Retention: 90 days (support questions), then deleted. */
async function prune(db: Db, now: Date): Promise<void> {
  await db.query("delete from public.email_notifications where created_at < $1::timestamptz - interval '90 days'", [now]);
}
