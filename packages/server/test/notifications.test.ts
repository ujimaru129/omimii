import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  createExpoPushSender,
  deleteAccount,
  getNotificationSettings,
  type PushMessage,
  type PushReceipt,
  type PushSender,
  type PushTicket,
  putFollow,
  putNotificationSettings,
  registerPushDevice,
  runNotifications,
  unregisterPushDevice,
} from "../src/index";
import { db, makeDeps, newUser, seedId, tokenFor } from "./helpers";

// Phase2 P2-3 new-release notifications (ADR-0019).
const { deps: base } = makeDeps();
const deps = { ...base, notificationsEnabled: true };

class FakeSender implements PushSender {
  readonly name = "log" as const;
  sent: PushMessage[] = [];
  failNext = false;
  ticketFor: (m: PushMessage) => PushTicket = () => ({ status: "ok", id: `t-${randomUUID()}` });
  receiptFor: (id: string) => PushReceipt | undefined = () => ({ status: "ok" });
  async send(messages: PushMessage[]) {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("network down");
    }
    this.sent.push(...messages);
    return messages.map((m) => this.ticketFor(m));
  }
  async receipts(ids: string[]) {
    return Object.fromEntries(ids.flatMap((id) => {
      const r = this.receiptFor(id);
      return r ? [[id, r]] : [];
    }));
  }
}

const token = () => `ExponentPushToken[${randomUUID().replace(/-/g, "").slice(0, 22)}]`;

async function req(method: string, url: string, user: string | null, body?: unknown): Promise<Request> {
  return new Request(`https://api.test${url}`, {
    method,
    headers: { ...(user ? { authorization: `Bearer ${await tokenFor(user)}` } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function call(res: Promise<Response>) {
  const r = await res;
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
}

let castN = 0;
async function newCast(name = "通知テスト"): Promise<string> {
  const id = randomUUID();
  castN++;
  await db.query("insert into casts(id, slug, name, published) values ($1, $2, $3, true)", [id, `nt-${id.slice(0, 8)}`, `${name}${castN}`]);
  await db.query(
    `insert into cast_contracts(cast_id, agency_id, adult_verified, starts_at, continuing_access, terms_ref, royalty_bps)
     values ($1, $2, true, '2026-01-01', true, 'TEST-ONLY', 2000)`,
    [id, seedId("agency-test")],
  );
  return id;
}

/** Creates a draft product and publishes it the way publish_product does (published_at set once). */
async function release(castId: string, title = "新作テスト", opts: { saleStartsAt?: Date } = {}): Promise<string> {
  const id = randomUUID();
  await db.query(
    "insert into products(id, slug, title, cast_id, kind, price_jpy, status, sale_starts_at) values ($1, $2, $3, $4, 'short', 480, 'draft', $5)",
    [id, `nt-${id.slice(0, 8)}`, title, castId, opts.saleStartsAt ?? null],
  );
  await db.query("update products set status = 'published', published_at = coalesce(published_at, now()) where id = $1", [id]);
  return id;
}

const pad = (n: number) => String(((n % 24) + 24) % 24).padStart(2, "0");
/** Quiet hours that do not contain the current UTC time. */
function awake() {
  const h = new Date().getUTCHours();
  return { quietStart: `${pad(h + 3)}:00`, quietEnd: `${pad(h + 6)}:00`, timeZone: "UTC" };
}

/** A user who opted in on both switches and has one device. */
async function optedIn(castIds: string[], opts: { showDetails?: boolean; quiet?: { quietStart: string; quietEnd: string; timeZone: string }; devices?: number } = {}) {
  const u = await newUser();
  for (const c of castIds) expect((await call(putFollow(deps)(await req("PUT", `/v1/follows/${c}`, u, { notify: true }), c))).status).toBe(200);
  const s = await call(putNotificationSettings(deps)(await req("PUT", "/v1/notifications/settings", u, { enabled: true, showDetails: opts.showDetails ?? false, ...(opts.quiet ?? awake()) })));
  expect(s.status).toBe(200);
  const tokens: string[] = [];
  for (let i = 0; i < (opts.devices ?? 1); i++) {
    const t = token();
    tokens.push(t);
    expect((await call(registerPushDevice(deps)(await req("PUT", "/v1/push/devices", u, { token: t, platform: "ios" })))).status).toBe(200);
  }
  return { u, tokens };
}

async function deliveries(user: string) {
  return (await db.query<{ state: string; reason: string | null; scheduled_at: Date; attempts: number }>(
    "select state, reason, scheduled_at, attempts from notification_deliveries where user_id = $1 order by created_at", [user])).rows;
}

const run = (sender: PushSender, now?: Date) => runNotifications({ db, notificationsEnabled: true, pushSender: sender }, now ? { now } : {});

describe("notifications (P2-3)", () => {
  it("is hidden while FEATURE_NOTIFICATIONS is off, and old releases are not saved up for later", async () => {
    const off = { ...base, notificationsEnabled: false };
    const u = await newUser();
    for (const r of [
      await call(getNotificationSettings(off)(await req("GET", "/v1/notifications/settings", u))),
      await call(registerPushDevice(off)(await req("PUT", "/v1/push/devices", u, { token: token(), platform: "ios" }))),
      await call(unregisterPushDevice(off)(await req("DELETE", "/v1/push/devices", u, { token: token() }))),
    ]) {
      expect(r.status).toBe(404);
      expect(r.body.error.reason).toBe("feature_disabled");
    }
    expect((await call(getNotificationSettings(deps)(await req("GET", "/v1/notifications/settings", null)))).status).toBe(401);

    const cast = await newCast();
    const { u: fan } = await optedIn([cast]);
    const product = await release(cast);
    const sender = new FakeSender();
    const r = await runNotifications({ db, notificationsEnabled: false, pushSender: sender });
    expect(r.enabled).toBe(false);
    expect((await db.query("select state, reason from notification_events where product_id = $1", [product])).rows[0]).toEqual({ state: "skipped", reason: "feature_disabled" });
    // Turning the feature on afterwards does not send it.
    await run(sender);
    expect(sender.sent).toHaveLength(0);
    expect(await deliveries(fan)).toHaveLength(0);
    // On without a configured sender is an operator error, not a silent no-op.
    await expect(runNotifications({ db, notificationsEnabled: true })).rejects.toThrow(/PUSH_SENDER/);

    // A delivery already queued (waiting for quiet hours) is cancelled when the feature is turned off,
    // so it neither raises the backlog alert nor goes out if the feature is turned on again.
    const h = new Date().getUTCHours();
    const sleeper = await optedIn([cast], { quiet: { quietStart: `${pad(h - 1)}:00`, quietEnd: `${pad(h + 1)}:00`, timeZone: "UTC" } });
    await release(cast, "夜の新作");
    await run(sender);
    expect((await deliveries(sleeper.u)).map((d) => d.state)).toEqual(["queued"]);
    await runNotifications({ db, notificationsEnabled: false, pushSender: sender });
    expect((await deliveries(sleeper.u)).map((d) => [d.state, d.reason])).toEqual([["cancelled", "feature_disabled"]]);
    await run(sender, new Date(Date.now() + 3 * 3600_000));
    expect(sender.sent.filter((m) => sleeper.tokens.includes(m.to))).toHaveLength(0);
  });

  it("needs both opt-ins and an active device; sends once, generic by default", async () => {
    const cast = await newCast("ひみつ");
    const both = await optedIn([cast]);
    // Follows with notify on, but the account switch is off (the default).
    const noAccount = await newUser();
    await call(putFollow(deps)(await req("PUT", `/v1/follows/${cast}`, noAccount, { notify: true }), cast));
    await call(registerPushDevice(deps)(await req("PUT", "/v1/push/devices", noAccount, { token: token(), platform: "android" })));
    // Account switch on, but follows without notify.
    const noCast = await optedIn([]);
    await call(putFollow(deps)(await req("PUT", `/v1/follows/${cast}`, noCast.u, { notify: false }), cast));
    // Both on, no device.
    const noDevice = await optedIn([cast], { devices: 0 });

    const settings = await call(getNotificationSettings(deps)(await req("GET", "/v1/notifications/settings", noAccount)));
    expect(settings.body).toMatchObject({ enabled: false, quietStart: "22:00", quietEnd: "08:00", timeZone: "Asia/Tokyo", showDetails: false, devices: 1, notifyingCasts: 1 });

    const product = await release(cast, "とても秘密の新作");
    const sender = new FakeSender();
    const r = await run(sender);
    expect(r.sent).toBeGreaterThanOrEqual(1);
    const mine = sender.sent.filter((m) => both.tokens.includes(m.to));
    expect(mine).toHaveLength(1);
    expect(mine[0]).toEqual({ to: both.tokens[0], title: "新作のお知らせ", body: "Like したキャストの新作が出ました", data: { url: `/product/${product}` }, channelId: "new-releases" });
    // Without showDetails neither the cast name nor the title leaves the server.
    expect(JSON.stringify(sender.sent)).not.toMatch(/ひみつ|とても秘密/);
    for (const other of [noAccount, noCast.u, noDevice.u]) expect(await deliveries(other)).toHaveLength(0);
    expect((await deliveries(both.u))[0]).toMatchObject({ state: "sent", attempts: 1 });

    // Running again, or delisting and publishing again, never notifies twice.
    await run(sender);
    await db.query("update products set status = 'delisted' where id = $1", [product]);
    await db.query("update products set status = 'published', published_at = coalesce(published_at, now()) where id = $1", [product]);
    await run(sender);
    expect(sender.sent.filter((m) => both.tokens.includes(m.to))).toHaveLength(1);
    expect((await db.query("select count(*)::int n from notification_events where product_id = $1", [product])).rows[0].n).toBe(1);
  });

  it("groups releases into one push per device, with details when asked", async () => {
    const a = await newCast("あおい");
    const b = await newCast("みどり");
    const fan = await optedIn([a, b], { showDetails: true, devices: 2 });
    await release(a, "雨の夜");
    await release(b, "朝の声");
    const sender = new FakeSender();
    await run(sender);
    const mine = sender.sent.filter((m) => fan.tokens.includes(m.to));
    expect(mine.map((m) => m.to).sort()).toEqual([...fan.tokens].sort());
    expect(mine[0]!.title).toBe("新作のお知らせ");
    expect(mine[0]!.body).toMatch(/^(あおい\d+「雨の夜」|みどり\d+「朝の声」)ほか1件$/);
    expect(mine[0]!.data.url).toBe("/follows");
    expect((await deliveries(fan.u)).map((d) => d.state)).toEqual(["sent", "sent"]);
  });

  it("never sends inside quiet hours, and keeps an hour between pushes", async () => {
    const cast = await newCast();
    const h = new Date().getUTCHours();
    // Quiet hours around now (UTC): the release waits until they end.
    const fan = await optedIn([cast], { quiet: { quietStart: `${pad(h - 1)}:00`, quietEnd: `${pad(h + 1)}:00`, timeZone: "UTC" } });
    await release(cast);
    const sender = new FakeSender();
    await run(sender);
    expect(sender.sent.filter((m) => fan.tokens.includes(m.to))).toHaveLength(0);
    const [d] = await deliveries(fan.u);
    expect(d!.state).toBe("queued");
    const end = new Date();
    end.setUTCHours(h + 1, 0, 0, 0);
    expect(d!.scheduled_at.toISOString()).toBe(end.toISOString());

    await run(sender, new Date(end.getTime() + 60_000));
    expect(sender.sent.filter((m) => fan.tokens.includes(m.to))).toHaveLength(1);

    // A second release soon after waits for the minimum interval since the last push.
    await release(cast, "続編");
    await run(sender, new Date(end.getTime() + 5 * 60_000));
    expect(sender.sent.filter((m) => fan.tokens.includes(m.to))).toHaveLength(1);
    const second = (await deliveries(fan.u))[1]!;
    expect(second.state).toBe("queued");
    expect(second.scheduled_at.getTime()).toBe(end.getTime() + 60_000 + 60 * 60_000);
  });

  it("the quiet-hours function handles midnight wrap and time zones", async () => {
    const next = async (at: string, s: string, e: string, tz: string) =>
      ((await db.query("select notification_next_allowed($1, $2, $3, $4) as t", [at, s, e, tz])).rows[0].t as Date).toISOString();
    // 23:00 JST, quiet 22:00–08:00 JST → 08:00 JST next day.
    expect(await next("2026-12-13T14:00:00Z", "22:00", "08:00", "Asia/Tokyo")).toBe("2026-12-13T23:00:00.000Z");
    // 07:30 JST → 08:00 JST the same morning.
    expect(await next("2026-12-13T22:30:00Z", "22:00", "08:00", "Asia/Tokyo")).toBe("2026-12-13T23:00:00.000Z");
    // 12:00 JST is outside → unchanged.
    expect(await next("2026-12-13T03:00:00Z", "22:00", "08:00", "Asia/Tokyo")).toBe("2026-12-13T03:00:00.000Z");
    // Non-wrapping window 01:00–06:00 in New York (EST, UTC-5): 02:00 local → 06:00 local.
    expect(await next("2026-12-13T07:00:00Z", "01:00", "06:00", "America/New_York")).toBe("2026-12-13T11:00:00.000Z");
  });

  it("cancels what the user no longer wants or what is no longer on sale", async () => {
    const cast = await newCast();
    const h = new Date().getUTCHours();
    const quiet = { quietStart: `${pad(h - 1)}:00`, quietEnd: `${pad(h + 1)}:00`, timeZone: "UTC" };
    const unfollow = await optedIn([cast], { quiet });
    const off = await optedIn([cast], { quiet });
    const delisted = await newCast();
    const fanOfDelisted = await optedIn([delisted], { quiet });
    await release(cast);
    const p2 = await release(delisted);
    const sender = new FakeSender();
    await run(sender);

    await call(putFollow(deps)(await req("PUT", `/v1/follows/${cast}`, unfollow.u, { notify: false }), cast));
    await call(putNotificationSettings(deps)(await req("PUT", "/v1/notifications/settings", off.u, { enabled: false, showDetails: false, ...quiet })));
    await db.query("update products set status = 'delisted' where id = $1", [p2]);
    const end = new Date();
    end.setUTCHours(h + 1, 1, 0, 0);
    await run(sender, end);
    expect((await deliveries(unfollow.u))[0]).toMatchObject({ state: "cancelled", reason: "not_wanted" });
    expect((await deliveries(off.u))[0]).toMatchObject({ state: "cancelled", reason: "disabled" });
    expect((await deliveries(fanOfDelisted.u))[0]).toMatchObject({ state: "cancelled", reason: "not_wanted" });
    expect(sender.sent.filter((m) => [...unfollow.tokens, ...off.tokens, ...fanOfDelisted.tokens].includes(m.to))).toHaveLength(0);
  });

  it("does not announce PREMIUM releases while the photobook flag is off (their page is hidden)", async () => {
    const cast = await newCast();
    const fan = await optedIn([cast]);
    const premium = async (title: string) => {
      const id = randomUUID();
      await db.query(
        "insert into products(id, slug, title, cast_id, kind, price_jpy, status) values ($1, $2, $3, $4, 'premium', 2480, 'draft')",
        [id, `nt-${id.slice(0, 8)}`, title, cast],
      );
      await db.query("insert into photo_rights(product_id, holder, terms_ref, starts_at) values ($1, 'テスト', 'TEST-ONLY', now() - interval '1 day')", [id]);
      await db.query("update products set status = 'published', published_at = now() where id = $1", [id]);
      return id;
    };
    const hidden = await premium("写真集A");
    const sender = new FakeSender();
    await runNotifications({ db, notificationsEnabled: true, photobookEnabled: false, pushSender: sender });
    expect((await db.query("select state, reason from notification_events where product_id = $1", [hidden])).rows[0]).toEqual({ state: "skipped", reason: "kind_hidden" });

    // Queued while the flag was on, then the flag goes off before it is due: cancelled, not sent.
    const h = new Date().getUTCHours();
    await call(putNotificationSettings(deps)(await req("PUT", "/v1/notifications/settings", fan.u, { enabled: true, showDetails: false, quietStart: `${pad(h - 1)}:00`, quietEnd: `${pad(h + 1)}:00`, timeZone: "UTC" })));
    const queued = await premium("写真集B");
    await runNotifications({ db, notificationsEnabled: true, photobookEnabled: true, pushSender: sender });
    expect((await deliveries(fan.u)).map((d) => d.state)).toEqual(["queued"]);
    await runNotifications({ db, notificationsEnabled: true, photobookEnabled: false, pushSender: sender });
    expect((await deliveries(fan.u))[0]).toMatchObject({ state: "cancelled", reason: "kind_hidden" });
    expect(sender.sent.filter((m) => fan.tokens.includes(m.to))).toHaveLength(0);
    expect((await db.query("select state from notification_events where product_id = $1", [queued])).rows[0].state).toBe("fanned_out");
  });

  it("waits for a future sale start, and drops releases older than the window", async () => {
    const cast = await newCast();
    const fan = await optedIn([cast]);
    const later = await release(cast, "予約", { saleStartsAt: new Date(Date.now() + 3600_000) });
    const old = await release(cast, "古い");
    await db.query("update notification_events set created_at = now() - interval '49 hours' where product_id = $1", [old]);
    const sender = new FakeSender();
    await run(sender);
    expect((await db.query("select state from notification_events where product_id = $1", [later])).rows[0].state).toBe("pending");
    expect((await db.query("select state, reason from notification_events where product_id = $1", [old])).rows[0]).toEqual({ state: "skipped", reason: "expired" });
    expect(sender.sent.filter((m) => fan.tokens.includes(m.to))).toHaveLength(0);

    await db.query("update products set sale_starts_at = now() - interval '1 minute' where id = $1", [later]);
    await run(sender);
    expect(sender.sent.filter((m) => fan.tokens.includes(m.to))).toHaveLength(1);
  });

  it("retries a failed request at most 3 times, never twice after a lost worker", async () => {
    const cast = await newCast();
    const fan = await optedIn([cast]);
    await release(cast);
    const sender = new FakeSender();
    let now = new Date();
    for (let i = 1; i <= 3; i++) {
      sender.failNext = true;
      await run(sender, now);
      const [d] = await deliveries(fan.u);
      expect(d).toMatchObject({ attempts: i, state: i < 3 ? "queued" : "failed" });
      now = new Date(d!.scheduled_at.getTime() + 1000);
    }
    expect(sender.sent.filter((m) => fan.tokens.includes(m.to))).toHaveLength(0);

    // A delivery left 'sending' by a worker that died is not sent again.
    const lost = await optedIn([cast]);
    await release(cast, "二本目");
    await db.query("select notifications_fanout(now(), 48)");
    await db.query(
      `update notification_deliveries set state = 'sending', updated_at = now() - interval '31 minutes'
        where user_id = $1`, [lost.u]);
    await run(sender);
    expect((await deliveries(lost.u)).map((d) => d.state)).toEqual(["unknown"]);
    expect(sender.sent.filter((m) => lost.tokens.includes(m.to))).toHaveLength(0);
  });

  it("after a partial failure retries only users whose push never reached the service", async () => {
    const cast = await newCast();
    const done = await optedIn([cast]);
    const missed = await optedIn([cast]);
    await release(cast);
    const sender = new FakeSender();
    // The first batch was accepted, the next one failed (createExpoPushSender returns 'unsent').
    sender.ticketFor = (m) => (missed.tokens.includes(m.to) ? { status: "unsent" } : { status: "ok", id: `t-${randomUUID()}` });
    const now = new Date();
    await run(sender, now);
    expect((await deliveries(done.u)).map((d) => d.state)).toEqual(["sent"]);
    const [m] = await deliveries(missed.u);
    expect(m).toMatchObject({ state: "queued", reason: "retry", attempts: 1 });

    sender.ticketFor = () => ({ status: "ok", id: `t-${randomUUID()}` });
    await run(sender, new Date(m!.scheduled_at.getTime() + 1000));
    // The user who already got it is not sent the same news again.
    expect(sender.sent.filter((x) => done.tokens.includes(x.to))).toHaveLength(1);
    expect(sender.sent.filter((x) => missed.tokens.includes(x.to))).toHaveLength(2);
    expect((await deliveries(missed.u)).map((d) => d.state)).toEqual(["sent"]);
  });

  it("does not claim a user whose earlier push is still being sent by another run", async () => {
    const cast = await newCast();
    const fan = await optedIn([cast]);
    await release(cast, "一本目");
    await release(cast, "二本目");
    await db.query("select notifications_fanout(now(), 48)");
    // Another worker run is sending the first one right now.
    await db.query(
      `update notification_deliveries set state = 'sending', updated_at = now()
        where id = (select id from notification_deliveries where user_id = $1 order by created_at limit 1)`, [fan.u]);
    const claimed = (await db.query("select * from notifications_claim(now(), 500, 48) where user_id = $1", [fan.u])).rows;
    expect(claimed).toHaveLength(0);
    expect((await deliveries(fan.u)).map((d) => d.state).sort()).toEqual(["queued", "sending"]);
  });

  it("disables tokens Expo reports as not registered (ticket or receipt)", async () => {
    const cast = await newCast();
    const fan = await optedIn([cast], { devices: 2 });
    const [dead, alive] = fan.tokens as [string, string];
    await release(cast);
    const sender = new FakeSender();
    sender.ticketFor = (m) => (m.to === dead ? { status: "error", error: "DeviceNotRegistered" } : { status: "ok", id: `t-${randomUUID()}` });
    const r = await run(sender);
    expect(r.devicesDisabled).toBeGreaterThanOrEqual(1);
    expect((await db.query("select token from push_devices where user_id = $1 and disabled_at is null", [fan.u])).rows.map((x) => x.token)).toEqual([alive]);
    expect((await deliveries(fan.u))[0]!.state).toBe("sent");

    // The surviving device's receipt says it is gone too (checked after 15 minutes).
    sender.receiptFor = () => ({ status: "error", error: "DeviceNotRegistered" });
    await run(sender, new Date(Date.now() + 16 * 60_000));
    expect((await db.query("select count(*)::int n from push_devices where user_id = $1 and disabled_at is null", [fan.u])).rows[0].n).toBe(0);
    const s = await call(getNotificationSettings(deps)(await req("GET", "/v1/notifications/settings", fan.u)));
    expect(s.body.devices).toBe(0);

    // With no device left, the next release is not even queued.
    await release(cast, "次");
    await run(sender, new Date(Date.now() + 17 * 60_000));
    expect(await deliveries(fan.u)).toHaveLength(1);
  });

  it("validates devices and settings; a token belongs to the last account that registered it", async () => {
    const u = await newUser();
    const other = await newUser();
    for (const body of [{ token: "abc", platform: "ios" }, { token: token(), platform: "web" }, { token: token(), platform: "ios", extra: 1 }]) {
      expect((await call(registerPushDevice(deps)(await req("PUT", "/v1/push/devices", u, body)))).status).toBe(400);
    }
    const t = token();
    await call(registerPushDevice(deps)(await req("PUT", "/v1/push/devices", u, { token: t, platform: "ios" })));
    await call(registerPushDevice(deps)(await req("PUT", "/v1/push/devices", other, { token: t, platform: "ios" })));
    expect((await db.query("select user_id from push_devices where token = $1", [t])).rows).toEqual([{ user_id: other }]);
    // Unregistering someone else's token does nothing (and does not say so).
    expect((await call(unregisterPushDevice(deps)(await req("DELETE", "/v1/push/devices", u, { token: t })))).status).toBe(204);
    expect((await db.query("select count(*)::int n from push_devices where token = $1", [t])).rows[0].n).toBe(1);
    expect((await call(unregisterPushDevice(deps)(await req("DELETE", "/v1/push/devices", other, { token: t })))).status).toBe(204);
    expect((await db.query("select count(*)::int n from push_devices where token = $1", [t])).rows[0].n).toBe(0);

    // At most 10 devices per account: the least recently seen go first.
    for (let i = 0; i < 12; i++) await call(registerPushDevice(deps)(await req("PUT", "/v1/push/devices", u, { token: token(), platform: "android" })));
    expect((await db.query("select count(*)::int n from push_devices where user_id = $1", [u])).rows[0].n).toBe(10);

    const ok = { enabled: true, quietStart: "23:00", quietEnd: "07:30", timeZone: "Asia/Tokyo", showDetails: false };
    for (const body of [
      { ...ok, quietEnd: "23:00" },
      { ...ok, quietStart: "23:10" },
      { ...ok, quietStart: "24:00" },
      { ...ok, timeZone: "Mars/Olympus_Mons" },
      { ...ok, timeZone: "../etc" },
      { ...ok, extra: true },
      { enabled: true },
    ]) {
      expect((await call(putNotificationSettings(deps)(await req("PUT", "/v1/notifications/settings", u, body)))).status).toBe(400);
    }
    const saved = await call(putNotificationSettings(deps)(await req("PUT", "/v1/notifications/settings", u, ok)));
    expect(saved.body).toMatchObject({ ...ok, devices: 10, notifyingCasts: 0 });
  });

  it("account deletion removes devices, preferences and delivery history (T26)", async () => {
    const cast = await newCast();
    const fan = await optedIn([cast]);
    await release(cast);
    await run(new FakeSender());
    expect(await deliveries(fan.u)).toHaveLength(1);
    const del = new Request("https://api.test/v1/account", { method: "DELETE", headers: { authorization: `Bearer ${await tokenFor(fan.u)}` } });
    expect((await deleteAccount(deps)(del)).status).toBe(202);
    for (const t of ["push_devices", "notification_prefs", "notification_deliveries"]) {
      expect((await db.query(`select count(*)::int n from ${t} where user_id = $1`, [fan.u])).rows[0].n).toBe(0);
    }
  });

  it("the Expo sender posts batches with the access token and maps tickets and receipts", async () => {
    const calls: { url: string; headers: Record<string, string>; body: unknown }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      calls.push({ url, headers: init.headers as Record<string, string>, body });
      if (url.endsWith("/send")) {
        return Response.json({ data: (body as unknown[]).map((_, i) => (i === 1 ? { status: "error", message: "gone", details: { error: "DeviceNotRegistered" } } : { status: "ok", id: `id-${i}` })) });
      }
      return Response.json({ data: { "id-0": { status: "ok" }, "id-2": { status: "error", details: { error: "MessageRateExceeded" } } } });
    }) as typeof fetch;
    const s = createExpoPushSender({ accessToken: "expo-test-token", fetchImpl, baseUrl: "https://push.test" });
    const msgs = Array.from({ length: 150 }, (_, i) => ({ to: token(), title: "t", body: `b${i}`, data: { url: "/follows" } }));
    const tickets = await s.send(msgs);
    expect(calls.map((c) => c.url)).toEqual(["https://push.test/send", "https://push.test/send"]);
    expect((calls[0]!.body as unknown[]).length).toBe(100);
    expect(calls[0]!.headers.authorization).toBe("Bearer expo-test-token");
    expect((calls[0]!.body as Record<string, unknown>[])[0]).toMatchObject({ channelId: "new-releases" });
    expect(tickets).toHaveLength(150);
    expect(tickets[1]).toEqual({ status: "error", error: "DeviceNotRegistered", message: "gone" });
    expect(await s.receipts(["id-0", "id-2"])).toEqual({ "id-0": { status: "ok" }, "id-2": { status: "error", error: "MessageRateExceeded" } });

    // A failing batch stops the run: it and every later batch come back 'unsent'; accepted ones keep
    // their tickets so nobody is sent the same push twice.
    let n = 0;
    const logs: string[] = [];
    const partial = createExpoPushSender({
      fetchImpl: (async (_url: string, init: RequestInit) => {
        n++;
        if (n === 1) return Response.json({ data: (JSON.parse(String(init.body)) as unknown[]).map((_, i) => ({ status: "ok", id: `p-${i}` })) });
        return new Response("bad", { status: 500 });
      }) as unknown as typeof fetch,
      log: (msg) => logs.push(msg),
    });
    const many = Array.from({ length: 250 }, (_, i) => ({ to: token(), title: "t", body: `b${i}`, data: { url: "/follows" } }));
    const out = await partial.send(many);
    expect(n).toBe(2);
    expect(out).toHaveLength(250);
    expect(out.slice(0, 100).every((t) => t.status === "ok")).toBe(true);
    expect(out.slice(100).every((t) => t.status === "unsent")).toBe(true);
    expect(logs).toEqual(["push batch failed"]);
  });
});
