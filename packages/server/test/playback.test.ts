import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OFFLINE_DEVICE_LIMIT } from "@mimii/domain";
import { describe, expect, it } from "vitest";
import { adminApi, createFileStore, getLibrary, getProduct, listCatalog, mediaLicense, mediaTicket } from "../src/index";
import { db, makeDeps, newUser, post, SEED, tokenFor } from "./helpers";

// Sprint 3: who may play what, and what changes when contracts end or playback is stopped.

const { deps } = makeDeps();
const store = createFileStore({ root: mkdtempSync(join(tmpdir(), "pb-")), baseUrl: "https://storage.test/api/dev/storage", secret: "s" });
const admin = adminApi({ db, verifyJwt: deps.verifyJwt, environment: "sandbox", publicBaseUrl: "https://public.test", store });

async function cms(method: string, path: string, user: string, body?: unknown) {
  const res = await admin(
    new Request(`https://api.test/v1/admin/${path}`, {
      method,
      headers: { authorization: `Bearer ${await tokenFor(user, { aal: "aal2" })}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    path.split("/"),
  );
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function staff(role: string) {
  const u = await newUser();
  await db.query("insert into staff_roles(user_id, role) values ($1,$2)", [u, role]);
  return u;
}

async function buy(user: string, slug: string, tx = `tx-pb-${user}-${slug}`) {
  await db.query("select * from apply_verified_purchase('apple','sandbox',$1,$2,$3,480,'JPY',now())", [user, slug.includes(".") ? slug : SEED.sku(slug), tx]);
}

const auth = async (u: string) => ({ authorization: `Bearer ${await tokenFor(u)}` });
const ticket = async (u: string, trackId: string) => mediaTicket(deps)(post("/x", { trackId, purpose: "stream" }, await auth(u)));
const license = async (u: string, trackId: string, deviceId: string, assetVersion: number) =>
  mediaLicense(deps)(post("/x", { trackId, deviceId, assetVersion }, await auth(u)));
async function libraryItem(u: string, trackId: string) {
  const res = await getLibrary(deps)(new Request("https://api.test/v1/library?limit=50", { headers: await auth(u) }));
  return ((await res.json()).items as { trackId: string; grant: string; assetVersion: number | null }[]).find((i) => i.trackId === trackId);
}

describe("stopping playback for existing buyers (separate from delisting)", () => {
  it("admin only, needs a basis, is audited, and is reversible", async () => {
    const track = SEED.track(3, 3);
    const buyer = await buy1("short-3-3");
    const [ed, ad] = [await staff("editor"), await staff("admin")];
    expect((await ticket(buyer, track)).status).toBe(200);

    // editors cannot (403, denial audited); admins must give a real basis
    expect((await cms("POST", `tracks/${track}/playback-block`, ed, { basis: "rights holder request #42" })).status).toBe(403);
    expect((await db.query("select count(*)::int n from audit_logs where actor = $1 and action = 'track.block_playback' and outcome = 'denied'", [ed])).rows[0].n).toBe(1);
    expect((await cms("POST", `tracks/${track}/playback-block`, ad, { basis: "short" })).status).toBe(400);

    const blocked = await cms("POST", `tracks/${track}/playback-block`, ad, { basis: "rights holder request #42 (legal review 2026-12)" });
    expect(blocked.status).toBe(200);
    expect(blocked.body).toMatchObject({ playbackBlocked: true, playbackBlockedReason: "rights holder request #42 (legal review 2026-12)" });
    // no stream, no offline license, library says why (and still lists the purchase)
    expect((await ticket(buyer, track)).status).toBe(403);
    expect((await license(buyer, track, "device-block-1", 1)).status).toBe(403);
    expect(await libraryItem(buyer, track)).toMatchObject({ grant: "blocked", assetVersion: null });
    // blocking twice does not write a second audit entry
    await cms("POST", `tracks/${track}/playback-block`, ad, { basis: "rights holder request #42 (again)" });
    expect((await db.query("select count(*)::int n from audit_logs where entity_id = $1 and action = 'track.block_playback' and outcome = 'ok'", [track])).rows[0].n).toBe(1);

    expect((await cms("POST", `tracks/${track}/playback-unblock`, ed, { note: "resolved" })).status).toBe(403);
    const unblocked = await cms("POST", `tracks/${track}/playback-unblock`, ad, { note: "rights holder withdrew the request" });
    expect(unblocked.body).toMatchObject({ playbackBlocked: false, playbackBlockedReason: null });
    expect((await ticket(buyer, track)).status).toBe(200);
    expect(await libraryItem(buyer, track)).toMatchObject({ grant: "active" });
    const log = (await db.query("select detail from audit_logs where entity_id = $1 and action = 'track.unblock_playback'", [track])).rows[0].detail;
    expect(log).toMatchObject({ note: "rights holder withdrew the request", previous_basis: "rights holder request #42 (legal review 2026-12)" });
  });
});

async function buy1(slug: string) {
  const u = await newUser();
  await buy(u, slug);
  return u;
}

describe("contract end stops new sales, not existing playback (T14)", () => {
  it("catalog / product page / checkout follow the contract; buyers keep playing; admins see the cast", async () => {
    const cast = (await db.query("insert into casts(slug,name,published,image_approved) values ('pb-contract','契約終了検証',true,true) returning id")).rows[0].id;
    await db.query("insert into cast_contracts(cast_id, adult_verified, starts_at, continuing_access, terms_ref) values ($1, true, '2026-01-01', false, 'TEST-PB')", [cast]);
    const track = (await db.query("insert into tracks(cast_id,title,duration_ms,artwork_approved,status) values ($1,'pb',600000,true,'published') returning id", [cast])).rows[0].id;
    await db.query("insert into assets(track_id,kind,bucket,object_key,version,state,qc_passed) values ($1,'delivery','private',$2,1,'ready',true)", [track, `delivery/${track}/v1/audio.m4a`]);
    const product = (await db.query(
      "insert into products(slug,title,cast_id,kind,price_jpy) values ('pb-contract-short','pb',$1,'short',480) returning id", [cast],
    )).rows[0].id;
    await db.query("insert into product_tracks values ($1,$2,1)", [product, track]);
    await db.query("insert into skus(product_id,provider,external_id,active) values ($1,'apple','pb.contract.short',true)", [product]);
    await db.query("insert into skus(product_id,provider,external_id,environment,active) values ($1,'stripe','price_pb_contract','sandbox',true)", [product]);
    await db.query("update products set status = 'published', published_at = now() where id = $1", [product]);

    const inCatalog = async () => {
      const res = await listCatalog(deps)(new Request("https://api.test/v1/catalog?cast=pb-contract"));
      return ((await res.json()).items as { id: string }[]).some((i) => i.id === product);
    };
    const page = async (u?: string) =>
      (await getProduct(deps)(new Request("https://api.test/v1/products/x", u ? { headers: await auth(u) } : {}), "pb-contract-short")).json();

    const buyer = await newUser();
    await buy(buyer, "pb.contract.short");
    expect(await inCatalog()).toBe(true);
    expect((await page()).purchasable).toBe(true);

    await db.query("update cast_contracts set ends_at = now() - interval '1 minute' where cast_id = $1", [cast]);
    expect(await inCatalog()).toBe(false);
    const p = await page(buyer);
    expect(p.purchasable).toBe(false); // the page stays reachable so buyers see what they own
    expect(p.ownedTrackIds).toEqual([track]);
    await expect(db.query("select * from create_checkout_order($1,$2,'idem-pb-contract','sandbox')", [await newUser(), product])).rejects.toThrow(/not_for_sale/);
    expect((await ticket(buyer, track)).status).toBe(200); // playback is a separate decision

    const [ad, ed] = [await staff("admin"), await staff("editor")];
    const forAdmin = (await cms("GET", "overview", ad)).body.contractEnded.find((c: { castId: string }) => c.castId === cast);
    expect(forAdmin).toMatchObject({ castName: "契約終了検証", continuingAccess: false, trackCount: 1, blockedTrackCount: 0 });
    expect(forAdmin.endedAt).not.toBeNull();
    expect((await cms("GET", "overview", ed)).body.contractEnded).toEqual([]); // contract details are admin/finance only
  });
});

describe("audio on sale is fixed", () => {
  it("a track in a published product cannot get a new master (409); the CMS says so", async () => {
    const ed = await staff("editor");
    const track = SEED.track(5, 2);
    const res = await cms("POST", "assets/upload", ed, { trackId: track, bytes: 1024, sha256: "e".repeat(64), contentType: "audio/flac" });
    expect(res.status).toBe(409);
    expect((await cms("GET", `tracks/${track}`, ed)).body.contentLocked).toBe(true);
  });
});

describe("machine-readable error reasons for the apps", () => {
  it("409 stale_asset when a newer audio version exists, 409 device_limit at the device cap", async () => {
    const track = SEED.track(3, 4);
    const buyer = await buy1("short-3-4");
    expect((await license(buyer, track, "device-reason-0", 1)).status).toBe(200);

    // a corrected delivery (v2) passed QC: old downloads must be replaced, not deleted silently
    await db.query("insert into assets(track_id,kind,bucket,object_key,version,state,qc_passed) values ($1,'delivery','private',$2,2,'ready',true)", [track, `delivery/${track}/v2/audio.m4a`]);
    const stale = await license(buyer, track, "device-reason-0", 1);
    expect(stale.status).toBe(409);
    expect((await stale.json()).error).toMatchObject({ code: "conflict", reason: "stale_asset" });
    expect((await (await ticket(buyer, track)).json()).assetVersion).toBe(2);

    // the terms promise OFFLINE_DEVICE_LIMIT devices (legal.ts); the DB enforces the same number
    for (let i = 1; i < OFFLINE_DEVICE_LIMIT; i++) expect((await license(buyer, track, `device-reason-${i}`, 2)).status).toBe(200);
    const sixth = await license(buyer, track, `device-reason-${OFFLINE_DEVICE_LIMIT}`, 2);
    expect(sixth.status).toBe(409);
    expect((await sixth.json()).error).toMatchObject({ code: "conflict", reason: "device_limit" });
    // errors without a reason keep the old shape
    const forbidden = await license(await newUser(), track, "device-other-x", 2);
    expect(Object.keys((await forbidden.json()).error).sort()).toEqual(["code", "message", "requestId"]);
  });
});
