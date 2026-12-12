import { createHmac } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, open, rename, rm, stat } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { contentRange, parseRange, timingSafeEqualString } from "@mimii/domain";
import { AwsClient } from "aws4fetch";

/**
 * Object storage used by the CMS and the media worker. Two buckets (SPEC 6):
 *   private: masters/, delivery/, previews-staging/  (never public)
 *   public:  previews/ (reviewed only), artwork/
 * Production uses Cloudflare R2 through its S3 API; local development and tests use the file system.
 */
export type BucketName = "private" | "public";

export interface PresignedPut {
  url: string;
  method: "PUT";
  /** Headers the uploader must send unchanged (signed). The browser adds Content-Length itself. */
  headers: Record<string, string>;
  expiresAt: string;
}

export interface ObjectHead {
  bytes: number;
  contentType: string | null;
}

export interface ObjectStore {
  /** Short-lived signed PUT. Content-Length and Content-Type are part of the signature. */
  presignPut(bucket: BucketName, key: string, opts: { bytes: number; contentType: string; expiresInSeconds: number }): Promise<PresignedPut>;
  /** Short-lived signed GET (reviewers listening to private outputs). */
  presignGet(bucket: BucketName, key: string, expiresInSeconds: number): Promise<string>;
  head(bucket: BucketName, key: string): Promise<ObjectHead | null>;
  /** First bytes of an object (file signature checks). */
  readPrefix(bucket: BucketName, key: string, length: number): Promise<Uint8Array | null>;
  download(bucket: BucketName, key: string, toFile: string): Promise<void>;
  upload(bucket: BucketName, key: string, fromFile: string, contentType: string): Promise<void>;
  copy(from: { bucket: BucketName; key: string }, to: { bucket: BucketName; key: string }, contentType: string): Promise<void>;
  delete(bucket: BucketName, key: string): Promise<void>;
}

const KEY = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_.-]*)*$/i;

export function assertObjectKey(key: string): string {
  if (!KEY.test(key) || key.includes("..") || key.length > 512) throw new Error(`invalid object key: ${key}`);
  return key;
}

const encodeKey = (key: string) => key.split("/").map(encodeURIComponent).join("/");

// ------------------------------------------------------------------------------------------ R2
export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  buckets: Record<BucketName, string>;
  /** Override for S3-compatible test servers. Default https://<accountId>.r2.cloudflarestorage.com */
  endpoint?: string;
}

/** R2 through the S3 API (SigV4). Not exercised against real R2 in this repository's tests. */
export function createR2Store(cfg: R2Config): ObjectStore {
  const aws = new AwsClient({ accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey, service: "s3", region: "auto" });
  const endpoint = (cfg.endpoint ?? `https://${cfg.accountId}.r2.cloudflarestorage.com`).replace(/\/$/, "");
  const urlOf = (bucket: BucketName, key: string) => `${endpoint}/${cfg.buckets[bucket]}/${encodeKey(assertObjectKey(key))}`;
  const ok = async (res: Response, what: string) => {
    if (!res.ok) throw new Error(`r2 ${what} failed: ${res.status}`);
    return res;
  };
  const presign = async (method: "GET" | "PUT", bucket: BucketName, key: string, expiresIn: number, headers: Record<string, string> = {}) => {
    const url = new URL(urlOf(bucket, key));
    url.searchParams.set("X-Amz-Expires", String(expiresIn));
    const signed = await aws.sign(url.toString(), { method, headers, aws: { signQuery: true, allHeaders: true } });
    return signed.url;
  };
  return {
    async presignPut(bucket, key, opts) {
      const headers = { "content-type": opts.contentType, "content-length": String(opts.bytes) };
      const url = await presign("PUT", bucket, key, opts.expiresInSeconds, headers);
      return { url, method: "PUT", headers: { "content-type": opts.contentType }, expiresAt: new Date(Date.now() + opts.expiresInSeconds * 1000).toISOString() };
    },
    presignGet: (bucket, key, expiresIn) => presign("GET", bucket, key, expiresIn),
    async head(bucket, key) {
      const res = await aws.fetch(urlOf(bucket, key), { method: "HEAD" });
      if (res.status === 404) return null;
      await ok(res, "head");
      return { bytes: Number(res.headers.get("content-length") ?? -1), contentType: res.headers.get("content-type") };
    },
    async readPrefix(bucket, key, length) {
      const res = await aws.fetch(urlOf(bucket, key), { headers: { range: `bytes=0-${length - 1}` } });
      if (res.status === 404) return null;
      await ok(res, "get");
      return new Uint8Array(await res.arrayBuffer());
    },
    async download(bucket, key, toFile) {
      const res = await ok(await aws.fetch(urlOf(bucket, key)), "get");
      if (!res.body) throw new Error("r2 get: empty body");
      await mkdir(dirname(toFile), { recursive: true });
      await pipeline(Readable.fromWeb(res.body as never), createWriteStream(toFile));
    },
    async upload(bucket, key, fromFile, contentType) {
      const { size } = await stat(fromFile);
      // UNSIGNED-PAYLOAD: the body is streamed and not part of the signature; integrity is checked by sha256 in the DB.
      const signed = await aws.sign(urlOf(bucket, key), { method: "PUT", headers: { "content-type": contentType, "content-length": String(size) } });
      const res = await fetch(signed.url, {
        method: "PUT",
        headers: signed.headers,
        body: Readable.toWeb(createReadStream(fromFile)) as ReadableStream,
        duplex: "half",
      } as RequestInit);
      await ok(res, "put");
    },
    async copy(from, to, contentType) {
      const res = await aws.fetch(urlOf(to.bucket, to.key), {
        method: "PUT",
        headers: {
          "x-amz-copy-source": `/${cfg.buckets[from.bucket]}/${encodeKey(assertObjectKey(from.key))}`,
          "x-amz-metadata-directive": "REPLACE",
          "content-type": contentType,
        },
      });
      await ok(res, "copy");
    },
    async delete(bucket, key) {
      const res = await aws.fetch(urlOf(bucket, key), { method: "DELETE" });
      if (res.status !== 404) await ok(res, "delete");
    },
  };
}

// ----------------------------------------------------------------------------------- file system
export interface FileStoreConfig {
  /** Directory holding private/ and public/ (the local media worker serves <root>/private). */
  root: string;
  /** Public URL of localStorageHandler, e.g. http://localhost:3000/api/dev/storage */
  baseUrl: string;
  /** HMAC key for signed local URLs. */
  secret: string;
}

/**
 * Local development / tests only. Signed URLs point at localStorageHandler, which enforces the same
 * rules as R2 presigned requests (expiry, exact Content-Length and Content-Type).
 */
export function createFileStore(cfg: FileStoreConfig): ObjectStore & { handler: (req: Request, path: string[]) => Promise<Response> } {
  const root = resolve(cfg.root);
  const pathOf = (bucket: BucketName, key: string) => {
    const p = resolve(root, bucket, assertObjectKey(key));
    if (!p.startsWith(resolve(root, bucket) + sep)) throw new Error("key escapes bucket");
    return p;
  };
  const sign = (parts: string[]) => createHmac("sha256", cfg.secret).update(parts.join("\n")).digest("base64url");
  const base = cfg.baseUrl.replace(/\/$/, "");
  const headOf = async (bucket: BucketName, key: string): Promise<ObjectHead | null> => {
    try {
      const s = await stat(pathOf(bucket, key));
      return s.isFile() ? { bytes: s.size, contentType: contentTypeOf(key) } : null;
    } catch {
      return null;
    }
  };

  const store: ObjectStore = {
    async presignPut(bucket, key, opts) {
      const exp = String(Math.floor(Date.now() / 1000) + opts.expiresInSeconds);
      const sig = sign(["PUT", bucket, key, exp, String(opts.bytes), opts.contentType]);
      const q = new URLSearchParams({ exp, len: String(opts.bytes), sig });
      return {
        url: `${base}/${bucket}/${encodeKey(assertObjectKey(key))}?${q}`,
        method: "PUT",
        headers: { "content-type": opts.contentType },
        expiresAt: new Date(Number(exp) * 1000).toISOString(),
      };
    },
    async presignGet(bucket, key, expiresIn) {
      const exp = String(Math.floor(Date.now() / 1000) + expiresIn);
      const sig = sign(["GET", bucket, key, exp]);
      return `${base}/${bucket}/${encodeKey(assertObjectKey(key))}?${new URLSearchParams({ exp, sig })}`;
    },
    head: headOf,
    async readPrefix(bucket, key, length) {
      if (!(await headOf(bucket, key))) return null;
      const fh = await open(pathOf(bucket, key), "r");
      try {
        const buf = Buffer.alloc(length);
        const { bytesRead } = await fh.read(buf, 0, length, 0);
        return new Uint8Array(buf.subarray(0, bytesRead));
      } finally {
        await fh.close();
      }
    },
    async download(bucket, key, toFile) {
      await mkdir(dirname(toFile), { recursive: true });
      await copyFile(pathOf(bucket, key), toFile);
    },
    async upload(bucket, key, fromFile) {
      const dest = pathOf(bucket, key);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(fromFile, dest);
    },
    async copy(from, to) {
      const dest = pathOf(to.bucket, to.key);
      await mkdir(dirname(dest), { recursive: true });
      await copyFile(pathOf(from.bucket, from.key), dest);
    },
    async delete(bucket, key) {
      await rm(pathOf(bucket, key), { force: true });
    },
  };

  /** Serves signed PUT/GET and unsigned GET of the public bucket (stands in for the public R2 domain). */
  async function handler(req: Request, path: string[]): Promise<Response> {
    const [bucketRaw, ...rest] = path;
    if (bucketRaw !== "private" && bucketRaw !== "public") return new Response("not found", { status: 404 });
    const bucket: BucketName = bucketRaw;
    const key = rest.map(decodeURIComponent).join("/");
    try {
      assertObjectKey(key);
    } catch {
      return new Response("bad key", { status: 400 });
    }
    const url = new URL(req.url);
    const exp = url.searchParams.get("exp") ?? "";
    const sig = url.searchParams.get("sig") ?? "";
    const expired = !exp || Number(exp) < Date.now() / 1000;

    if (req.method === "PUT") {
      const len = url.searchParams.get("len") ?? "";
      const ct = req.headers.get("content-type") ?? "";
      if (expired || !timingSafeEqualString(sig, sign(["PUT", bucket, key, exp, len, ct]))) return new Response("forbidden", { status: 403 });
      if (req.headers.get("content-length") && req.headers.get("content-length") !== len) return new Response("length mismatch", { status: 400 });
      if (!req.body) return new Response("empty", { status: 400 });
      const dest = pathOf(bucket, key);
      await mkdir(dirname(dest), { recursive: true });
      const tmp = `${dest}.part-${process.pid}-${Date.now()}`;
      let seen = 0;
      const max = Number(len);
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          seen += chunk.length;
          cb(seen > max ? new Error("too large") : null, chunk);
        },
      });
      try {
        await pipeline(Readable.fromWeb(req.body as never), counter, createWriteStream(tmp));
        if (seen !== max) throw new Error("length mismatch");
        await rename(tmp, dest);
      } catch {
        await rm(tmp, { force: true });
        return new Response("upload rejected", { status: 400 });
      }
      return new Response(null, { status: 200, headers: { etag: `"${seen.toString(16)}"` } });
    }

    if (req.method === "GET" || req.method === "HEAD") {
      if (bucket === "private" && (expired || !timingSafeEqualString(sig, sign(["GET", bucket, key, exp])))) {
        return new Response("forbidden", { status: 403 });
      }
      const h = await headOf(bucket, key);
      if (!h) return new Response("not found", { status: 404 });
      const headers: Record<string, string> = {
        "accept-ranges": "bytes",
        "content-type": h.contentType ?? "application/octet-stream",
        "cache-control": bucket === "private" ? "private, no-store" : "public, max-age=300",
        "x-content-type-options": "nosniff",
      };
      const r = parseRange(req.headers.get("range"), h.bytes);
      if (r.kind === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${h.bytes}` } });
      const [start, end] = r.kind === "partial" ? [r.start, r.end] : [0, h.bytes - 1];
      const len = h.bytes === 0 ? 0 : end - start + 1;
      const body = req.method === "HEAD" || len === 0 ? null : (Readable.toWeb(createReadStream(pathOf(bucket, key), { start, end })) as ReadableStream);
      if (r.kind === "partial") headers["content-range"] = contentRange(start, end, h.bytes);
      return new Response(body, { status: r.kind === "partial" ? 206 : 200, headers: { ...headers, "content-length": String(len) } });
    }
    return new Response("method not allowed", { status: 405 });
  }

  return { ...store, handler };
}

function contentTypeOf(key: string): string | null {
  const ext = key.slice(key.lastIndexOf(".") + 1).toLowerCase();
  return ({ m4a: "audio/mp4", wav: "audio/wav", flac: "audio/flac", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" } as Record<string, string>)[ext] ?? null;
}

/**
 * Storage from environment variables (server-only; never EXPO_PUBLIC_/NEXT_PUBLIC_).
 *   STORAGE_DRIVER=r2:    R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_PRIVATE, R2_BUCKET_PUBLIC
 *   STORAGE_DRIVER=local: STORAGE_LOCAL_ROOT, STORAGE_LOCAL_BASE_URL, STORAGE_LOCAL_SECRET (APP_ENV=dev only)
 */
export function objectStoreFromEnv(env: Record<string, string | undefined>): ObjectStore & { handler?: (req: Request, path: string[]) => Promise<Response> } {
  const need = (k: string) => {
    const v = env[k];
    if (!v) throw new Error(`missing env ${k}`);
    return v;
  };
  const driver = env.STORAGE_DRIVER ?? "r2";
  if (driver === "r2") {
    return createR2Store({
      accountId: need("R2_ACCOUNT_ID"),
      accessKeyId: need("R2_ACCESS_KEY_ID"),
      secretAccessKey: need("R2_SECRET_ACCESS_KEY"),
      buckets: { private: need("R2_BUCKET_PRIVATE"), public: need("R2_BUCKET_PUBLIC") },
    });
  }
  if (driver === "local") {
    if (env.APP_ENV !== "dev") throw new Error("STORAGE_DRIVER=local is only allowed with APP_ENV=dev");
    return createFileStore({ root: need("STORAGE_LOCAL_ROOT"), baseUrl: need("STORAGE_LOCAL_BASE_URL"), secret: need("STORAGE_LOCAL_SECRET") });
  }
  throw new Error(`unknown STORAGE_DRIVER ${driver}`);
}
