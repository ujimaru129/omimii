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

export type MasterCheck =
  | { ok: true; format: "wav" | "flac"; contentType: "audio/wav" | "audio/flac"; seconds: number | null }
  | { ok: false; reason: string };

/**
 * Header check before uploading (SPEC 6: 48 kHz / 24 bit / stereo, lossless). Reads only the first
 * bytes; the media worker re-checks the whole file with ffprobe, so this is a convenience, not a gate.
 */
export async function inspectMaster(file: File): Promise<MasterCheck> {
  const head = new DataView(await file.slice(0, 64 * 1024).arrayBuffer());
  const tag = (o: number) => (o + 4 <= head.byteLength ? String.fromCharCode(head.getUint8(o), head.getUint8(o + 1), head.getUint8(o + 2), head.getUint8(o + 3)) : "");
  if (tag(0) === "RIFF" && tag(8) === "WAVE") return inspectWavHeader(head, tag, file.size);
  // FLAC may be preceded by an ID3v2 tag (size is a 28-bit "syncsafe" integer, plus a footer if flagged).
  let off = 0;
  if (tag(0).startsWith("ID3") && head.byteLength >= 10) {
    const size = ((head.getUint8(6) & 0x7f) << 21) | ((head.getUint8(7) & 0x7f) << 14) | ((head.getUint8(8) & 0x7f) << 7) | (head.getUint8(9) & 0x7f);
    off = 10 + size + (head.getUint8(5) & 0x10 ? 10 : 0);
  }
  if (tag(off) === "fLaC") return inspectFlacHeader(head, off + 4);
  return { ok: false, reason: "WAV または FLAC のファイルを選んでください。" };
}

function checkFormat(channels: number, rate: number, bits: number): string | null {
  if (channels !== 2) return `ステレオ（2ch）の収録マスターが必要です（このファイルは ${channels}ch）。`;
  if (rate !== 48000) return `48kHz が必要です（このファイルは ${rate / 1000}kHz）。`;
  if (bits !== 24) return `24bit が必要です（このファイルは ${bits}bit）。`;
  return null;
}

function inspectWavHeader(head: DataView, tag: (o: number) => string, fileSize: number): MasterCheck {
  let off = 12;
  let fmt: { channels: number; rate: number; bits: number; byteRate: number } | null = null;
  while (off + 8 <= head.byteLength) {
    const id = tag(off);
    const size = head.getUint32(off + 4, true);
    if (id === "fmt " && off + 24 <= head.byteLength) {
      fmt = { channels: head.getUint16(off + 10, true), rate: head.getUint32(off + 12, true), byteRate: head.getUint32(off + 16, true), bits: head.getUint16(off + 22, true) };
      break;
    }
    off += 8 + size + (size % 2);
  }
  if (!fmt) return { ok: false, reason: "WAV の形式情報が読めません。" };
  const problem = checkFormat(fmt.channels, fmt.rate, fmt.bits);
  if (problem) return { ok: false, reason: problem };
  return { ok: true, format: "wav", contentType: "audio/wav", seconds: fmt.byteRate ? Math.round(fileSize / fmt.byteRate) : null };
}

/** STREAMINFO is always the first metadata block: 34 bytes after a 4-byte block header. */
function inspectFlacHeader(head: DataView, off: number): MasterCheck {
  if (off + 4 + 18 > head.byteLength || (head.getUint8(off) & 0x7f) !== 0) return { ok: false, reason: "FLAC の形式情報が読めません。" };
  const b = (i: number) => head.getUint8(off + 4 + i);
  const rate = (b(10) << 12) | (b(11) << 4) | (b(12) >> 4);
  const channels = ((b(12) >> 1) & 0x07) + 1;
  const bits = (((b(12) & 0x01) << 4) | (b(13) >> 4)) + 1;
  const totalSamples = (b(13) & 0x0f) * 2 ** 32 + head.getUint32(off + 4 + 14);
  const problem = checkFormat(channels, rate, bits);
  if (problem) return { ok: false, reason: problem };
  return { ok: true, format: "flac", contentType: "audio/flac", seconds: totalSamples > 0 && rate > 0 ? Math.round(totalSamples / rate) : null };
}
