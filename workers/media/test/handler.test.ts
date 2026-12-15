import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { signMediaTicket } from "@mimii/domain";
import { describe, expect, it } from "vitest";
import { fileBucket } from "../src/file-bucket";
import { handleMedia } from "../src/handler";

const SECRET = new Uint8Array(32).fill(11);
const SECRET_B64 = Buffer.from(SECRET).toString("base64");
const KEY = "delivery/22222222-2222-4222-8222-222222222222/v1/a.m4a";
const root = mkdtempSync(join(tmpdir(), "media-"));
mkdirSync(join(root, "delivery/22222222-2222-4222-8222-222222222222/v1"), { recursive: true });
const DATA = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
writeFileSync(join(root, KEY), DATA);
const env = { PRIVATE: fileBucket(root), MEDIA_TICKET_SECRET: SECRET_B64, ALLOWED_ORIGINS: "https://web.test" };

async function ticket(over: Partial<{ key: string; now: number; ttl: number }> = {}) {
  const { ticket } = await signMediaTicket(
    { sub: "11111111-1111-4111-8111-111111111111", trk: "22222222-2222-4222-8222-222222222222", ast: "33333333-3333-4333-8333-333333333333", ver: 1, key: over.key ?? KEY, pur: "stream" },
    SECRET,
    { ttlSeconds: over.ttl ?? 300, nowSeconds: over.now ?? 1000 },
  );
  return ticket;
}
const req = (t: string, init: RequestInit = {}) => new Request(`https://media.test/m/${t}`, init);

describe("media worker", () => {
  it("serves the full object with private caching headers", async () => {
    const res = await handleMedia(req(await ticket()), env, 1001);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-length")).toBe("1000");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(DATA);
  });

  it("T16: serves a byte range from the middle without reading the whole file", async () => {
    const res = await handleMedia(req(await ticket(), { headers: { range: "bytes=500-509" } }), env, 1001);
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 500-509/1000");
    expect(res.headers.get("content-length")).toBe("10");
    expect(Buffer.from(await res.arrayBuffer())).toEqual(DATA.subarray(500, 510));
  });

  it("HEAD returns size and validators without a body", async () => {
    const res = await handleMedia(req(await ticket(), { method: "HEAD", headers: { range: "bytes=0-1" } }), env, 1001);
    expect(res.status).toBe(206);
    expect(res.headers.get("etag")).toMatch(/^".+"$/);
    expect(res.body).toBeNull();
  });

  it("T15: expired ticket → 403, out-of-range → 416 with total size", async () => {
    expect((await handleMedia(req(await ticket()), env, 1300)).status).toBe(403);
    const r416 = await handleMedia(req(await ticket(), { headers: { range: "bytes=5000-" } }), env, 1001);
    expect(r416.status).toBe(416);
    expect(r416.headers.get("content-range")).toBe("bytes */1000");
  });

  it("If-Range with a stale validator returns the full representation", async () => {
    const res = await handleMedia(req(await ticket(), { headers: { range: "bytes=0-1", "if-range": '"stale"' } }), env, 1001);
    expect(res.status).toBe(200);
  });

  it("rejects forged/garbage tickets and non-delivery keys", async () => {
    const t = await ticket();
    expect((await handleMedia(req(t.slice(0, -2) + "AA"), env, 1001)).status).toBe(403);
    expect((await handleMedia(req("v1.abc.def"), env, 1001)).status).toBe(403);
    await expect(ticket({ key: "masters/x.wav" })).rejects.toThrow();
    expect((await handleMedia(new Request("https://media.test/delivery/x"), env, 1001)).status).toBe(404);
    expect((await handleMedia(req(t, { method: "POST" }), env, 1001)).status).toBe(405);
  });

  it("accepts the ticket in an Authorization header so it stays out of URLs and logs", async () => {
    const t = await ticket();
    const res = await handleMedia(new Request("https://media.test/m", { headers: { authorization: `Bearer ${t}`, range: "bytes=0-9" } }), env, 1001);
    expect(res.status).toBe(206);
    expect((await handleMedia(new Request("https://media.test/m"), env, 1001)).status).toBe(401);
    expect((await handleMedia(new Request("https://media.test/m", { headers: { authorization: "Bearer v1.x.y" } }), env, 1001)).status).toBe(403);
  });

  it("only allowed origins receive CORS headers", async () => {
    const t = await ticket();
    const ok = await handleMedia(req(t, { headers: { origin: "https://web.test" } }), env, 1001);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://web.test");
    const bad = await handleMedia(req(t, { headers: { origin: "https://evil.test" } }), env, 1001);
    expect(bad.headers.get("access-control-allow-origin")).toBeNull();
  });

  it("photobook photos (ADR-0018): image/jpeg with the same private caching; purpose and key must match", async () => {
    const PHOTO = "photos/44444444-4444-4444-8444-444444444444/55555555-5555-4555-8555-555555555555/view.jpg";
    mkdirSync(join(root, "photos/44444444-4444-4444-8444-444444444444/55555555-5555-4555-8555-555555555555"), { recursive: true });
    writeFileSync(join(root, PHOTO), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    const sign = (key: string, pur: "photo" | "stream") =>
      signMediaTicket(
        { sub: "11111111-1111-4111-8111-111111111111", trk: "55555555-5555-4555-8555-555555555555", ast: "44444444-4444-4444-8444-444444444444", ver: 1, key, pur },
        SECRET,
        { ttlSeconds: 300, nowSeconds: 1000 },
      );
    const { ticket: t } = await sign(PHOTO, "photo");
    const res = await handleMedia(new Request("https://media.test/m", { headers: { authorization: `Bearer ${t}` } }), env, 1001);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    // A photo ticket cannot open audio, an audio ticket cannot open a photo, and masters are never reachable.
    await expect(sign(KEY, "photo")).rejects.toThrow();
    await expect(sign(PHOTO, "stream")).rejects.toThrow();
    await expect(sign("photo-masters/x/y.jpg", "photo")).rejects.toThrow();
  });

  it("purchase bonuses (ADR-0022): content type from the extension; bonus tickets only open bonus files", async () => {
    const DIR = "bonuses/44444444-4444-4444-8444-444444444444/66666666-6666-4666-8666-666666666666";
    mkdirSync(join(root, DIR, "m"), { recursive: true });
    const files: Array<[string, string]> = [
      [`${DIR}/m/77777777-7777-4777-8777-777777777777.jpg`, "image/jpeg"],
      [`${DIR}/thumb.jpg`, "image/jpeg"],
      [`${DIR}/video.mp4`, "video/mp4"],
      [`${DIR}/audio.m4a`, "audio/mp4"],
    ];
    const sign = (key: string, pur: "bonus" | "photo" | "stream") =>
      signMediaTicket(
        { sub: "11111111-1111-4111-8111-111111111111", trk: "66666666-6666-4666-8666-666666666666", ast: "44444444-4444-4444-8444-444444444444", ver: 1, key, pur },
        SECRET,
        { ttlSeconds: 300, nowSeconds: 1000 },
      );
    for (const [key, type] of files) {
      writeFileSync(join(root, key), Buffer.from([1, 2, 3, 4]));
      const { ticket: t } = await sign(key, "bonus");
      const res = await handleMedia(new Request("https://media.test/m", { headers: { authorization: `Bearer ${t}` } }), env, 1001);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(type);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      // A range works for video seeking.
      const part = await handleMedia(new Request("https://media.test/m", { headers: { authorization: `Bearer ${t}`, range: "bytes=1-2" } }), env, 1001);
      expect(part.status).toBe(206);
    }
    await expect(sign(`${DIR}/video.mp4`, "photo")).rejects.toThrow();
    await expect(sign(`${DIR}/video.mp4`, "stream")).rejects.toThrow();
    await expect(sign(KEY, "bonus")).rejects.toThrow();
    await expect(sign("bonus-masters/x/y.mp4", "bonus")).rejects.toThrow();
  });

  it("file downloads (ADR-0023): attachment with the UTF-8 name; only delivery audio and marked photo copies", async () => {
    const MARKED = "photos/44444444-4444-4444-8444-444444444444/55555555-5555-4555-8555-555555555555/m/77777777-7777-4777-8777-777777777777.jpg";
    mkdirSync(join(root, "photos/44444444-4444-4444-8444-444444444444/55555555-5555-4555-8555-555555555555/m"), { recursive: true });
    writeFileSync(join(root, MARKED), Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
    const sign = (key: string, pur: "file" | "stream" | "photo", fn?: string) =>
      signMediaTicket(
        { sub: "11111111-1111-4111-8111-111111111111", trk: "55555555-5555-4555-8555-555555555555", ast: "44444444-4444-4444-8444-444444444444", ver: 1, key, pur, ...(fn === undefined ? {} : { fn }) },
        SECRET,
        { ttlSeconds: 300, nowSeconds: 1000 },
      );
    const audio = await handleMedia(req((await sign(KEY, "file", "夜のささやき 01 おやすみ.m4a")).ticket, { headers: { origin: "https://web.test" } }), env, 1001);
    expect(audio.status).toBe(200);
    expect(audio.headers.get("content-type")).toBe("audio/mp4");
    expect(audio.headers.get("cache-control")).toBe("private, no-store");
    expect(audio.headers.get("content-disposition")).toBe(
      `attachment; filename="______ 01 ____.m4a"; filename*=UTF-8''${encodeURIComponent("夜のささやき 01 おやすみ.m4a")}`,
    );
    expect(audio.headers.get("access-control-expose-headers")).toContain("content-disposition");
    const photo = await handleMedia(req((await sign(MARKED, "file", "photo-001.jpg")).ticket), env, 1001);
    expect(photo.status).toBe(200);
    expect(photo.headers.get("content-type")).toBe("image/jpeg");
    expect(photo.headers.get("content-disposition")).toContain('filename="photo-001.jpg"');
    // Streaming and viewing stay inline.
    const inline = await handleMedia(req(await ticket()), env, 1001);
    expect(inline.headers.get("content-disposition")).toBeNull();
    // Never the unmarked viewing size, a thumbnail, a bonus or a master; the name goes with "file" only.
    await expect(sign("photos/44444444-4444-4444-8444-444444444444/55555555-5555-4555-8555-555555555555/view.jpg", "file", "a.jpg")).rejects.toThrow();
    await expect(sign("bonuses/44444444-4444-4444-8444-444444444444/66666666-6666-4666-8666-666666666666/video.mp4", "file", "a.mp4")).rejects.toThrow();
    await expect(sign("masters/x/y.wav", "file", "a.wav")).rejects.toThrow();
    await expect(sign(KEY, "file")).rejects.toThrow();
    await expect(sign(KEY, "stream", "a.m4a")).rejects.toThrow();
    await expect(sign(KEY, "file", 'a"b.m4a')).rejects.toThrow();
    await expect(sign(KEY, "file", "../a.m4a")).rejects.toThrow();
  });

  it("file bucket refuses path traversal", async () => {
    await expect(env.PRIVATE.head("../../etc/passwd")).resolves.toBeNull();
    await expect(env.PRIVATE.get("../../etc/passwd")).resolves.toBeNull();
  });
});
