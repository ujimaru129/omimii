/**
 * Single-range HTTP Range parsing (RFC 9110 §14). Multi-range requests are answered with the full
 * representation (allowed by the RFC) because audio players never need them.
 */
export type RangeResult =
  | { kind: "full" }
  | { kind: "partial"; start: number; end: number } // inclusive
  | { kind: "unsatisfiable" };

export function parseRange(header: string | null | undefined, size: number): RangeResult {
  if (!header) return { kind: "full" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return { kind: "full" }; // unknown unit or multi-range: ignore the header
  const [, rawStart = "", rawEnd = ""] = m;
  if (rawStart === "" && rawEnd === "") return { kind: "full" };
  if (size === 0) return { kind: "unsatisfiable" };

  if (rawStart === "") {
    // suffix range: last N bytes
    const n = Number(rawEnd);
    if (!Number.isSafeInteger(n) || n === 0) return { kind: "unsatisfiable" };
    return { kind: "partial", start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(rawStart);
  if (!Number.isSafeInteger(start) || start >= size) return { kind: "unsatisfiable" };
  let end = rawEnd === "" ? size - 1 : Number(rawEnd);
  if (!Number.isSafeInteger(end) || end < start) return { kind: "full" }; // invalid syntax → ignore
  end = Math.min(end, size - 1);
  return { kind: "partial", start, end };
}

export function contentRange(start: number, end: number, size: number): string {
  return `bytes ${start}-${end}/${size}`;
}
