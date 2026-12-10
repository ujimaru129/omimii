/**
 * Phase0 server-side media check against a running media Worker (wrangler dev / local-server).
 * Signs tickets with MEDIA_TICKET_SECRET and exercises: HEAD, mid-file Range (T16), 416,
 * expired ticket (T15), forged ticket, ffmpeg decode after a mid-file seek over HTTP.
 *
 *   MEDIA_TICKET_SECRET=... MEDIA_URL=http://127.0.0.1:8787 OBJECT_KEY=delivery/x/v1/audio.m4a \
 *   DURATION_S=10800 pnpm --filter @mimii/media-worker poc:check
 */
import { execFileSync } from "node:child_process";
import { base64Decode, signMediaTicket } from "@mimii/domain";

const secret = base64Decode(process.env.MEDIA_TICKET_SECRET ?? "");
const base = process.env.MEDIA_URL ?? "http://127.0.0.1:8787";
const key = process.env.OBJECT_KEY ?? "";
const durationS = Number(process.env.DURATION_S ?? 600);
const ids = { sub: "11111111-1111-4111-8111-111111111111", trk: "22222222-2222-4222-8222-222222222222", ast: "33333333-3333-4333-8333-333333333333", ver: 1, key, pur: "stream" as const };

const results: Record<string, unknown> = {};
const ticket = async (nowSeconds?: number) =>
  (await signMediaTicket(ids, secret, nowSeconds === undefined ? { ttlSeconds: 300 } : { ttlSeconds: 300, nowSeconds })).ticket;

const t = await ticket();
const url = `${base}/m/${t}`;

let res = await fetch(url, { method: "HEAD" });
const size = Number(res.headers.get("content-length"));
results.head = { status: res.status, size, etag: res.headers.get("etag"), acceptRanges: res.headers.get("accept-ranges"), cacheControl: res.headers.get("cache-control") };

const mid = Math.floor(size / 2);
let t0 = performance.now();
res = await fetch(url, { headers: { range: `bytes=${mid}-${mid + 65535}` } });
const midBytes = (await res.arrayBuffer()).byteLength;
results.midRange = { status: res.status, contentRange: res.headers.get("content-range"), bytes: midBytes, ms: Math.round(performance.now() - t0) };

res = await fetch(url, { headers: { range: `bytes=${size + 10}-` } });
results.unsatisfiable = { status: res.status, contentRange: res.headers.get("content-range") };

res = await fetch(`${base}/m/${await ticket(Math.floor(Date.now() / 1000) - 400)}`, { method: "HEAD" });
results.expired = { status: res.status, reason: res.headers.get("x-ticket-error") };

res = await fetch(`${base}/m/${t.slice(0, -3)}AAA`, { method: "HEAD" });
results.forged = { status: res.status };

// Decode 5 s starting at the middle of the file over HTTP; ffmpeg uses Range requests to seek.
t0 = performance.now();
const seekTo = Math.floor(durationS / 2);
const out = execFileSync("ffmpeg", ["-hide_banner", "-nostats", "-ss", String(seekTo), "-i", url, "-t", "5", "-af", "astats=metadata=0:reset=0", "-f", "null", "-"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
results.ffmpegMidSeek = { seekTo, ms: Math.round(performance.now() - t0), decodedOk: true, outputTail: out.slice(-80) };

console.info(JSON.stringify(results, null, 2));
