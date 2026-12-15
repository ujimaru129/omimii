import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 as zlibCrc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { buildZip, crc32 } from "../src";

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const pythonOk = (() => { try { execFileSync("python3", ["-c", "import zipfile"]); return true; } catch { return false; } })();

describe("zip writer (ADR-0023 photos ZIP)", () => {
  const files = [
    { name: "夜のささやき 001.jpg", data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) },
    { name: "夜のささやき 002.jpg", data: Uint8Array.from({ length: 70_000 }, (_, i) => (i * 31) % 256) },
    { name: "empty.txt", data: new Uint8Array(0) },
  ];

  it("crc32 matches zlib", () => {
    for (const f of files) expect(crc32(f.data)).toBe(zlibCrc32(f.data));
  });

  it("writes stored entries with UTF-8 names and a central directory that points at them", () => {
    const zip = concat(buildZip(files, new Date(2026, 11, 15, 10, 30, 0)));
    const v = new DataView(zip.buffer);
    const end = zip.length - 22;
    expect(v.getUint32(end, true)).toBe(0x06054b50);
    expect(v.getUint16(end + 10, true)).toBe(3);
    let cd = v.getUint32(end + 16, true);
    const dec = new TextDecoder();
    for (const f of files) {
      expect(v.getUint32(cd, true)).toBe(0x02014b50);
      expect(v.getUint16(cd + 8, true) & 0x0800).toBe(0x0800);
      const nameLen = v.getUint16(cd + 28, true);
      expect(dec.decode(zip.subarray(cd + 46, cd + 46 + nameLen))).toBe(f.name);
      const local = v.getUint32(cd + 42, true);
      expect(v.getUint32(local, true)).toBe(0x04034b50);
      expect(v.getUint32(local + 14, true)).toBe(zlibCrc32(f.data));
      const start = local + 30 + v.getUint16(local + 26, true);
      expect(zip.subarray(start, start + f.data.length)).toEqual(f.data);
      cd += 46 + nameLen;
    }
    expect(() => buildZip([files[0]!, files[0]!])).toThrow(/duplicate/);
  });

  it.skipIf(!pythonOk)("a standard unzipper reads it back", () => {
    const dir = mkdtempSync(join(tmpdir(), "zip-"));
    const file = join(dir, "photos.zip");
    writeFileSync(file, concat(buildZip(files)));
    const out = execFileSync("python3", ["-I", "-c",
      "import sys,zipfile,hashlib;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print('\\n'.join(n+' '+str(len(z.read(n))) for n in z.namelist()))", file]).toString();
    expect(out.trim().split("\n")).toEqual(files.map((f) => `${f.name} ${f.data.length}`));
  });
});
