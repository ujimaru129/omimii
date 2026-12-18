import {
  GIFT_NOTICE_WINDOW_HOURS,
  giftNoticeContent,
  type GiftNoticeItem,
  newReleaseContent,
  NOTIFY_ANDROID_CHANNEL,
  NOTIFY_GIFT_ANDROID_CHANNEL,
  NOTIFY_MAX_ATTEMPTS,
  NOTIFY_SHOP_ANDROID_CHANNEL,
  NOTIFY_WINDOW_HOURS,
  type NewReleaseItem,
  type NotificationContent,
  type NotificationSettings,
  NotificationSettingsUpdate,
  PUSH_DEVICES_MAX,
  PushDeviceRegister,
  PushDeviceRemove,
  SHOP_NOTICE_WINDOW_HOURS,
  shopShippedContent,
  type ShopShippedItem,
} from "@mimii/domain";
import type { ApiDeps } from "./api";
import { requireUser } from "./auth";
import type { Db } from "./db";
import { AppError } from "./errors";
import { handle, json, readJson, type Handler } from "./http";
import { rateLimit } from "./ratelimit";

/**
 * New-release notifications (Phase2 P2-3, ADR-0019). Behind FEATURE_NOTIFICATIONS: while off the
 * device and settings routes answer 404 `feature_disabled` and the worker sends nothing.
 *
 * Delivery is at most once: a delivery is marked `sending` before the push is handed over, and one a
 * worker loses becomes `unknown` rather than being sent again. A duplicate "new release" push is worse
 * than a missing one.
 */
export type NotificationDeps = Pick<ApiDeps, "db" | "log" | "verifyJwt" | "notificationsEnabled" | "giftsEnabled">;

function enabled(deps: Pick<ApiDeps, "notificationsEnabled">) {
  if (!deps.notificationsEnabled) throw new AppError("not_found", "notifications are not enabled", undefined, "feature_disabled");
}

// ------------------------------------------------------------------------------------- devices
/** PUT /v1/push/devices — registers this device's Expo push token for the signed-in user. */
export function registerPushDevice(deps: NotificationDeps): Handler {
  return handle(async (req) => {
    enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    const body = await readJson(req, PushDeviceRegister);
    await rateLimit(deps.db, "pushRegister", user.id);
    // A token belongs to one installation. If another account signed in on this device before, the
    // token moves to the current account (the previous one stops getting pushes on this device).
    await deps.db.query(
      `insert into public.push_devices(user_id, token, platform) values ($1, $2, $3)
       on conflict (token) do update set user_id = excluded.user_id, platform = excluded.platform,
         last_seen_at = now(), disabled_at = null, disabled_reason = null`,
      [user.id, body.token, body.platform],
    );
    // Keep the most recently seen devices only.
    await deps.db.query(
      `delete from public.push_devices where user_id = $1 and id not in (
         select id from public.push_devices where user_id = $1 order by last_seen_at desc, created_at desc limit $2)`,
      [user.id, PUSH_DEVICES_MAX],
    );
    return json({ registered: true });
  }, deps.log);
}

/**
 * DELETE /v1/push/devices {token} — called on sign-out and when the user turns notifications off on
 * this device. Only the caller's own token is removed; 204 either way so tokens cannot be probed.
 */
export function unregisterPushDevice(deps: NotificationDeps): Handler {
  return handle(async (req) => {
    enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    const body = await readJson(req, PushDeviceRemove);
    await deps.db.query("delete from public.push_devices where user_id = $1 and token = $2", [user.id, body.token]);
    return new Response(null, { status: 204 });
  }, deps.log);
}

// ------------------------------------------------------------------------------------- settings
const hhmm = (t: string) => t.slice(0, 5);

async function loadSettings(db: Db, userId: string, gifts: boolean): Promise<NotificationSettings> {
  const r = await db.query<{ enabled: boolean; quiet_start: string; quiet_end: string; time_zone: string; show_details: boolean; shop_updates: boolean; gift_updates: boolean; gift_buyer: boolean; devices: number; notifying: number }>(
    `select coalesce(np.enabled, false) as enabled,
            coalesce(np.quiet_start, '22:00')::text as quiet_start, coalesce(np.quiet_end, '08:00')::text as quiet_end,
            coalesce(np.time_zone, 'Asia/Tokyo') as time_zone, coalesce(np.show_details, false) as show_details,
            coalesce(np.shop_updates, true) as shop_updates, coalesce(np.gift_updates, true) as gift_updates,
            exists (select 1 from public.gifts g where g.buyer_id = $1) as gift_buyer,
            (select count(*)::int from public.push_devices d where d.user_id = $1 and d.disabled_at is null) as devices,
            (select count(*)::int from public.follows f join public.casts c on c.id = f.cast_id and c.published
              where f.user_id = $1 and f.notify) as notifying
       from (select 1) one left join public.notification_prefs np on np.user_id = $1`,
    [userId],
  );
  const s = r.rows[0];
  if (!s) throw new Error("settings query returned no row");
  return {
    enabled: s.enabled,
    quietStart: hhmm(s.quiet_start),
    quietEnd: hhmm(s.quiet_end),
    timeZone: s.time_zone,
    showDetails: s.show_details,
    shopUpdates: s.shop_updates,
    giftUpdates: s.gift_updates,
    gifts: gifts && s.gift_buyer,
    devices: s.devices,
    notifyingCasts: s.notifying,
  };
}

/** GET /v1/notifications/settings — defaults (off, 22:00–08:00 Asia/Tokyo) until saved once. */
export function getNotificationSettings(deps: NotificationDeps): Handler {
  return handle(async (req) => {
    enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    return json(await loadSettings(deps.db, user.id, deps.giftsEnabled === true));
  }, deps.log);
}

/** PUT /v1/notifications/settings — full replacement. */
export function putNotificationSettings(deps: NotificationDeps): Handler {
  return handle(async (req) => {
    enabled(deps);
    const user = await requireUser(req, deps.verifyJwt);
    const body = await readJson(req, NotificationSettingsUpdate);
    await rateLimit(deps.db, "notificationSettings", user.id);
    const tz = await deps.db.query("select 1 from pg_timezone_names where name = $1", [body.timeZone]);
    if (tz.rowCount === 0) throw new AppError("invalid_input", "unknown time zone", { field: "timeZone" });
    await deps.db.query(
      `insert into public.notification_prefs(user_id, enabled, quiet_start, quiet_end, time_zone, show_details, shop_updates, gift_updates)
       values ($1, $2, $3, $4, $5, $6, coalesce($7, true), coalesce($8, true))
       on conflict (user_id) do update set enabled = excluded.enabled, quiet_start = excluded.quiet_start,
         quiet_end = excluded.quiet_end, time_zone = excluded.time_zone, show_details = excluded.show_details,
         shop_updates = coalesce($7, notification_prefs.shop_updates),
         gift_updates = coalesce($8, notification_prefs.gift_updates), updated_at = now()`,
      [user.id, body.enabled, body.quietStart, body.quietEnd, body.timeZone, body.showDetails, body.shopUpdates ?? null, body.giftUpdates ?? null],
    );
    // Turning off stops what is already queued, too.
    if (!body.enabled) {
      await deps.db.query(
        "update public.notification_deliveries set state = 'cancelled', reason = 'disabled', updated_at = now() where user_id = $1 and state = 'queued'",
        [user.id],
      );
    }
    if (!body.enabled || body.shopUpdates === false) {
      await deps.db.query(
        "update public.shop_notifications set state = 'cancelled', reason = 'disabled', updated_at = now() where user_id = $1 and state = 'queued'",
        [user.id],
      );
    }
    if (!body.enabled || body.giftUpdates === false) {
      await deps.db.query(
        "update public.gift_notifications set state = 'cancelled', reason = 'disabled', updated_at = now() where user_id = $1 and state = 'queued'",
        [user.id],
      );
    }
    return json(await loadSettings(deps.db, user.id, deps.giftsEnabled === true));
  }, deps.log);
}

// ------------------------------------------------------------------------------------- sender
export interface PushMessage {
  to: string;
  title: string;
  body: string;
  /** `url`: the in-app route to open; absent when the notification opens the app as it is. */
  data: { url?: string };
  /** Android channel; defaults to the new-release channel. */
  channelId?: string;
}
/** Expo push ticket: `ok` means Expo accepted it, not that the device showed it (receipts say more). */
export type PushTicket =
  | { status: "ok"; id: string }
  | { status: "error"; error?: string | undefined; message?: string | undefined }
  /** Never handed to the push service (its batch failed or was not attempted): safe to retry. */
  | { status: "unsent" };
export type PushReceipt = { status: "ok" } | { status: "error"; error?: string | undefined };

export interface PushSender {
  readonly name: "expo" | "log";
  /**
   * Returns one ticket per message, in order. A batch that failed (and every batch after it) comes back
   * as `unsent`, so messages that were already accepted are never sent twice (ADR-0019 §5.3).
   */
  send(messages: PushMessage[]): Promise<PushTicket[]>;
  receipts(ids: string[]): Promise<Record<string, PushReceipt>>;
}

const EXPO_BATCH = 100;

/**
 * Expo push service (https://docs.expo.dev/push-notifications/sending-notifications/). The access
 * token is optional on Expo's side ("enhanced security" makes it required); we always send it when
 * configured. UNVERIFIED against the real service (verification C29).
 */
export function createExpoPushSender(opts: {
  accessToken?: string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  log?: (msg: string, f: Record<string, unknown>) => void;
}): PushSender {
  const base = opts.baseUrl ?? "https://exp.host/--/api/v2/push";
  const f = opts.fetchImpl ?? fetch;
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (opts.accessToken) headers.authorization = `Bearer ${opts.accessToken}`;
  async function post(path: string, body: unknown): Promise<unknown> {
    const res = await f(`${base}/${path}`, { method: "POST", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000) });
    const out = (await res.json().catch(() => null)) as { data?: unknown; errors?: unknown } | null;
    if (!res.ok || !out || out.data === undefined) throw new Error(`expo push ${path} failed: ${res.status}`);
    return out.data;
  }
  return {
    name: "expo",
    async send(messages) {
      const tickets: PushTicket[] = [];
      for (let i = 0; i < messages.length; i += EXPO_BATCH) {
        const batch = messages.slice(i, i + EXPO_BATCH).map((m) => ({ ...m, channelId: m.channelId ?? NOTIFY_ANDROID_CHANNEL, priority: "default" }));
        let data: { status?: string; id?: string; message?: string; details?: { error?: string } }[];
        try {
          data = (await post("send", batch)) as typeof data;
          if (!Array.isArray(data) || data.length !== batch.length) throw new Error("expo push send: unexpected response");
        } catch (err) {
          // Stop here: the service is failing. This batch and the rest are retried by the next run.
          opts.log?.("push batch failed", { error: err instanceof Error ? err.message : String(err), unsent: messages.length - i });
          while (tickets.length < messages.length) tickets.push({ status: "unsent" });
          return tickets;
        }
        for (const t of data) {
          tickets.push(t.status === "ok" && typeof t.id === "string" ? { status: "ok", id: t.id } : { status: "error", error: t.details?.error, message: t.message });
        }
      }
      return tickets;
    },
    async receipts(ids) {
      const out: Record<string, PushReceipt> = {};
      for (let i = 0; i < ids.length; i += 300) {
        const data = (await post("getReceipts", { ids: ids.slice(i, i + 300) })) as Record<string, { status?: string; details?: { error?: string } }>;
        for (const [id, r] of Object.entries(data ?? {})) out[id] = r.status === "ok" ? { status: "ok" } : { status: "error", error: r.details?.error };
      }
      return out;
    },
  };
}

/** Development only: accepts everything and logs counts (never tokens or titles). Refused in prod. */
export function createLogPushSender(log?: (msg: string, f: Record<string, unknown>) => void): PushSender {
  return {
    name: "log",
    async send(messages) {
      log?.("push (log sender)", { messages: messages.length });
      return messages.map(() => ({ status: "ok" as const, id: `log-${crypto.randomUUID()}` }));
    },
    async receipts(ids) {
      return Object.fromEntries(ids.map((id) => [id, { status: "ok" as const }]));
    },
  };
}

// ------------------------------------------------------------------------------------- worker
export interface NotificationRunDeps {
  db: Db;
  notificationsEnabled?: boolean;
  /**
   * FEATURE_PHOTOBOOK_VIEWER. While off, photobook kinds (PREMIUM and photobook-only) are hidden everywhere (404), so their
   * releases are not announced either: a notification must never open a page that does not exist.
   */
  photobookEnabled?: boolean;
  /** FEATURE_SHOP_GOODS or FEATURE_SHOP_LOTTERY: shipped notices are sent only while the shop is on. */
  shopEnabled?: boolean;
  /** FEATURE_GIFTS: gift notices are sent only while gifts are on. */
  giftsEnabled?: boolean;
  pushSender?: PushSender;
  log?: (msg: string, f: Record<string, unknown>) => void;
}

export interface NotificationRunResult {
  enabled: boolean;
  fannedOut: number;
  users: number;
  /** Users who got a shop shipped notice this run. */
  shopUsers: number;
  /** Users who got a gift notice this run. */
  giftUsers: number;
  sent: number;
  retried: number;
  failed: number;
  devicesDisabled: number;
  receiptsChecked: number;
}

interface ShopClaimRow {
  notice_id: string;
  user_id: string;
  order_id: string;
  item_title: string;
  show_details: boolean;
}

interface GiftClaimRow {
  notice_id: string;
  user_id: string;
  order_id: string;
  kind: "claimed" | "returned";
  product_title: string;
  show_details: boolean;
}

interface ClaimRow {
  delivery_id: string;
  user_id: string;
  product_id: string;
  product_title: string;
  cast_name: string;
  show_details: boolean;
}

/** Errors after which the token must not be used again (Expo docs: DeviceNotRegistered). */
const DEAD_TOKEN = new Set(["DeviceNotRegistered"]);

/**
 * The scheduled worker (every 5 minutes): fan-out → claim due deliveries → one push per user →
 * record → check receipts of earlier pushes → prune. `now` is injectable for tests.
 */
export async function runNotifications(deps: NotificationRunDeps, opts: { now?: Date; users?: number } = {}): Promise<NotificationRunResult> {
  const now = opts.now ?? new Date();
  const result: NotificationRunResult = { enabled: !!deps.notificationsEnabled, fannedOut: 0, users: 0, shopUsers: 0, giftUsers: 0, sent: 0, retried: 0, failed: 0, devicesDisabled: 0, receiptsChecked: 0 };
  const { db } = deps;
  if (!deps.notificationsEnabled) {
    // While off, releases are not "saved up" for later: enabling the feature never sends old news.
    // Deliveries already queued (e.g. waiting for quiet hours to end) are cancelled for the same reason.
    await db.query("update public.notification_events set state = 'skipped', reason = 'feature_disabled', processed_at = $1 where state = 'pending'", [now]);
    await db.query("update public.notification_deliveries set state = 'cancelled', reason = 'feature_disabled', updated_at = $1 where state = 'queued'", [now]);
    await db.query("update public.shop_notifications set state = 'cancelled', reason = 'feature_disabled', updated_at = $1 where state = 'queued'", [now]);
    await db.query("update public.gift_notifications set state = 'cancelled', reason = 'feature_disabled', updated_at = $1 where state = 'queued'", [now]);
    await prune(db, now);
    return result;
  }
  // On but not configured is an operator error, not "nothing to send": fail loudly (cron alerts).
  if (!deps.pushSender) throw new Error("notifications are on but no push sender is configured (PUSH_SENDER)");
  const sender = deps.pushSender;
  if (!deps.photobookEnabled) {
    await db.query(
      `update public.notification_events e set state = 'skipped', reason = 'kind_hidden', processed_at = $1
         from public.products p where p.id = e.product_id and e.state = 'pending' and p.kind in ('premium','photobook')`,
      [now],
    );
    await db.query(
      `update public.notification_deliveries d set state = 'cancelled', reason = 'kind_hidden', updated_at = $1
         from public.notification_events e join public.products p on p.id = e.product_id
        where e.id = d.event_id and d.state = 'queued' and p.kind in ('premium','photobook')`,
      [now],
    );
  }
  result.fannedOut = Number((await db.query<{ n: number }>("select public.notifications_fanout($1, $2) as n", [now, NOTIFY_WINDOW_HOURS])).rows[0]?.n ?? 0);

  const claimed = (await db.query<ClaimRow>("select * from public.notifications_claim($1, $2, $3)", [now, opts.users ?? 500, NOTIFY_WINDOW_HOURS])).rows;
  const releases = new Map<string, ClaimRow[]>();
  for (const row of claimed) releases.set(row.user_id, [...(releases.get(row.user_id) ?? []), row]);
  result.users = releases.size;
  const releaseBatch: UserBatch[] = [...releases].map(([userId, rows]) => {
    const items: NewReleaseItem[] = rows.map((r) => ({ productId: r.product_id, title: r.product_title, castName: r.cast_name }));
    return { userId, ids: rows.map((r) => r.delivery_id), content: newReleaseContent(items, rows[0]?.show_details ?? false), channelId: NOTIFY_ANDROID_CHANNEL };
  });
  await deliver(deps, sender, now, releaseBatch, "notification_deliveries", result);

  // Shop shipped notices (ADR-0031 §7): a separate queue, only while the shop is on.
  if (deps.shopEnabled) {
    const notices = (
      await db.query<ShopClaimRow>("select * from public.shop_notices_claim($1, $2, $3)", [now, opts.users ?? 500, SHOP_NOTICE_WINDOW_HOURS])
    ).rows;
    const byUser = new Map<string, ShopClaimRow[]>();
    for (const row of notices) byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row]);
    result.shopUsers = byUser.size;
    const shopBatch: UserBatch[] = [...byUser].map(([userId, rows]) => {
      const items: ShopShippedItem[] = rows.map((r) => ({ orderId: r.order_id, title: r.item_title }));
      return { userId, ids: rows.map((r) => r.notice_id), content: shopShippedContent(items, rows[0]?.show_details ?? false), channelId: NOTIFY_SHOP_ANDROID_CHANNEL };
    });
    await deliver(deps, sender, now, shopBatch, "shop_notifications", result);
  } else {
    await db.query("update public.shop_notifications set state = 'cancelled', reason = 'feature_disabled', updated_at = $1 where state = 'queued'", [now]);
  }

  // Gift notices (ADR-0032 §8): received / sent back, to the buyer, only while gifts are on.
  if (deps.giftsEnabled) {
    const notices = (
      await db.query<GiftClaimRow>("select * from public.gift_notices_claim($1, $2, $3)", [now, opts.users ?? 500, GIFT_NOTICE_WINDOW_HOURS])
    ).rows;
    const byUser = new Map<string, GiftClaimRow[]>();
    for (const row of notices) byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row]);
    result.giftUsers = byUser.size;
    const giftBatch: UserBatch[] = [...byUser].map(([userId, rows]) => {
      const items: GiftNoticeItem[] = rows.map((r) => ({ orderId: r.order_id, kind: r.kind, title: r.product_title }));
      return { userId, ids: rows.map((r) => r.notice_id), content: giftNoticeContent(items, rows[0]?.show_details ?? false), channelId: NOTIFY_GIFT_ANDROID_CHANNEL };
    });
    await deliver(deps, sender, now, giftBatch, "gift_notifications", result);
  } else {
    await db.query("update public.gift_notifications set state = 'cancelled', reason = 'feature_disabled', updated_at = $1 where state = 'queued'", [now]);
  }

  result.receiptsChecked = await checkReceipts(deps, sender, now, result);
  await prune(db, now);
  return result;
}

interface UserBatch {
  userId: string;
  /** Rows of `table` claimed for this user (state 'sending'). */
  ids: string[];
  content: NotificationContent;
  channelId: string;
}

/**
 * One push per user (to each of their active devices), then records the outcome on the claimed rows.
 * New-release pushes also move `last_sent_at` (the 60-minute gap); shop notices do not.
 */
async function deliver(
  deps: NotificationRunDeps,
  sender: PushSender,
  now: Date,
  batch: UserBatch[],
  table: "notification_deliveries" | "shop_notifications" | "gift_notifications",
  result: NotificationRunResult,
): Promise<void> {
  if (batch.length === 0) return;
  const { db } = deps;
  const devices = (
    await db.query<{ id: string; user_id: string; token: string }>(
      "select id, user_id, token from public.push_devices where user_id = any($1) and disabled_at is null order by last_seen_at desc",
      [batch.map((b) => b.userId)],
    )
  ).rows;
  const messages: PushMessage[] = [];
  const targets: { userId: string; deviceId: string }[] = [];
  for (const b of batch) {
    for (const d of devices.filter((x) => x.user_id === b.userId)) {
      messages.push({ to: d.token, title: b.content.title, body: b.content.body, data: b.content.url ? { url: b.content.url } : {}, channelId: b.channelId });
      targets.push({ userId: b.userId, deviceId: d.id });
    }
  }

  let tickets: PushTicket[];
  try {
    tickets = messages.length > 0 ? await sender.send(messages) : [];
  } catch (err) {
    // A sender that throws handed nothing over (by contract): everything is retried.
    deps.log?.("push send failed", { error: err instanceof Error ? err.message : String(err), messages: messages.length });
    tickets = messages.map(() => ({ status: "unsent" as const }));
  }

  const okUsers = new Set<string>();
  const unsentUsers = new Set<string>();
  const deadDevices: string[] = [];
  for (const [i, target] of targets.entries()) {
    const t = tickets[i] ?? { status: "unsent" as const };
    if (t.status === "ok") {
      okUsers.add(target.userId);
      await db.query("insert into public.push_tickets(id, device_id, created_at) values ($1, $2, $3) on conflict (id) do nothing", [t.id, target.deviceId, now]);
    } else if (t.status === "unsent") {
      unsentUsers.add(target.userId);
    } else if (t.error && DEAD_TOKEN.has(t.error)) {
      deadDevices.push(target.deviceId);
    }
  }
  if (deadDevices.length > 0) {
    const r = await db.query("update public.push_devices set disabled_at = $2, disabled_reason = 'DeviceNotRegistered' where id = any($1) and disabled_at is null", [deadDevices, now]);
    result.devicesDisabled += r.rowCount ?? 0;
  }

  for (const b of batch) {
    if (okUsers.has(b.userId)) {
      await db.query(`update public.${table} set state = 'sent', sent_at = $2, updated_at = $2 where id = any($1)`, [b.ids, now]);
      if (table === "notification_deliveries") {
        await db.query("update public.notification_prefs set last_sent_at = $2 where user_id = $1", [b.userId, now]);
      }
      result.sent += b.ids.length;
      continue;
    }
    // Not accepted for any device. A user with a message that never reached the service is retried
    // with backoff; one with no usable device left fails now (nothing until they register again).
    const hasDevice = devices.some((d) => d.user_id === b.userId && !deadDevices.includes(d.id));
    const r = await db.query<{ state: string }>(
      `update public.${table}
          set state = case when $3 and attempts < $4 then 'queued' else 'failed' end,
              reason = case when $3 and attempts < $4 then 'retry' else $5 end,
              scheduled_at = $2::timestamptz + make_interval(mins => 5 * attempts), updated_at = $2
        where id = any($1) returning state`,
      [b.ids, now, unsentUsers.has(b.userId) && hasDevice, NOTIFY_MAX_ATTEMPTS, hasDevice ? "rejected" : "no_device"],
    );
    for (const row of r.rows) {
      if (row.state === "queued") result.retried++;
      else result.failed++;
    }
  }
}

/** Retention: delivery history is kept 90 days (support questions), then deleted. */
async function prune(db: Db, now: Date): Promise<void> {
  await db.query("delete from public.notification_deliveries where created_at < $1::timestamptz - interval '90 days'", [now]);
  await db.query("delete from public.notification_events where created_at < $1::timestamptz - interval '90 days' and state <> 'pending'", [now]);
  await db.query("delete from public.shop_notifications where created_at < $1::timestamptz - interval '90 days'", [now]);
  await db.query("delete from public.gift_notifications where created_at < $1::timestamptz - interval '90 days'", [now]);
}

/** Expo publishes receipts within ~15 minutes and keeps them about a day. */
async function checkReceipts(deps: NotificationRunDeps, sender: PushSender, now: Date, result: NotificationRunResult): Promise<number> {
  const { db } = deps;
  await db.query("delete from public.push_tickets where created_at < $1::timestamptz - interval '1 day'", [now]);
  const due = (
    await db.query<{ id: string; device_id: string }>(
      "select id, device_id from public.push_tickets where checked_at is null and created_at < $1::timestamptz - interval '15 minutes' order by created_at limit 1000",
      [now],
    )
  ).rows;
  if (due.length === 0) return 0;
  let receipts: Record<string, PushReceipt>;
  try {
    receipts = await sender.receipts(due.map((t) => t.id));
  } catch (err) {
    deps.log?.("push receipts failed", { error: err instanceof Error ? err.message : String(err) });
    return 0;
  }
  let checked = 0;
  for (const t of due) {
    const r = receipts[t.id];
    if (!r) continue; // not ready yet
    checked++;
    const error = r.status === "error" ? (r.error ?? "unknown") : null;
    await db.query("update public.push_tickets set checked_at = $2, error = $3 where id = $1", [t.id, now, error]);
    if (error && DEAD_TOKEN.has(error)) {
      const d = await db.query("update public.push_devices set disabled_at = $2, disabled_reason = $3 where id = $1 and disabled_at is null", [t.device_id, now, error]);
      result.devicesDisabled += d.rowCount ?? 0;
    } else if (error) {
      deps.log?.("push receipt error", { error });
    }
  }
  return checked;
}
