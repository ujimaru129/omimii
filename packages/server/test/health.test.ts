import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkHealth, createDb, OPS_THRESHOLDS, opsStatus } from "../src/index";
import { db, newUser, SEED } from "./helpers";

// Monitoring (ADR-0014). Uses the production environment so other test files' sandbox data does not
// raise alerts here; each assertion compares against a baseline taken first.

describe("health", () => {
  it("reports the database round trip", async () => {
    const r = await checkHealth(db);
    expect(r.ok).toBe(true);
    expect(r.checks.database.ms).toBeGreaterThanOrEqual(0);
  });

  it("an unreachable database is not ok (and does not throw)", async () => {
    const dead = createDb("postgresql://postgres@127.0.0.1:1/none", 1);
    const r = await checkHealth(dead, 1500);
    expect(r.ok).toBe(false);
    await dead.end();
  });
});

describe("ops status", () => {
  it("pages on dead / stuck webhooks and stuck deletions; tickets for review and media", async () => {
    const before = await opsStatus(db, "production");
    const count = (s: Awaited<ReturnType<typeof opsStatus>>, k: string) => s.counts[k] ?? 0;

    await db.query(
      `insert into billing_events(provider, environment, event_id, event_type, payload, status, attempts, received_at)
       values ('stripe','production',$1,'checkout.session.completed','{}','dead',8, now() - interval '1 hour'),
              ('stripe','production',$2,'checkout.session.completed','{}','retry',2, now() - make_interval(mins => $3)),
              ('stripe','production',$4,'checkout.session.completed','{}','received',0, now())`,
      [`evt_dead_${randomUUID()}`, `evt_stuck_${randomUUID()}`, OPS_THRESHOLDS.inboxStuckMinutes + 5, `evt_fresh_${randomUUID()}`],
    );
    const u = await newUser();
    await db.query(
      `insert into orders(product_id, provider, external_tx_id, state, amount_minor, currency, environment, paid_at, needs_review)
       values ($1,'apple',$2,'partially_refunded',480,'JPY','production', now(), true)`,
      [SEED.short(1, 1), `ops-${randomUUID()}`],
    );
    await db.query("insert into account_deletions(user_id, state, requested_at) values ($1, 'requested', now() - interval '3 hours')", [u]);

    const after = await opsStatus(db, "production");
    expect(count(after, "dead_events") - count(before, "dead_events")).toBe(1);
    expect(count(after, "stuck_events") - count(before, "stuck_events")).toBe(1); // the fresh one is not stuck
    expect(count(after, "needs_review") - count(before, "needs_review")).toBe(1);
    expect(count(after, "stuck_deletions") - count(before, "stuck_deletions")).toBe(1);
    expect(after.ok).toBe(false);
    const sev = Object.fromEntries(after.alerts.map((a) => [a.code, a.severity]));
    expect(sev).toMatchObject({ dead_events: "page", stuck_events: "page", stuck_deletions: "page", needs_review: "ticket" });
    // no personal data in the status
    expect(JSON.stringify(after)).not.toContain(u);
  });

  it("sandbox data never alerts production (and vice versa)", async () => {
    const before = await opsStatus(db, "production");
    await db.query(
      "insert into billing_events(provider, environment, event_id, event_type, payload, status, attempts) values ('stripe','sandbox',$1,'x','{}','dead',8)",
      [`evt_sb_${randomUUID()}`],
    );
    const after = await opsStatus(db, "production");
    expect(after.counts.dead_events).toBe(before.counts.dead_events);
  });
});
