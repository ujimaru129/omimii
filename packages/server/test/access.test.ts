import { evaluateOfflineLicense, publicKeyFromSecret, verifyMediaTicket } from "@mimii/domain";
import { describe, expect, it } from "vitest";
import {
  adminApi,
  type ApiDeps,
  createFileStore,
  deleteAccount,
  getProduct,
  mediaLicense,
  mediaTicket,
  saveProgress,
} from "../src/index";
import { db, makeDeps, newUser, post, SEED, tokenFor } from "./helpers";

async function grantDirect(user: string, slug: string) {
  // Same function the verified webhook path uses; called directly to set up media tests.
  await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,480,'JPY',now())", [user, SEED.sku(slug), `tx-direct-${user}-${slug}`]);
}

describe("database posture (RLS default deny)", () => {
  it("anon/authenticated cannot read tables or call functions; service_role can", async () => {
    const c = await db.connect();
    try {
      for (const role of ["anon", "authenticated"]) {
        await c.query("begin");
        await c.query(`set local role ${role}`);
        await expect(c.query("select * from public.purchase_grants limit 1")).rejects.toThrow(/permission denied/);
        await c.query("rollback");
        await c.query("begin");
        await c.query(`set local role ${role}`);
        await expect(c.query("select public.has_track_access(gen_random_uuid(), gen_random_uuid(), 'production')")).rejects.toThrow(/permission denied/);
        await c.query("rollback");
      }
      await c.query("begin");
      await c.query("set local role service_role");
      // Other test files add products; the 30 seed products must at least be visible.
      const r = await c.query("select count(*)::int n from public.products");
      expect(r.rows[0].n).toBeGreaterThanOrEqual(30);
      await c.query("rollback");
    } finally {
      c.release();
    }
  });

  it("audit log is append-only", async () => {
    await db.query("select audit(null, 'test', null, '{}')");
    await expect(db.query("delete from audit_logs")).rejects.toThrow(/append-only/);
  });
});

describe("catalog and preview", () => {
  it("T01: guest sees product and an independent preview URL, never a full-audio URL", async () => {
    const { deps } = makeDeps();
    const res = await getProduct(deps)(new Request("https://api.test/v1/products/x"), SEED.story(1));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tracks).toHaveLength(5);
    expect(body.previewUrl).toMatch(/^https:\/\/previews\.test\/previews\//);
    expect(JSON.stringify(body)).not.toMatch(/delivery\//);
    expect(body.ownedTrackIds).toEqual([]);
    expect(res.headers.get("cache-control")).toContain("no-store");
  });
  it("shows owned tracks and hides purchase when everything is owned", async () => {
    const { deps } = makeDeps();
    const u = await newUser();
    await grantDirect(u, "short-1-4");
    const auth = { headers: { authorization: `Bearer ${await tokenFor(u)}` } };
    const single = await (await getProduct(deps)(new Request("https://api.test/x", auth), SEED.short(1, 4))).json();
    expect(single.purchasable).toBe(false);
    const set = await (await getProduct(deps)(new Request("https://api.test/x", auth), SEED.story(1))).json();
    expect(set.ownedTrackIds).toEqual([SEED.track(1, 4)]); // duplicate warning data for P01/B01
    expect(set.purchasable).toBe(true);
  });
});

describe("media tickets", () => {
  it("T02: a non-owner probing a track id gets 403 and no URL", async () => {
    const { deps } = makeDeps();
    const u = await newUser();
    const res = await mediaTicket(deps)(post("/v1/media/ticket", { trackId: SEED.track(2, 2), purpose: "stream" }, { authorization: `Bearer ${await tokenFor(u)}` }));
    expect(res.status).toBe(403);
    expect(JSON.stringify(await res.json())).not.toMatch(/https:/);
    const unknown = await mediaTicket(deps)(post("/v1/media/ticket", { trackId: "99999999-9999-4999-8999-999999999999", purpose: "stream" }, { authorization: `Bearer ${await tokenFor(u)}` }));
    expect(unknown.status).toBe(403); // indistinguishable from "exists but not owned"
  });

  it("T03: missing, forged or wrong-audience JWTs are 401", async () => {
    const { deps } = makeDeps();
    const u = await newUser();
    const body = { trackId: SEED.track(2, 2), purpose: "stream" };
    expect((await mediaTicket(deps)(post("/x", body))).status).toBe(401);
    expect((await mediaTicket(deps)(post("/x", body, { authorization: `Bearer ${await tokenFor(u, { key: "other" })}` }))).status).toBe(401);
    expect((await mediaTicket(deps)(post("/x", body, { authorization: `Bearer ${await tokenFor(u, { audience: "service_role" })}` }))).status).toBe(401);
  });

  it("owner gets a short-lived ticket bound to user/track/asset", async () => {
    const { deps } = makeDeps();
    const u = await newUser();
    await grantDirect(u, "short-2-2");
    const res = await mediaTicket(deps)(post("/x", { trackId: SEED.track(2, 2), purpose: "stream" }, { authorization: `Bearer ${await tokenFor(u)}` }));
    expect(res.status).toBe(200);
    const { url, expiresAt, stream } = await res.json();
    const ticket = url.split("/m/")[1];
    expect(stream).toEqual({ url: "https://media.test/m", headers: { authorization: `Bearer ${ticket}` } });
    const v = await verifyMediaTicket(ticket, deps.mediaTicketSecret);
    expect(v.ok && v.payload.sub).toBe(u);
    expect(v.ok && v.payload.key).toMatch(/^delivery\//);
    expect(new Date(expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(300_000);
  });

  it("T14: delisting stops new sales but existing buyers keep playback; blocking needs admin + basis", async () => {
    const { deps } = makeDeps();
    const u = await newUser();
    await grantDirect(u, "short-3-5");
    const editor = await newUser();
    await db.query("insert into staff_roles(user_id, role) values ($1,'editor')", [editor]);
    await db.query("select delist_product($1,$2,'contract renegotiation')", [editor, SEED.short(3, 5)]);
    const buyer2 = await newUser();
    await expect(db.query("select * from create_checkout_order($1,$2,'idem-delisted-1','sandbox')", [buyer2, SEED.short(3, 5)])).rejects.toThrow(/not_for_sale/);
    const ok = await mediaTicket(deps)(post("/x", { trackId: SEED.track(3, 5), purpose: "stream" }, { authorization: `Bearer ${await tokenFor(u)}` }));
    expect(ok.status).toBe(200);
    await expect(db.query("select block_track_playback($1,$2,'legal basis: court order #1')", [editor, SEED.track(3, 5)])).rejects.toThrow(/forbidden/);
  });

  it("T19/T20: offline license is issued for owners and refused after refund", async () => {
    const { deps } = makeDeps();
    const u = await newUser();
    await grantDirect(u, "short-4-4");
    const auth = { authorization: `Bearer ${await tokenFor(u)}` };
    const res = await mediaLicense(deps)(post("/x", { trackId: SEED.track(4, 4), deviceId: "device-abc-123", assetVersion: 1 }, auth));
    expect(res.status).toBe(200);
    const { license, serverTime } = await res.json();
    const decision = evaluateOfflineLicense(license, publicKeyFromSecret(deps.licenseSigningKey), {
      userId: u, deviceId: "device-abc-123", nowMs: Date.now(), highWaterMs: new Date(serverTime).getTime(),
    });
    expect(decision.ok).toBe(true);
    await db.query("select * from apply_refund('apple','sandbox',$1,'full','test refund')", [`tx-direct-${u}-short-4-4`]);
    const lic = await db.query("select count(*)::int n from device_licenses where user_id = $1 and revoked_at is null", [u]);
    expect(lic.rows[0].n).toBe(0);
    const again = await mediaLicense(deps)(post("/x", { trackId: SEED.track(4, 4), deviceId: "device-abc-123", assetVersion: 1 }, auth));
    expect(again.status).toBe(403);
    const stale = await mediaLicense(deps)(post("/x", { trackId: SEED.track(4, 4), deviceId: "device-abc-123", assetVersion: 2 }, auth));
    expect(stale.status).toBe(403);
  });

  it("progress is saved only for owned tracks and within duration", async () => {
    const { deps } = makeDeps();
    const u = await newUser();
    await grantDirect(u, "short-5-3");
    const auth = { authorization: `Bearer ${await tokenFor(u)}` };
    const put = (track: string, positionMs: number) =>
      saveProgress(deps)(new Request("https://api.test/x", { method: "PUT", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ positionMs }) }), track);
    expect((await put(SEED.track(5, 3), 120_000)).status).toBe(200);
    expect((await put(SEED.track(5, 3), 700_000)).status).toBe(400);
    expect((await put(SEED.track(5, 2), 1000)).status).toBe(403);
  });
});

const admin = (deps: ApiDeps) =>
  adminApi({
    db: deps.db, verifyJwt: deps.verifyJwt, environment: deps.environment, publicBaseUrl: deps.previewBaseUrl,
    store: createFileStore({ root: "/nonexistent", baseUrl: "https://storage.test", secret: "x" }),
  });
const adminUpsertContract = (deps: ApiDeps) => (req: Request) => admin(deps)(req, ["contracts"]);
const adminPublish = (deps: ApiDeps) => (req: Request, product: string) => admin(deps)(req, ["products", product, "publish"]);

describe("staff authorization and publish gate", () => {
  it("seed products satisfy every publish gate in sandbox", async () => {
    const r = await db.query(
      "select p.slug, b from products p cross join lateral publish_blockers(p.id, 'sandbox') b where p.slug ~ '^(short|story)-[0-9]'",
    );
    expect(r.rows).toEqual([]);
  });

  it("T22: editor cannot change contracts (403 + audit); MFA is required for staff", async () => {
    const { deps } = makeDeps();
    const editor = await newUser();
    await db.query("insert into staff_roles(user_id, role) values ($1,'editor')", [editor]);
    const body = { castId: "00000000-0000-4000-8000-000000000000", agencyId: null, adultVerified: true, startsAt: "2026-01-01T00:00:00+09:00", endsAt: null, continuingAccess: true, termsRef: "x", royaltyBps: 1000 };
    const res = await adminUpsertContract(deps)(post("/x", body, { authorization: `Bearer ${await tokenFor(editor, { aal: "aal2" })}` }));
    expect(res.status).toBe(403);
    const audit = await db.query("select outcome from audit_logs where actor = $1 and action = 'contract.upsert'", [editor]);
    expect(audit.rows).toEqual([{ outcome: "denied" }]);
    const admin = await newUser();
    await db.query("insert into staff_roles(user_id, role) values ($1,'admin')", [admin]);
    const noMfa = await adminUpsertContract(deps)(post("/x", body, { authorization: `Bearer ${await tokenFor(admin, { aal: "aal1" })}` }));
    expect(noMfa.status).toBe(403);
  });

  it("T23: publishing is refused for unverified QC / expired contract / missing second approval", async () => {
    const { deps } = makeDeps();
    const [ed1, ed2] = [await newUser(), await newUser()];
    await db.query("insert into staff_roles(user_id, role) values ($1,'editor'),($2,'editor')", [ed1, ed2]);
    // new draft product on a new cast with an expired contract and an un-QC'd delivery asset
    const cast = (await db.query("insert into casts(slug,name,published,image_approved) values ('gate-cast','ゲート検証',true,true) returning id")).rows[0].id;
    await db.query("insert into cast_contracts(cast_id, adult_verified, starts_at, ends_at, terms_ref) values ($1, true, '2025-01-01', '2025-06-01', 'TEST')", [cast]);
    const track = (await db.query("insert into tracks(cast_id,title,duration_ms,artwork_approved) values ($1,'gate',600000,true) returning id", [cast])).rows[0].id;
    await db.query("insert into assets(track_id,kind,bucket,object_key,version,state,qc_passed) values ($1,'delivery','private','delivery/gate/v1.m4a',1,'ready',false)", [track]);
    await db.query("insert into assets(track_id,kind,bucket,object_key,version,state,qc_passed,duration_ms) values ($1,'preview','public','previews/gate/v1.m4a',1,'ready',true,60000)", [track]);
    const product = (await db.query("insert into products(slug,title,cast_id,kind,price_jpy) values ('gate-short','gate',$1,'short',480) returning id", [cast])).rows[0].id;
    await db.query("insert into product_tracks values ($1,$2,1)", [product, track]);
    for (const p of ["apple", "google"]) await db.query("insert into skus(product_id,provider,external_id,active) values ($1,$2,$3,true)", [product, p, `gate.${p}`]);
    await db.query("insert into skus(product_id,provider,external_id,environment,active) values ($1,'stripe','price_gate','sandbox',true)", [product]);

    const publish = async (who: string, v: number) =>
      adminPublish(deps)(post("/x", { expectedVersion: v }, { authorization: `Bearer ${await tokenFor(who, { aal: "aal2" })}` }), product);
    let res = await publish(ed1, 1);
    expect(res.status).toBe(409);
    const msg = (await res.json()).error.message as string;
    expect(msg).toContain("contract_not_active");
    expect(msg).toContain("delivery_asset_not_ready");
    expect(msg).toContain("second_approval_missing");

    await db.query("update cast_contracts set ends_at = null where cast_id = $1", [cast]);
    await db.query("update assets set qc_passed = true where object_key = 'delivery/gate/v1.m4a'");
    await db.query("select approve_product($1,$2,1)", [ed2, product]);
    expect((await publish(ed1, 7)).status).toBe(409); // stale expectedVersion
    res = await publish(ed1, 1);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: 2 });
    await expect(db.query("insert into product_tracks values ($1,$2,2)", [product, SEED.track(1, 1)])).rejects.toThrow(/frozen/);
  });
});

describe("account deletion", () => {
  it("T26: requires recent re-auth; removes personal data, keeps de-identified orders", async () => {
    const { deps, deleted } = makeDeps();
    const u = await newUser();
    await grantDirect(u, "short-1-5");
    await db.query("insert into follows(user_id, cast_id) values ($1,$2)", [u, SEED.track(1, 1) && (await db.query("select id from casts limit 1")).rows[0].id]);
    const stale = await deleteAccount(deps)(new Request("https://api.test/v1/account", { method: "DELETE", headers: { authorization: `Bearer ${await tokenFor(u, { authTime: Math.floor(Date.now() / 1000) - 3600 })}` } }));
    expect(stale.status).toBe(403);
    const res = await deleteAccount(deps)(new Request("https://api.test/v1/account", { method: "DELETE", headers: { authorization: `Bearer ${await tokenFor(u)}` } }));
    expect(res.status).toBe(202);
    expect(deleted).toEqual([u]);
    expect((await db.query("select count(*)::int n from follows where user_id = $1", [u])).rows[0].n).toBe(0);
    const order = await db.query("select user_id, state from orders where external_tx_id = $1", [`tx-direct-${u}-short-1-5`]);
    expect(order.rows[0]).toEqual({ user_id: null, state: "paid" });
    const reqRow = await db.query("select state, user_id, orders_retained from account_deletions where id = $1", [(await res.json()).deletionId]);
    expect(reqRow.rows[0]).toEqual({ state: "completed", user_id: null, orders_retained: 1 });
  });
});
