import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type AdminAuditPage, AUDIT_ACTION_LABEL, AUDIT_PAGE_SIZE, describeAuditDetail } from "@mimii/domain";
import { beforeAll, describe, expect, it } from "vitest";
import { adminApi, createFileStore } from "../src/index";
import { db, makeDeps, newUser, SEED, tokenFor } from "./helpers";

// The CMS audit log page (UI review M81–M83): filters, 「閲覧の記録を隠す」, names of the target, Japanese names
// for every action. Entries are written straight into audit_logs in 2033 (append-only: inserts are allowed) so
// other test files never mix in.

const { deps } = makeDeps();
const store = createFileStore({ root: mkdtempSync(join(tmpdir(), "audit-")), baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
const admin = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store });

async function get(qs: string, user: string, aal = "aal2") {
  const res = await admin(new Request(`https://api.test/v1/admin/audit${qs}`, { headers: { authorization: `Bearer ${await tokenFor(user, { aal })}` } }), ["audit"]);
  return { status: res.status, body: (await res.json()) as AdminAuditPage };
}
async function staff(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}
const log = (actor: string, action: string, at: string, o: { outcome?: string; entity?: string; detail?: unknown } = {}) =>
  db.query("insert into audit_logs(actor, action, outcome, entity_id, detail, created_at) values ($1,$2,$3,$4,$5,$6)", [
    actor, action, o.outcome ?? "ok", o.entity ?? null, JSON.stringify(o.detail ?? {}), at,
  ]);

describe("GET /v1/admin/audit", () => {
  let ad: string, a: string, b: string;
  const range = "from=2033-04-01&to=2033-04-30";
  beforeAll(async () => {
    [ad, a, b] = await Promise.all([staff("admin"), staff("finance"), staff("editor")]);
    // 2033-04-01 00:30 JST is 2033-03-31 15:30Z: inside April in Japan.
    await log(a, "card.sale", "2033-03-31T15:30:00Z", { entity: SEED.story(1), detail: { soldOn: "2033-03-30", quantity: 1, unitAmountJpy: 480 } });
    await log(a, "sales.read", "2033-04-02T03:00:00Z");
    await log(b, "product.update", "2033-04-03T03:00:00Z", { entity: SEED.story(1), detail: { title: "x", from_version: 2 } });
    await log(b, "sales.read", "2033-04-04T03:00:00Z", { outcome: "denied", detail: { reason: "role", roles: ["finance"] } });
    await log(b, "card.read", "2033-05-01T03:00:00Z"); // May in Japan
  });

  it("is admin only (aal2), and the denial is logged", async () => {
    expect((await get("", b)).status).toBe(403);
    expect((await get("", ad, "aal1")).status).toBe(403);
    const denied = await db.query("select count(*)::int as n from audit_logs where actor = $1 and action = 'audit.read' and outcome = 'denied'", [b]);
    expect(denied.rows[0]?.n).toBeGreaterThanOrEqual(1);
    expect((await get("", ad)).status).toBe(200);
  });

  it("filters by Japan days, actor, action and area; hides successful views but keeps refused ones", async () => {
    const all = await get(`?${range}`, ad);
    const mine = (p: AdminAuditPage) => p.items.filter((x) => x.actor === a || x.actor === b).map((x) => x.action);
    expect(mine(all.body)).toEqual(["sales.read", "product.update", "sales.read", "card.sale"]);
    expect(mine((await get(`?${range}&actor=${b}`, ad)).body)).toEqual(["sales.read", "product.update"]);
    expect(mine((await get(`?${range}&action=card.*`, ad)).body)).toEqual(["card.sale"]);
    expect(mine((await get(`?${range}&action=sales.read`, ad)).body)).toEqual(["sales.read", "sales.read"]);
    const noViews = (await get(`?${range}&hideViews=1`, ad)).body.items.filter((x) => x.actor === a || x.actor === b);
    expect(noViews.map((x) => [x.action, x.outcome])).toEqual([["sales.read", "denied"], ["product.update", "ok"], ["card.sale", "ok"]]);
    expect(mine((await get("?from=2033-05-01&to=2033-05-01", ad)).body)).toEqual(["card.read"]);
    expect(all.body.actors.map((x) => x.id)).toEqual(expect.arrayContaining([ad, a, b]));
  });

  it("names the target with a link to its CMS page", async () => {
    const r = await get(`?${range}&actor=${a}`, ad);
    const sale = r.body.items.find((x) => x.action === "card.sale");
    const title = (await db.query("select title from products where id = $1", [SEED.story(1)])).rows[0].title;
    expect(sale?.entity).toEqual({ kind: "product", name: title, href: `/admin/products/${SEED.story(1)}` });
    expect(r.body.items.find((x) => x.action === "sales.read")?.entity).toBeNull();
  });

  it("pages with before= and says when more remain", async () => {
    const u = await staff("support");
    for (let i = 0; i < AUDIT_PAGE_SIZE + 2; i++) await log(u, "order.read", `2033-06-01T03:${String(i % 60).padStart(2, "0")}:00Z`);
    const first = await get(`?actor=${u}`, ad);
    expect(first.body.items).toHaveLength(AUDIT_PAGE_SIZE);
    expect(first.body.hasMore).toBe(true);
    const next = await get(`?actor=${u}&before=${first.body.items.at(-1)?.id}`, ad);
    expect(next.body.items).toHaveLength(2);
    expect(next.body.hasMore).toBe(false);
  });

  it("rejects malformed filters", async () => {
    for (const qs of ["?actor=x", "?from=2033-4-1", "?from=2033-04-02&to=2033-04-01", "?action=card.%25", "?hideViews=yes", "?evil=1", "?before=-1"]) {
      expect((await get(qs, ad)).status).toBe(400);
    }
  });
});

describe("audit log wording", () => {
  it("every action the server writes has a Japanese name", () => {
    const root = fileURLToPath(new URL("../../../", import.meta.url));
    const files = [
      ...readdirSync(join(root, "packages/server/src"), { recursive: true }).map(String).filter((f) => f.endsWith(".ts")).map((f) => join(root, "packages/server/src", f)),
      ...readdirSync(join(root, "supabase/migrations")).filter((f) => f.endsWith(".sql")).map((f) => join(root, "supabase/migrations", f)),
    ];
    const actions = new Set<string>();
    for (const f of files) {
      const s = readFileSync(f, "utf8");
      for (const m of s.matchAll(/(?:audit|staff|requireStaff)\(([^;]{0,400}?)\)/gs)) {
        for (const a of (m[1] ?? "").matchAll(/['"`]([a-z_]+\.[a-z_]+)(\.\$\{[^}]+\})?['"`]/g)) actions.add(a[1] + (a[2] ? ".*" : ""));
      }
    }
    expect(actions.size).toBeGreaterThan(100);
    const missing = [...actions].filter((a) =>
      a.endsWith(".*") ? !Object.keys(AUDIT_ACTION_LABEL).some((k) => k.startsWith(a.slice(0, -1))) : !AUDIT_ACTION_LABEL[a]);
    expect(missing).toEqual([]);
  });

  it("turns the detail into a plain line", () => {
    expect(describeAuditDetail("card.sale", "ok", { sale: "87c5", soldOn: "2026-11-29", bookedOn: "2026-12-01", quantity: 1, unitAmountJpy: 480, channel: "shop", counterparty: "テスト書店", environment: "production" }))
      .toBe("お店（卸・委託）・テスト書店・販売日 2026/11/29・計上日 2026/12/01・1枚・¥480／枚");
    expect(describeAuditDetail("sales.read", "denied", { reason: "role", roles: ["finance"] })).toBe("権限がないため拒否（必要な役割：経理）");
    expect(describeAuditDetail("contract.card_rate", "ok", { cast_id: "x", before: null, after: 1500 })).toBe("料率 契約と同じ→15%");
    expect(describeAuditDetail("royalty.settings", "ok", { before: { taxRateBps: 1000, feeBps: { apple: 1500 } }, after: { taxRateBps: 800, feeBps: { apple: 1500 } } })).toBe("消費税率 10%→8%");
    expect(describeAuditDetail("product.update", "ok", { title: "新しい題名", from_version: 3 })).toBe("変更した項目：題名");
    expect(describeAuditDetail("card.batch_void", "ok", { voided: 12, reason: "印刷ミスで刷り直し" })).toBe("12枚を無効・理由「印刷ミスで刷り直し」");
    expect(describeAuditDetail("order.read", "ok", {})).toBe("");
  });
});
