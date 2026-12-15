/**
 * Local PoC server: serves the Worker handler over HTTP from a directory that mimics the private
 * bucket (default: jobs/transcode/out). Lets a development build on a real device exercise range
 * requests, seeking and ticket expiry without Cloudflare. NOT for deployment.
 *
 *   MEDIA_TICKET_SECRET=<base64> MEDIA_ROOT=../../jobs/transcode/out PORT=8787 [ALLOWED_ORIGINS=http://localhost:3000] pnpm dev:local
 */
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { fileBucket } from "./file-bucket";
import { handleMedia } from "./handler";

const secret = process.env.MEDIA_TICKET_SECRET;
if (!secret) throw new Error("MEDIA_TICKET_SECRET is required");
const env = { PRIVATE: fileBucket(process.env.MEDIA_ROOT ?? "../../jobs/transcode/out"), MEDIA_TICKET_SECRET: secret, ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS ?? "http://localhost:3000" };
const port = Number(process.env.PORT ?? 8787);

createServer(async (req, res) => {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string") headers.set(k, v);
  const response = await handleMedia(new Request(`http://localhost:${port}${req.url ?? "/"}`, { method: req.method ?? "GET", headers }), env);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) Readable.fromWeb(response.body as never).pipe(res);
  else res.end();
  // Log status only; the URL contains the ticket.
  console.info(`${req.method} /m/[redacted] ${response.status} ${response.headers.get("content-range") ?? ""}`);
}).listen(port, "0.0.0.0", () => console.info(`media PoC server on :${port}`));
