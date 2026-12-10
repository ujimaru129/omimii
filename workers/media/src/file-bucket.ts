import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { Readable } from "node:stream";
import type { MediaBucket, MediaObjectBody, MediaObjectHead } from "./handler";

/** File-system stand-in for an R2 bucket (local PoC and tests only). */
export function fileBucket(root: string): MediaBucket {
  const base = resolve(root);
  const pathOf = (key: string) => {
    const p = resolve(base, key);
    if (!p.startsWith(base + sep)) throw new Error("key escapes bucket root");
    return p;
  };
  const head = async (key: string): Promise<MediaObjectHead | null> => {
    try {
      const s = await stat(pathOf(key));
      if (!s.isFile()) return null;
      return { size: s.size, httpEtag: `"${s.size.toString(16)}-${Math.floor(s.mtimeMs).toString(16)}"` };
    } catch {
      return null;
    }
  };
  return {
    head,
    async get(key, options): Promise<MediaObjectBody | null> {
      const h = await head(key);
      if (!h) return null;
      const r = options?.range;
      const stream = createReadStream(pathOf(key), r ? { start: r.offset, end: r.offset + r.length - 1 } : {});
      return { ...h, body: Readable.toWeb(stream) as ReadableStream<Uint8Array> };
    },
  };
}
