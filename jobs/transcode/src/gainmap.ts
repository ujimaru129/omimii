/**
 * HDR photos as JPEG with a gain map (ISO 21496-1 / Ultra HDR, B53). Such a file is an ordinary JPEG
 * (the SDR picture every viewer shows) followed by a second, small JPEG: the gain map, which says how
 * much brighter each area becomes on an HDR screen. The two are tied together by an MPF segment
 * (byte offsets) and described by metadata: ISO 21496-1 (APP2) and/or Adobe's hdrgm XMP (APP1).
 *
 * sharp keeps the gain map only through its own operations (`keepGainMap`); the purchase-code mark
 * (ADR-0021) changes pixels in memory and writes a plain JPEG. `attachGainMap` puts the gain map of
 * the unmarked copy back after it. The mark changes the SDR picture by a few levels in two corners
 * only and keeps the geometry, so the same gain map stays right for it.
 *
 * Every file written here gets both kinds of metadata when the ISO values can be written as hdrgm XMP
 * (libuhdr 2.0, used by libvips, writes ISO 21496-1 only; Android 14 and older browsers read only
 * the XMP). Pure byte work, no decoding: what libvips reads back is checked in the tests.
 */

const SOI = 0xd8;
const EOI = 0xd9;
const SOS = 0xda;
const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP13 = 0xed;
const COM = 0xfe;

export const ISO_NAMESPACE = "urn:iso:std:iso:ts:21496:-1";
const XMP_NAMESPACE = "http://ns.adobe.com/xap/1.0/";
const MPF_ID = "MPF";

export class GainMapError extends Error {}

interface Segment {
  marker: number;
  /** Offset of the 0xFF of the marker in the file. */
  start: number;
  /** Offset just after the segment. */
  end: number;
  /** The payload (after the 2-byte length). */
  body: Buffer;
}

/**
 * The marker segments of one JPEG image starting at `at` (its SOI), up to the first SOS. `rest` is the
 * offset of that SOS: scans, tables between progressive scans and the EOI are copied as they are.
 */
function headerSegments(buf: Buffer, at = 0): { segments: Segment[]; rest: number } {
  if (buf[at] !== 0xff || buf[at + 1] !== SOI) throw new GainMapError("not a JPEG (no SOI)");
  const segments: Segment[] = [];
  let p = at + 2;
  for (;;) {
    if (p + 4 > buf.length) throw new GainMapError("JPEG ends before the image data");
    if (buf[p] !== 0xff) throw new GainMapError(`JPEG marker expected at ${p}`);
    const marker = buf[p + 1] ?? 0;
    if (marker === 0xff) { p++; continue; } // fill byte
    if (marker === SOS) return { segments, rest: p };
    if (marker === EOI || marker === SOI || (marker >= 0xd0 && marker <= 0xd7)) throw new GainMapError(`unexpected JPEG marker ${marker.toString(16)} at ${p}`);
    const len = buf.readUInt16BE(p + 2);
    if (len < 2 || p + 2 + len > buf.length) throw new GainMapError(`JPEG segment overruns the file at ${p}`);
    segments.push({ marker, start: p, end: p + 2 + len, body: buf.subarray(p + 4, p + 2 + len) });
    p += 2 + len;
  }
}

const startsWith = (body: Buffer, id: string) => body.length > id.length && body.toString("latin1", 0, id.length) === id && body[id.length] === 0;
const isXmp = (s: Segment) => s.marker === APP1 && startsWith(s.body, XMP_NAMESPACE);
const isExif = (s: Segment) => s.marker === APP1 && s.body.toString("latin1", 0, 4) === "Exif";
const isIso = (s: Segment) => s.marker === APP2 && startsWith(s.body, ISO_NAMESPACE);
const isMpf = (s: Segment) => s.marker === APP2 && startsWith(s.body, MPF_ID);
const xmpText = (s: Segment) => s.body.toString("utf8", XMP_NAMESPACE.length + 1);

function segment(marker: number, body: Buffer): Buffer {
  if (body.length + 2 > 0xffff) throw new GainMapError("JPEG segment too long");
  const head = Buffer.alloc(4);
  head[0] = 0xff;
  head[1] = marker;
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([head, body]);
}

/** The offset just after the EOI of the JPEG that starts at `at` (scans the entropy-coded data). */
function jpegEnd(buf: Buffer, at: number): number {
  let p = headerSegments(buf, at).rest;
  while (p + 1 < buf.length) {
    if (buf[p] !== 0xff) { p++; continue; }
    const m = buf[p + 1] ?? 0;
    if (m === EOI) return p + 2;
    // Stuffed zero, restart markers and fill bytes are part of the scan data.
    if (m === 0 || m === 0xff || (m >= 0xd0 && m <= 0xd7)) { p += m === 0xff ? 1 : 2; continue; }
    // A marker segment between scans (DHT, DQT, SOS of the next progressive scan, ...).
    if (p + 4 > buf.length) break;
    p += 2 + buf.readUInt16BE(p + 2);
  }
  throw new GainMapError("JPEG has no EOI");
}

// ------------------------------------------------------------------------------------------ MPF

interface MpEntry { size: number; offset: number }

/** The image entries of an MPF segment; offsets are from the file start (the MPF stores them from its TIFF header). */
function readMpf(s: Segment): MpEntry[] {
  const b = s.body;
  const tiff = MPF_ID.length + 1;
  const order = b.toString("latin1", tiff, tiff + 2);
  if (order !== "MM" && order !== "II") throw new GainMapError("MPF: bad byte order");
  const be = order === "MM";
  const u16 = (o: number) => (be ? b.readUInt16BE(tiff + o) : b.readUInt16LE(tiff + o));
  const u32 = (o: number) => (be ? b.readUInt32BE(tiff + o) : b.readUInt32LE(tiff + o));
  try {
    const ifd = u32(4);
    const n = u16(ifd);
    let count = 0;
    let entriesAt = -1;
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12;
      const tag = u16(e);
      if (tag === 0xb001) count = u32(e + 8);
      if (tag === 0xb002) entriesAt = u32(e + 8);
    }
    if (count < 1 || entriesAt < 0) throw new GainMapError("MPF: no image entries");
    const base = s.start + 4 + tiff; // file offset of the TIFF header
    const out: MpEntry[] = [];
    for (let i = 0; i < count; i++) {
      const e = entriesAt + i * 16;
      const size = u32(e + 4);
      const offset = u32(e + 8);
      out.push({ size, offset: i === 0 ? 0 : base + offset });
    }
    return out;
  } catch (e) {
    if (e instanceof GainMapError) throw e;
    throw new GainMapError("MPF: truncated");
  }
}

/** An MPF APP2 segment for two images (primary, gain map), like libultrahdr writes it (big-endian). */
function mpfSegment(primarySize: number, gainMapSize: number, gainMapOffset: number): Buffer {
  const b = Buffer.alloc(4 + 8 + 2 + 3 * 12 + 4 + 32);
  b.write("MPF\0", 0, "latin1");
  const t = 4; // TIFF header
  b.write("MM", t, "latin1");
  b.writeUInt16BE(0x2a, t + 2);
  b.writeUInt32BE(8, t + 4);
  let o = t + 8;
  b.writeUInt16BE(3, o); o += 2;
  // MP Format Version "0100"
  b.writeUInt16BE(0xb000, o); b.writeUInt16BE(7, o + 2); b.writeUInt32BE(4, o + 4); b.write("0100", o + 8, "latin1"); o += 12;
  // Number of images
  b.writeUInt16BE(0xb001, o); b.writeUInt16BE(4, o + 2); b.writeUInt32BE(1, o + 4); b.writeUInt32BE(2, o + 8); o += 12;
  // MP Entry: 2 × 16 bytes, right after the IFD (and its 4-byte next-IFD offset)
  const entries = 8 + 2 + 3 * 12 + 4;
  b.writeUInt16BE(0xb002, o); b.writeUInt16BE(7, o + 2); b.writeUInt32BE(32, o + 4); b.writeUInt32BE(entries, o + 8); o += 12;
  b.writeUInt32BE(0, o); o += 4;
  // Primary: baseline MP primary image (0x030000), offset 0.
  b.writeUInt32BE(0x030000, o); b.writeUInt32BE(primarySize, o + 4); b.writeUInt32BE(0, o + 8); o += 16;
  // Gain map: undefined type, offset from the TIFF header.
  b.writeUInt32BE(0, o); b.writeUInt32BE(gainMapSize, o + 4); b.writeUInt32BE(gainMapOffset, o + 8);
  return segment(APP2, b);
}

// ------------------------------------------------------------------------------- metadata

/** The per-channel values of a gain map (log2 values, as in hdrgm). */
export interface GainMapChannel {
  gainMapMin: number;
  gainMapMax: number;
  gamma: number;
  offsetSdr: number;
  offsetHdr: number;
}

/**
 * Gain map metadata in hdrgm terms: the first channel's values at the top level (what a reader that knows
 * one channel uses), and all three in `channels` when the map has a value per colour channel (Lightroom
 * and Camera Raw write that).
 */
export interface GainMapParams extends GainMapChannel {
  hdrCapacityMin: number;
  hdrCapacityMax: number;
  channels?: [GainMapChannel, GainMapChannel, GainMapChannel];
}

/**
 * Reads the ISO 21496-1 metadata of a gain map image's APP2 segment (as libultrahdr writes it; one
 * channel, or three as in Lightroom's HDR export). Returns null for what hdrgm XMP cannot say: the
 * alternate image's colour space, the HDR picture as the base (backward direction). Throws when the
 * segment is malformed.
 */
export function readIsoGainMap(body: Buffer): GainMapParams | null {
  let p = ISO_NAMESPACE.length + 1;
  const need = (n: number) => { if (p + n > body.length) throw new GainMapError("ISO 21496-1 metadata truncated"); };
  const u8 = () => { need(1); return body[p++] ?? 0; };
  const u16 = () => { need(2); const v = body.readUInt16BE(p); p += 2; return v; };
  const u32 = () => { need(4); const v = body.readUInt32BE(p); p += 4; return v; };
  const s32 = () => { need(4); const v = body.readInt32BE(p); p += 4; return v; };
  const minVersion = u16();
  u16(); // writer version
  if (minVersion !== 0) return null;
  if (p === body.length) return null; // version only (the primary image's segment)
  const flags = u8();
  const multiChannel = (flags & 0x80) !== 0;
  const useBaseColourSpace = (flags & 0x40) !== 0;
  const backward = (flags & 0x04) !== 0;
  const common = (flags & 0x08) !== 0;
  const frac = (n: number, d: number) => {
    if (d === 0) throw new GainMapError("ISO 21496-1 metadata: zero denominator");
    return n / d;
  };
  let baseHeadroom: number;
  let altHeadroom: number;
  const ch: Array<{ min: number; max: number; gamma: number; base: number; alt: number }> = [];
  const channels = multiChannel ? 3 : 1;
  if (common) {
    const d = u32();
    baseHeadroom = frac(u32(), d);
    altHeadroom = frac(u32(), d);
    for (let i = 0; i < channels; i++) ch.push({ min: frac(s32(), d), max: frac(s32(), d), gamma: frac(u32(), d), base: frac(s32(), d), alt: frac(s32(), d) });
  } else {
    baseHeadroom = frac(u32(), u32());
    altHeadroom = frac(u32(), u32());
    for (let i = 0; i < channels; i++) ch.push({ min: frac(s32(), u32()), max: frac(s32(), u32()), gamma: frac(u32(), u32()), base: frac(s32(), u32()), alt: frac(s32(), u32()) });
  }
  if (!useBaseColourSpace || backward) return null;
  const toChannel = (c: (typeof ch)[number]): GainMapChannel => ({ gainMapMin: c.min, gainMapMax: c.max, gamma: c.gamma, offsetSdr: c.base, offsetHdr: c.alt });
  const [c0, c1, c2] = ch.map(toChannel);
  if (!c0) return null;
  const params: GainMapParams = { ...c0, hdrCapacityMin: baseHeadroom, hdrCapacityMax: altHeadroom };
  if (multiChannel && c1 && c2) params.channels = [c0, c1, c2];
  return params;
}

const num = (v: number) => {
  if (!Number.isFinite(v)) throw new GainMapError("gain map value is not finite");
  return String(Number(v.toPrecision(7)));
};

const PER_CHANNEL = [
  ["GainMapMin", "gainMapMin"],
  ["GainMapMax", "gainMapMax"],
  ["Gamma", "gamma"],
  ["OffsetSDR", "offsetSdr"],
  ["OffsetHDR", "offsetHdr"],
] as const;

/**
 * hdrgm XMP of the gain map image (Ultra HDR v1.0 / Adobe gain map 1.0). A value that differs between
 * the three channels is written as an rdf:Seq of three, the way Lightroom and Camera Raw write it.
 */
export function gainMapXmp(g: GainMapParams): string {
  const attrs: string[] = [];
  const seqs: string[] = [];
  for (const [name, key] of PER_CHANNEL) {
    const values = (g.channels ?? [g]).map((c) => num(c[key]));
    if (values.every((v) => v === values[0])) attrs.push(`hdrgm:${name}="${values[0]}"`);
    else seqs.push(`<hdrgm:${name}><rdf:Seq>${values.map((v) => `<rdf:li>${v}</rdf:li>`).join("")}</rdf:Seq></hdrgm:${name}>`);
  }
  const open = [
    '<rdf:Description rdf:about="" xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/"',
    ' hdrgm:Version="1.0"',
    ` ${attrs.join(" ")}`,
    ` hdrgm:HDRCapacityMin="${num(g.hdrCapacityMin)}" hdrgm:HDRCapacityMax="${num(g.hdrCapacityMax)}"`,
    ' hdrgm:BaseRenditionIsHDR="False"',
  ];
  return [
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    ...(seqs.length ? [...open.slice(0, -1), `${open[open.length - 1]}>`, ...seqs, "</rdf:Description>"] : [...open.slice(0, -1), `${open[open.length - 1]}/>`]),
    "</rdf:RDF>",
    "</x:xmpmeta>",
  ].join("\n");
}

/** XMP of the primary image: a gain map follows (hdrgm:Version) and the container directory. */
export function primaryXmp(gainMapLength: number): string {
  return [
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '<rdf:Description rdf:about="" xmlns:Container="http://ns.google.com/photos/1.0/container/"',
    ' xmlns:Item="http://ns.google.com/photos/1.0/container/item/" xmlns:hdrgm="http://ns.adobe.com/hdr-gain-map/1.0/"',
    ' hdrgm:Version="1.0">',
    "<Container:Directory>",
    "<rdf:Seq>",
    '<rdf:li rdf:parseType="Resource"><Container:Item Item:Semantic="Primary" Item:Mime="image/jpeg"/></rdf:li>',
    `<rdf:li rdf:parseType="Resource"><Container:Item Item:Semantic="GainMap" Item:Mime="image/jpeg" Item:Length="${gainMapLength}"/></rdf:li>`,
    "</rdf:Seq>",
    "</Container:Directory>",
    "</rdf:Description>",
    "</rdf:RDF>",
    "</x:xmpmeta>",
  ].join("\n");
}

const xmpSegment = (xml: string) => segment(APP1, Buffer.concat([Buffer.from(`${XMP_NAMESPACE}\0`, "latin1"), Buffer.from(xml, "utf8")]));
/** The primary image's ISO 21496-1 segment: the namespace and the versions only. */
const isoVersionSegment = () => {
  const b = Buffer.alloc(ISO_NAMESPACE.length + 1 + 4);
  b.write(ISO_NAMESPACE, 0, "latin1");
  return segment(APP2, b);
};

const hasHdrgm = (segments: Segment[]) => segments.some((s) => isXmp(s) && xmpText(s).includes("hdrgm:GainMapMax"));
const hasIsoMetadata = (segments: Segment[]) => segments.some((s) => isIso(s) && s.body.length > ISO_NAMESPACE.length + 1 + 4);

// ------------------------------------------------------------------------------- split / attach

export interface GainMapParts {
  /** The primary (SDR) JPEG, SOI to EOI, still with its gain-map segments. */
  primary: Buffer;
  /** The gain map JPEG, as stored. */
  gainMap: Buffer;
}

/**
 * Splits a JPEG with a gain map into the primary image and the gain map image. Null when the file is
 * a plain JPEG (no MPF, or no image in it carries gain map metadata). Throws on a malformed file.
 */
export function splitGainMapJpeg(buf: Buffer): GainMapParts | null {
  const { segments } = headerSegments(buf);
  const mpf = segments.find(isMpf);
  if (!mpf) return null;
  const entries = readMpf(mpf);
  const first = entries[0];
  const primaryEnd = first && first.size > 0 && first.size <= buf.length && buf[first.size - 2] === 0xff && buf[first.size - 1] === EOI ? first.size : jpegEnd(buf, 0);
  for (const e of entries.slice(1)) {
    if (e.offset < primaryEnd || e.offset + 4 > buf.length) continue;
    const segs = headerSegments(buf, e.offset).segments;
    if (!hasIsoMetadata(segs) && !hasHdrgm(segs)) continue; // another kind of image (depth map, ...)
    const end = e.size > 0 && e.offset + e.size <= buf.length && buf[e.offset + e.size - 2] === 0xff && buf[e.offset + e.size - 1] === EOI ? e.offset + e.size : jpegEnd(buf, e.offset);
    return { primary: buf.subarray(0, primaryEnd), gainMap: buf.subarray(e.offset, end) };
  }
  return null;
}

/** Quick test, no full parse: the file is a JPEG whose header has an MPF segment and gain map metadata. */
export function hasGainMap(buf: Buffer): boolean {
  try {
    return splitGainMapJpeg(buf) !== null;
  } catch {
    return false;
  }
}

/** The gain map image with hdrgm XMP added after its first segment, when it has ISO metadata only. */
function withGainMapXmp(gainMap: Buffer): { image: Buffer; xmp: boolean } {
  const { segments } = headerSegments(gainMap);
  if (hasHdrgm(segments)) return { image: gainMap, xmp: true };
  const iso = segments.find((s) => isIso(s) && s.body.length > ISO_NAMESPACE.length + 1 + 4);
  const params = iso ? readIsoGainMap(iso.body) : null;
  if (!params) return { image: gainMap, xmp: false };
  const at = segments[0]?.marker === APP0 || segments[0]?.marker === APP2 ? (segments[0]?.end ?? 2) : 2;
  return { image: Buffer.concat([gainMap.subarray(0, at), xmpSegment(gainMapXmp(params)), gainMap.subarray(at)]), xmp: true };
}

/**
 * A JPEG with a gain map: the picture of `primary` (any JPEG; a gain map it has is dropped, and so are
 * its EXIF, XMP, IPTC and comments) and the gain map image of `source` (a JPEG with a gain map).
 * Writes the ISO 21496-1 version segment and the MPF, and hdrgm XMP where the metadata allows it.
 * The gain map must fit the picture: same photo, same orientation (any size; it is scaled on display).
 */
export function attachGainMap(primary: Buffer, source: Buffer): Buffer {
  const parts = splitGainMapJpeg(source);
  if (!parts) throw new GainMapError("the source has no gain map");
  const own = splitGainMapJpeg(primary)?.primary ?? primary.subarray(0, jpegEnd(primary, 0));
  const { segments, rest } = headerSegments(own);
  const gm = withGainMapXmp(parts.gainMap);
  const iso = hasIsoMetadata(headerSegments(gm.image).segments);
  const keep = segments.filter((s) => !(isXmp(s) || isExif(s) || isIso(s) || isMpf(s) || s.marker === APP13 || s.marker === COM));
  const lead = keep[0]?.marker === APP0 ? [keep[0]] : [];
  const tail = keep.slice(lead.length);
  const before = Buffer.concat([
    Buffer.from([0xff, SOI]),
    ...lead.map((s) => own.subarray(s.start, s.end)),
    ...(gm.xmp ? [xmpSegment(primaryXmp(gm.image.length))] : []),
    ...(iso ? [isoVersionSegment()] : []),
  ]);
  const after = Buffer.concat([...tail.map((s) => own.subarray(s.start, s.end)), own.subarray(rest)]);
  const mpfLength = mpfSegment(0, 0, 0).length;
  const primarySize = before.length + mpfLength + after.length;
  const tiffHeader = before.length + 4 + MPF_ID.length + 1;
  const mpf = mpfSegment(primarySize, gm.image.length, primarySize - tiffHeader);
  return Buffer.concat([before, mpf, after, gm.image]);
}
