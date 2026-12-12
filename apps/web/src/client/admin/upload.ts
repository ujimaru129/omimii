"use client";
import { createSHA256 } from "hash-wasm";

/** Streams the file through SHA-256 in chunks (masters can be hundreds of MB). */
export async function sha256OfFile(file: File, onProgress: (ratio: number) => void): Promise<string> {
  const h = await createSHA256();
  h.init();
  const CHUNK = 8 * 1024 * 1024;
  for (let off = 0; off < file.size; off += CHUNK) {
    h.update(new Uint8Array(await file.slice(off, off + CHUNK).arrayBuffer()));
    onProgress(Math.min(1, (off + CHUNK) / file.size));
  }
  return h.digest("hex");
}

/** PUT to a signed URL with progress. Headers must be sent exactly as signed. */
export function putSigned(upload: { url: string; headers: Record<string, string> }, file: File, onProgress: (ratio: number) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", upload.url);
    for (const [k, v] of Object.entries(upload.headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`upload failed: ${xhr.status}`)));
    xhr.onerror = () => reject(new Error("upload failed: network"));
    xhr.send(file);
  });
}

/** WAV header check before uploading: RIFF/WAVE, PCM, 2 channels, 48 kHz, 24 bit (SPEC 6). */
export async function inspectWav(file: File): Promise<{ ok: true; seconds: number } | { ok: false; reason: string }> {
  const head = new DataView(await file.slice(0, 4096).arrayBuffer());
  const tag = (o: number) => String.fromCharCode(head.getUint8(o), head.getUint8(o + 1), head.getUint8(o + 2), head.getUint8(o + 3));
  if (head.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return { ok: false, reason: "WAV ファイルではありません。" };
  let off = 12;
  let fmt: { channels: number; rate: number; bits: number; byteRate: number } | null = null;
  while (off + 8 <= head.byteLength) {
    const id = tag(off);
    const size = head.getUint32(off + 4, true);
    if (id === "fmt ") {
      fmt = { channels: head.getUint16(off + 10, true), rate: head.getUint32(off + 12, true), byteRate: head.getUint32(off + 16, true), bits: head.getUint16(off + 22, true) };
      break;
    }
    off += 8 + size + (size % 2);
  }
  if (!fmt) return { ok: false, reason: "WAV の形式情報が読めません。" };
  if (fmt.channels !== 2) return { ok: false, reason: `ステレオ（2ch）の収録マスターが必要です（このファイルは ${fmt.channels}ch）。` };
  if (fmt.rate !== 48000) return { ok: false, reason: `48kHz が必要です（このファイルは ${fmt.rate / 1000}kHz）。` };
  if (fmt.bits !== 24) return { ok: false, reason: `24bit が必要です（このファイルは ${fmt.bits}bit）。` };
  return { ok: true, seconds: Math.round(file.size / fmt.byteRate) };
}
