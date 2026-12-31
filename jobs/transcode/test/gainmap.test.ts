import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { attachGainMap, GainMapError, gainMapXmp, hasGainMap, ISO_NAMESPACE, readIsoGainMap, splitGainMapJpeg } from "../src/gainmap";
import { hdrJpeg, hdrPixels } from "./hdr-fixture";

// Synthetic images only (no real people, CLAUDE.md).
const dir = mkdtempSync(join(tmpdir(), "gainmap-"));

/** A gradient with a bright window: up to 4× SDR white on the right, ordinary tones on the left. */
const scene = (w: number, h: number) => (x: number, y: number): [number, number, number] => {
  const v = x > w * 0.6 && y < h * 0.4 ? 4 : 0.03 + 0.6 * (y / h);
  return [v, v * 0.92, v * 0.85];
};

interface Seg { marker: number; start: number; end: number; body: Buffer }
/** The header segments of the JPEG at `at` (test-side reader, independent of the module). */
function segs(b: Buffer, at = 0): Seg[] {
  const out: Seg[] = [];
  let p = at + 2;
  while (b[p + 1] !== 0xda) {
    const len = b.readUInt16BE(p + 2);
    out.push({ marker: b[p + 1]!, start: p, end: p + 2 + len, body: b.subarray(p + 4, p + 2 + len) });
    p += 2 + len;
  }
  return out;
}
const iso = (s: Seg) => s.marker === 0xe2 && s.body.toString("latin1", 0, ISO_NAMESPACE.length) === ISO_NAMESPACE;
const xmp = (s: Seg) => s.marker === 0xe1 && s.body.toString("latin1", 0, 28) === "http://ns.adobe.com/xap/1.0/";
/** The JPEG at `at` without the segments `drop` picks. */
function without(b: Buffer, drop: (s: Seg) => boolean): Buffer {
  const list = segs(b);
  const last = list[list.length - 1]!;
  return Buffer.concat([b.subarray(0, 2), ...list.filter((s) => !drop(s)).map((s) => b.subarray(s.start, s.end)), b.subarray(last.end)]);
}

describe("JPEG gain maps (B53)", () => {
  it("libvips makes the fixture: an SDR picture plus a gain map that decodes above SDR white", async () => {
    const file = await hdrJpeg(dir, "fixture.jpg", 600, 400, scene(600, 400));
    const m = await sharp(file).metadata();
    expect(m.format).toBe("jpeg");
    expect(m.gainMap?.image.length).toBeGreaterThan(100);
    const h = await hdrPixels(file);
    expect(h.max).toBeGreaterThan(2);
    const buf = await readFile(file);
    expect(hasGainMap(buf)).toBe(true);
    const parts = splitGainMapJpeg(buf)!;
    expect(parts.primary.length + parts.gainMap.length).toBe(buf.length);
    expect([...parts.gainMap.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    // The gain map image found by the MPF is the one libvips reports.
    expect((await sharp(parts.gainMap).metadata()).width).toBe((await sharp(m.gainMap!.image).metadata()).width);
  });

  it("plain JPEGs have no gain map; broken input is refused, not misread", async () => {
    const plain = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#456" } }).jpeg().toBuffer();
    expect(splitGainMapJpeg(plain)).toBeNull();
    expect(hasGainMap(plain)).toBe(false);
    expect(hasGainMap(Buffer.from("<html>"))).toBe(false);
    expect(() => splitGainMapJpeg(Buffer.from("not a jpeg"))).toThrow(GainMapError);
    expect(() => attachGainMap(plain, plain)).toThrow(/no gain map/);
    const hdr = await readFile(await hdrJpeg(dir, "trunc.jpg", 300, 200, scene(300, 200)));
    expect(() => splitGainMapJpeg(hdr.subarray(0, 300))).toThrow(GainMapError);
  });

  it("reads the ISO 21496-1 values libultrahdr writes, and writes them as hdrgm XMP too", async () => {
    const buf = await readFile(await hdrJpeg(dir, "meta.jpg", 600, 400, scene(600, 400)));
    const gm = splitGainMapJpeg(buf)!.gainMap;
    const seg = segs(gm).find((s) => iso(s) && s.body.length > ISO_NAMESPACE.length + 5)!;
    const p = readIsoGainMap(seg.body)!;
    expect(p.gainMapMax).toBeGreaterThan(1); // log2: more than 2× brighter somewhere
    expect(p.hdrCapacityMax).toBeGreaterThan(0);
    expect(p.gamma).toBeGreaterThan(0);
    expect(readIsoGainMap(Buffer.concat([seg.body.subarray(0, ISO_NAMESPACE.length + 1), Buffer.alloc(4)]))).toBeNull(); // version only
    expect(() => readIsoGainMap(seg.body.subarray(0, seg.body.length - 3))).toThrow(/truncated/);

    const out = attachGainMap(buf, buf);
    const outGm = splitGainMapJpeg(out)!.gainMap;
    const text = segs(outGm).filter(xmp).map((s) => s.body.toString("utf8")).join("");
    expect(text).toContain('hdrgm:Version="1.0"');
    expect(Number(/hdrgm:GainMapMax="([^"]+)"/.exec(text)?.[1])).toBeCloseTo(p.gainMapMax, 5);
    expect(text).toContain('hdrgm:BaseRenditionIsHDR="False"');
    const primaryXmp = segs(out).filter(xmp).map((s) => s.body.toString("utf8")).join("");
    expect(primaryXmp).toContain('Item:Semantic="GainMap"');
    expect(primaryXmp).toContain(`Item:Length="${outGm.length}"`);
    expect(out.subarray(out.length - outGm.length).equals(outGm)).toBe(true); // the gain map follows the primary directly
  });

  it("reads three-channel ISO metadata (as Lightroom's HDR export writes it) and writes rdf:Seq hdrgm XMP", () => {
    // Synthetic values in the layout Lightroom uses: flags 0xc0 (three channels, base colour space), own denominators.
    const u32 = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b; };
    const s32 = (v: number) => { const b = Buffer.alloc(4); b.writeInt32BE(v); return b; };
    const ch = (min: number, max: number, gamma: number) =>
      Buffer.concat([s32(Math.round(min * 1e6)), u32(1e6), s32(Math.round(max * 1e6)), u32(1e6), u32(Math.round(gamma * 1e6)), u32(1e6), s32(1), u32(64), s32(1), u32(64)]);
    const body = Buffer.concat([
      Buffer.from(`${ISO_NAMESPACE}\0`, "latin1"), Buffer.alloc(4), Buffer.from([0xc0]),
      u32(0), u32(1), u32(21000), u32(16000),
      ch(-0.08, 1.13, 0.55), ch(0.0035, 1.38, 0.43), ch(0.0113, 1.56, 0.4),
    ]);
    const p = readIsoGainMap(body)!;
    expect(p.channels).toHaveLength(3);
    expect(p.gainMapMax).toBeCloseTo(1.13, 6); // first channel at the top level
    expect(p.channels![2].gainMapMax).toBeCloseTo(1.56, 6);
    expect(p.hdrCapacityMax).toBeCloseTo(21000 / 16000, 6);
    const text = gainMapXmp(p);
    expect(text).toContain("<hdrgm:GainMapMax><rdf:Seq><rdf:li>1.13</rdf:li><rdf:li>1.38</rdf:li><rdf:li>1.56</rdf:li></rdf:Seq></hdrgm:GainMapMax>");
    expect(text).toContain("<hdrgm:Gamma><rdf:Seq>");
    expect(text).toContain('hdrgm:OffsetSDR="0.015625"'); // the same in every channel: one attribute
    expect(text).not.toMatch(/hdrgm:GainMapMax="/);
    expect(text).toMatch(/hdrgm:BaseRenditionIsHDR="False">\n<hdrgm:GainMapMin>/);
    expect(text).toContain("</rdf:Description>");
    // Single channel stays all attributes.
    const { channels: _all, ...single } = p;
    const one = gainMapXmp(single);
    expect(one).toContain('hdrgm:GainMapMax="1.13"');
    expect(one).not.toContain("rdf:Seq");
    // Still refused: the gain map in the alternate image's colour space.
    expect(readIsoGainMap(Buffer.concat([body.subarray(0, ISO_NAMESPACE.length + 5), Buffer.from([0x80]), body.subarray(ISO_NAMESPACE.length + 6)]))).toBeNull();
  });

  it("rewriting a file in place keeps the HDR picture exactly and drops EXIF", async () => {
    const src = await hdrJpeg(dir, "self.jpg", 600, 400, scene(600, 400));
    const withExif = await sharp(src).keepGainMap()
      .withExif({ IFD0: { Make: "TestCam", Copyright: "TEST-ONLY" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "35/1 40/1 0/1" } })
      .jpeg({ quality: 92 }).toBuffer();
    expect((await sharp(withExif).metadata()).exif).toBeDefined();
    const out = attachGainMap(withExif, withExif);
    const m = await sharp(out).metadata();
    expect(m.exif).toBeUndefined();
    expect(m.gainMap).toBeDefined();
    const a = await hdrPixels(withExif);
    const b = await hdrPixels(out);
    let diff = 0;
    for (let i = 0; i < a.px.length; i++) diff = Math.max(diff, Math.abs(a.px[i]! - b.px[i]!));
    expect(diff).toBe(0);
    // Done twice gives the same bytes (nothing accumulates).
    expect(attachGainMap(out, out).equals(out)).toBe(true);
  });

  it("a new SDR picture gets the gain map back: libvips reads it and decodes above 1.0; the SDR pixels are the new ones", async () => {
    const src = await readFile(await hdrJpeg(dir, "base.jpg", 640, 480, scene(640, 480)));
    const { data, info } = await sharp(src).raw().toBuffer({ resolveWithObject: true });
    // A change to the pixels (as the purchase-code mark does), then a plain re-encode.
    for (let i = 0; i < 30 * info.width * 3; i++) data[i] = Math.min(255, data[i]! + 3);
    const plain = await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } }).jpeg({ quality: 90, progressive: true, chromaSubsampling: "4:4:4" }).toBuffer();
    expect(hasGainMap(plain)).toBe(false);
    const out = attachGainMap(plain, src);
    expect((await sharp(out).metadata()).gainMap).toBeDefined();
    const h = await hdrPixels(out);
    expect(h.max).toBeGreaterThan(2);
    expect([h.width, h.height]).toEqual([640, 480]);
    // SDR decode: exactly the re-encoded picture (the scan data is copied, not re-encoded).
    const a = await sharp(out).raw().toBuffer();
    const b = await sharp(plain).raw().toBuffer();
    expect(a.equals(b)).toBe(true);
    // Progressive primary: the MPF offsets still point at the gain map.
    expect(splitGainMapJpeg(out)!.gainMap.equals(splitGainMapJpeg(attachGainMap(src, src))!.gainMap)).toBe(true);
  });

  it("the hdrgm XMP alone gives the same HDR picture as the ISO metadata (checked by libvips)", async () => {
    const src = await readFile(await hdrJpeg(dir, "xmp.jpg", 640, 480, scene(640, 480)));
    expect(segs(splitGainMapJpeg(src)!.gainMap).some(xmp)).toBe(false); // libultrahdr 2.0 writes ISO only
    const both = attachGainMap(src, src);
    const parts = splitGainMapJpeg(both)!;
    // XMP only: the ISO segments taken out of both images (rebuilt so that the MPF fits again).
    const xmpOnly = attachGainMap(without(parts.primary, iso), Buffer.concat([parts.primary, without(parts.gainMap, iso)]));
    const xp = splitGainMapJpeg(xmpOnly)!;
    expect(segs(xp.primary).some(iso) || segs(xp.gainMap).some(iso)).toBe(false);
    expect(segs(xp.gainMap).some(xmp)).toBe(true);
    const a = await hdrPixels(src);
    const b = await hdrPixels(xmpOnly);
    const c = await hdrPixels(both);
    expect(b.max).toBeGreaterThan(2);
    let diff = 0;
    let diffBoth = 0;
    for (let i = 0; i < a.px.length; i++) {
      diff = Math.max(diff, Math.abs(a.px[i]! - b.px[i]!));
      diffBoth = Math.max(diffBoth, Math.abs(a.px[i]! - c.px[i]!));
    }
    expect(diff).toBeLessThan(0.002);
    expect(diffBoth).toBe(0);
  });
});
