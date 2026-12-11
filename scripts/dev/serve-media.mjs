/* global process, URL, console */
// Dev-only static server for preview audio (jobs/transcode/out) with HTTP Range support, like
// R2/CDN. Seeking and resume need Range; `python -m http.server` does not support it.
// Usage: node scripts/dev/serve-media.mjs [dir=jobs/transcode/out] [port=8090]  (binds 127.0.0.1)
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve, sep } from "node:path";

const root = resolve(process.argv[2] ?? "jobs/transcode/out");
const port = Number(process.argv[3] ?? 8090);

createServer((req, res) => {
  const file = join(root, decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname));
  if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end();
    return;
  }
  const size = statSync(file).size;
  const headers = { "Accept-Ranges": "bytes", "Content-Type": "audio/mp4", "Access-Control-Allow-Origin": "*" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (!m) {
    res.writeHead(200, { ...headers, "Content-Length": size });
    createReadStream(file).pipe(res);
    return;
  }
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  if (start > end || start >= size) {
    res.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
    return;
  }
  res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${size}`, "Content-Length": end - start + 1 });
  createReadStream(file, { start, end }).pipe(res);
}).listen(port, "127.0.0.1", () => console.info(`serving ${root} on http://127.0.0.1:${port}`));
