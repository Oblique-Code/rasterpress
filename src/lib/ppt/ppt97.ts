/**
 * Legacy binary .ppt (PowerPoint 97–2003) reader.
 *
 * A .ppt file is an OLE Compound File: the deck lives in the
 * `PowerPoint Document` stream as a tree of MS-PPT records, the drawing
 * geometry in the embedded MS-ODRAW ("Escher") tree, and picture bytes in the
 * `Pictures` stream.
 *
 * Re-implementing PowerPoint's own layout engine from those records is far
 * beyond a browser tool, so this reader *reconstructs* each slide: true slide
 * size, the deck colour scheme, shape rectangles + fill colours + text taken
 * from the Escher shape records, and embedded pictures. The UI says so out
 * loud and points users at .pptx when they need pixel-exact output.
 */

import {
  BLACK,
  WHITE,
  defaultLine,
  emuToPt,
  shapToPt,
  type Fill,
  type Geom,
  type ImageAsset,
  type PptDeck,
  type PptSlide,
  type RGBA,
  type Shape,
  type TextBody,
  type TextParagraph,
  type TextRun,
  type XForm,
} from "./types";
import { sniffImage } from "./pptx";

/* ================================================================ CFB ===
 * Compound File Binary Format ([MS-CFB]) — just enough to read streams.
 */

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

interface DirEntry {
  id: string;
  type: number;
  start: number;
  size: number;
  color: number;
  left: number;
  right: number;
  child: number;
}

class CompoundFile {
  private sectorSize = 512;
  private miniSectorSize = 64;
  private fat: number[] = [];
  private miniFat: number[] = [];
  private dir: Uint8Array = new Uint8Array(0);
  private miniStream: Uint8Array = new Uint8Array(0);
  entries: DirEntry[] = [];

  private buf: ArrayBuffer;

  constructor(bytes: ArrayBuffer | Uint8Array) {
    // a Node Buffer shares a pooled ArrayBuffer, so re-base the view first
    this.buf =
      bytes instanceof Uint8Array
        ? (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
        : bytes;
    const buf = this.buf;
    const dv = new DataView(buf);
    if (buf.byteLength < 512) throw new Error("File too small to be a .ppt document.");
    for (let i = 0; i < 8; i++) if (dv.getUint8(i) !== CFB_MAGIC[i]) throw new Error("Not an OLE2 (legacy .ppt) file.");

    this.sectorSize = 1 << dv.getUint16(30, true);
    this.miniSectorSize = 1 << dv.getUint16(32, true);
    const firstDirSector = dv.getInt32(48, true);
    const firstMiniFat = dv.getInt32(60, true);
    const firstDifat = dv.getInt32(68, true);

    const sectorBytes = (sec: number) => (sec + 1) * this.sectorSize;

    /* DIFAT: header holds 109 FAT-sector ids, the rest chain through DIFAT sectors */
    const fatSectors: number[] = [];
    for (let i = 0; i < 109; i++) {
      const s = dv.getInt32(76 + i * 4, true);
      if (s < 0) break;
      fatSectors.push(s);
    }
    let difat = firstDifat;
    let guard = 0;
    while (difat >= 0 && difat !== (ENDOFCHAIN | 0) && guard++ < 4096) {
      const base = sectorBytes(difat);
      const perSector = this.sectorSize / 4 - 1;
      if (base + this.sectorSize > buf.byteLength) break;
      for (let i = 0; i < perSector; i++) {
        const s = dv.getInt32(base + i * 4, true);
        if (s >= 0) fatSectors.push(s);
      }
      difat = dv.getInt32(base + perSector * 4, true);
    }

    this.fat = [];
    for (const sec of fatSectors) {
      const base = sectorBytes(sec);
      for (let off = 0; off + 4 <= this.sectorSize && base + off + 4 <= buf.byteLength; off += 4)
        this.fat.push(dv.getUint32(base + off, true));
    }

    const chain = (start: number, limit = 1 << 20): number[] => {
      const out: number[] = [];
      let s = start;
      while (s >= 0 && (s >>> 0) !== ENDOFCHAIN && (s >>> 0) !== FREESECT && out.length < limit) {
        if (out.includes(s)) break; // loop guard for damaged files
        out.push(s);
        s = this.fat[s] ?? ENDOFCHAIN;
      }
      return out;
    };

    this.dir = this.readRaw(chain(firstDirSector));
    this.miniFat = Array.from(this.readRaw(chain(firstMiniFat)), (_, i) => i)
      .filter((i) => i % 4 === 0)
      .map((i) => readU32(this.readRaw(chain(firstMiniFat)), i));
    this.entries = this.readDirectory();

    const root = this.entries.find((e) => e.type === 5);
    if (root && root.size > 0) this.miniStream = this.readBigChain(root.start, root.size);
  }

  private readRaw(sectors: number[]): Uint8Array {
    const out = new Uint8Array(sectors.length * this.sectorSize);
    const view = new DataView(this.buf);
    sectors.forEach((sec, i) => {
      const base = (sec + 1) * this.sectorSize;
      for (let off = 0; off < this.sectorSize && base + off < this.buf.byteLength; off++)
        out[i * this.sectorSize + off] = view.getUint8(base + off);
    });
    return out;
  }

  private readBigChain(start: number, size: number): Uint8Array {
    const out = new Uint8Array(size);
    const view = new DataView(this.buf);
    let s = start;
    let written = 0;
    const seen = new Set<number>();
    while (written < size && s >= 0 && (s >>> 0) !== ENDOFCHAIN && (s >>> 0) !== FREESECT && !seen.has(s)) {
      seen.add(s);
      const base = (s + 1) * this.sectorSize;
      const take = Math.min(this.sectorSize, size - written);
      for (let i = 0; i < take && base + i < this.buf.byteLength; i++) out[written + i] = view.getUint8(base + i);
      written += take;
      s = this.fat[s] ?? ENDOFCHAIN;
    }
    return out;
  }

  private readMiniChain(start: number, size: number): Uint8Array {
    const out = new Uint8Array(size);
    let s = start;
    let written = 0;
    const seen = new Set<number>();
    while (written < size && s >= 0 && (s >>> 0) !== ENDOFCHAIN && (s >>> 0) !== FREESECT && !seen.has(s)) {
      seen.add(s);
      const take = Math.min(this.miniSectorSize, size - written);
      out.set(this.miniStream.subarray(s * this.miniSectorSize, s * this.miniSectorSize + take), written);
      written += take;
      s = this.miniFat[s] ?? ENDOFCHAIN;
    }
    return out;
  }

  private readDirectory(): DirEntry[] {
    const out: DirEntry[] = [];
    const b = this.dir;
    for (let i = 0; i * 128 + 128 <= b.length; i++) {
      const o = i * 128;
      const nameLen = readU16(b, o + 64);
      const type = b[o + 66];
      if (nameLen <= 2 || type < 1 || type > 5) continue;
      out.push({
        id: readUtf16(b, o, Math.max(0, nameLen - 2)),
        type,
        // [MS-CFB] 2.6.1: the starting sector lives at 116, the 32-bit stream size at 120
        start: readU32(b, o + 116),
        size: readU32(b, o + 120),
        color: b[o + 67],
        left: readU32(b, o + 68),
        right: readU32(b, o + 72),
        child: readU32(b, o + 76),
      });
    }
    return out;
  }

  /** stream by name, case-insensitive; handles the mini-stream too */
  read(name: string): Uint8Array | null {
    const want = name.toLowerCase();
    const entry = this.entries.find((e) => e.type === 2 && e.id.toLowerCase() === want);
    if (!entry || entry.size <= 0) return null;
    const useMini = entry.size < 4096 && this.miniStream.length > 0;
    try {
      return useMini ? this.readMiniChain(entry.start, entry.size) : this.readBigChain(entry.start, entry.size);
    } catch {
      return null;
    }
  }
}

function readU8(b: Uint8Array, o: number): number {
  return o >= 0 && o + 1 <= b.length ? b[o] : 0;
}
function readU16(b: Uint8Array, o: number): number {
  return o >= 0 && o + 2 <= b.length ? b[o] | (b[o + 1] << 8) : 0;
}
function readI16(b: Uint8Array, o: number): number {
  const v = readU16(b, o);
  return v & 0x8000 ? v - 0x10000 : v;
}
function readU32(b: Uint8Array, o: number): number {
  if (o < 0 || o + 4 > b.length) return 0;
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}
function readI32(b: Uint8Array, o: number): number {
  if (o < 0 || o + 4 > b.length) return 0;
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) | 0;
}
function readUtf16(b: Uint8Array, o: number, byteLen: number): string {
  let s = "";
  for (let i = 0; i + 1 < byteLen; i += 2) {
    const c = readU16(b, o + i);
    if (!c) break;
    s += String.fromCharCode(c);
  }
  return s;
}
/** Windows-1252 high half — PowerPoint's TextBytesAtom is codepage-encoded */
const CP1252 = [
  "\u20ac", "\u0081", "\u201a", "\u0192", "\u201e", "\u2026", "\u2020", "\u2021", "\u02c6", "\u2030",
  "\u0160", "\u2039", "\u0152", "\u008d", "\u017d", "\u008f", "\u0090", "\u2018", "\u2019", "\u201c",
  "\u201d", "\u2022", "\u2013", "\u2014", "\u02dc", "\u2122", "\u0161", "\u203a", "\u0153", "\u009d",
  "\u017e", "\u0178",
];

function readLatin1(b: Uint8Array, o: number, byteLen: number): string {
  let s = "";
  for (let i = 0; i < byteLen; i++) {
    const c = readU8(b, o + i);
    if (!c) break;
    s += c >= 0x80 && c < 0xa0 ? CP1252[c - 0x80] ?? String.fromCharCode(c) : String.fromCharCode(c);
  }
  return s;
}

/** TextBytesAtom holds bytes, but writers flip in UTF-16 whenever it suits them */
function looksUtf16(b: Uint8Array, o: number, byteLen: number): boolean {
  if (byteLen < 4 || byteLen % 2) return false;
  let zeros = 0;
  for (let i = 1; i < byteLen; i += 2) if (!readU8(b, o + i)) zeros++;
  return zeros * 2 >= byteLen / 2;
}

/* ======================================================== record tree === */

interface Rec {
  ver: number;
  instance: number;
  type: number;
  start: number;
  len: number;
  children: Rec[];
}

function parseRecords(bytes: Uint8Array, from: number, to: number, depth = 0): Rec[] {
  const out: Rec[] = [];
  let pos = from;
  let guard = 0;
  while (pos + 8 <= to && guard++ < 300000) {
    const verInst = readU16(bytes, pos);
    const ver = verInst & 0x000f;
    const instance = verInst >> 4;
    const type = readU16(bytes, pos + 2);
    const len = readU32(bytes, pos + 4);
    if (len > to - pos - 8) break; // truncated / corrupt tail
    const rec: Rec = { ver, instance, type, start: pos + 8, len, children: [] };
    if (ver === 0xf && depth < 24) {
      rec.children = parseRecords(bytes, pos + 8, pos + 8 + len, depth + 1);
    }
    out.push(rec);
    pos = pos + 8 + len;
  }
  return out;
}

function walk(recs: Rec[], fn: (r: Rec) => boolean | void): void {
  for (const r of recs) {
    if (fn(r) === false) return;
    if (r.children.length) walk(r.children, fn);
  }
}

function findAll(recs: Rec[], type: number): Rec[] {
  const out: Rec[] = [];
  walk(recs, (r) => {
    if (r.type === type) out.push(r);
  });
  return out;
}

/* ------------------------------------------------- PowerPoint record ids */

const RT = {
  Document: 1000,
  DocumentAtom: 1001,
  Slide: 1006,
  SlideAtom: 1007,
  SlidePersistAtom: 1011,
  MainMaster: 1016,
  PPDrawingGroup: 1035,
  PPDrawing: 1036,
  ColorSchemeAtom: 2032,
  OutlineTextRefAtom: 3998,
  TextHeaderAtom: 3999,
  OEPlaceholderAtom: 3011,
  TextCharsAtom: 4000,
  StyleTextPropAtom: 4001,
  TxMasterStyleAtom: 4003,
  TextBytesAtom: 4008,
  CString: 4026,
  SlideListWithText: 4080,
  ExOleObj: 4035,
  ExOleObjStg: 4037,
  ProgTags: 5000,
};

/* MS-ODRAW Escher record ids */
const ES = {
  DggContainer: 0xf000,
  BStoreContainer: 0xf001,
  DgContainer: 0xf002,
  SpgrContainer: 0xf003,
  SpContainer: 0xf004,
  BSE: 0xf007,
  Sp: 0xf00a,
  Opt: 0xf00b,
  Textbox: 0xf00c, // MSODRAWTEXTBOX (legacy writers)
  ClientTextbox: 0xf00d, // MSODRAWCLIENTTEXTBOX — the PPT atom that wraps the text records
  ChildAnchor: 0xf00f,
  ClientAnchor: 0xf010,
  ClientData: 0xf011,
  SolverContainer: 0xf005,
  BlipEmf: 0xf01a,
  BlipWmf: 0xf01b,
  BlipPict: 0xf01c,
  BlipJpeg: 0xf01d,
  BlipPng: 0xf01e,
  BlipDib: 0xf01f,
  BlipTiff: 0xf029,
  BlipTiffFarbi: 0xf02b,
};

const ARROW_RIGHT: Array<[number, number]> = [
  [0, 0.35], [0.6, 0.35], [0.6, 0.1], [1, 0.5], [0.6, 0.9], [0.6, 0.65], [0, 0.65],
];
const ARROW_LEFT: Array<[number, number]> = ARROW_RIGHT.map(([x, y]) => [1 - x, y] as [number, number]);

/* MS-ODRAW shape preset ids (subset that matters for slides) */
const SHAPE_GEOM: Record<number, Geom> = {
  1: { type: "line" },
  2: { type: "line" },
  3: { type: "triangle" },
  4: { type: "triangle" },
  5: { type: "rect" },
  6: { type: "diamond" },
  7: { type: "parallelogram" },
  8: { type: "parallelogram" },
  26: { type: "roundRect", radius: 0.16 },
  27: { type: "roundRect", radius: 0.16 },
  35: { type: "ellipse" },
  36: { type: "ellipse" },
  44: { type: "poly", closed: true, pts: ARROW_RIGHT },
  45: { type: "poly", closed: true, pts: ARROW_LEFT },
  96: { type: "line" },
};

/* --------------------------------------------------------------- colour */

const SCHEME = {
  background1: 0,
  text1: 1,
  background2: 2,
  text2: 3,
  shadow: 4,
  titleText: 5,
  accent1: 8,
  accent2: 9,
  accent3: 10,
  accent4: 11,
  accent5: 12,
  accent6: 13,
};

/** rtColorSchemeAtom: 12 scheme colours, 4 bytes each (RGB + a palette index) */
function paletteFromScheme(rec: Rec, bytes: Uint8Array): RGBA[] {
  const out: RGBA[] = [];
  const count = Math.floor(rec.len / 4);
  for (let i = 0; i < count; i++) {
    const v = readU32(bytes, rec.start + i * 4);
    out.push({ r: v & 0xff, g: (v >> 8) & 0xff, b: (v >> 16) & 0xff, a: 1 });
  }
  // a 8-entry scheme (PowerPoint 95) has no accents: keep the indices meaningful
  if (out.length === 8) out.push(...Array.from({ length: 4 }, () => out[4] ?? BLACK));
  return out.length >= 4 ? out : [WHITE, BLACK, WHITE, BLACK];
}

/** MS-ODRAW colour operand: high bit set = explicit RGB, else palette index */
function resolveColor(value: number, palette: RGBA[]): RGBA | null {
  if (!value) return null;
  if (value & 0x80000000) {
    const rgb = value & 0x00ffffff;
    return { r: rgb & 0xff, g: (rgb >> 8) & 0xff, b: (rgb >> 16) & 0xff, a: 1 };
  }
  const idx = value & 0x1fff;
  if (idx === 0) return null;
  return palette[idx] ?? null;
}

/* -------------------------------------------------- Escher property reads */

interface Opt {
  id: number;
  complex: boolean;
  blipRef: boolean;
  value: number;
  data: Uint8Array;
}

/** MS-ODRAW property ids — see POI's EscherPropertyTypes for the full table */
const PROP = {
  rotation: 0x0004, // transform.rotation, 16.16 fixed point degrees
  textLeft: 0x0081,
  textTop: 0x0082,
  textRight: 0x0083,
  textBottom: 0x0084,
  wrapText: 0x0085,
  anchorText: 0x0087,
  blipToDisplay: 0x0104, // index into the blip store
  blipId: 0x010b, // 16-byte uid of the blip to show
  geoLeft: 0x0140,
  geoTop: 0x0141,
  geoRight: 0x0142,
  geoBottom: 0x0143,
  fillType: 0x0180,
  fillColor: 0x0181,
  fillTrans: 0x0182,
  fillBack: 0x0183,
  filled: 0x01bb,
  lineColor: 0x01c0,
  lineTrans: 0x01c1,
  lineWidth: 0x01cb,
  lineStyle: 0x01cd,
  lineDashing: 0x01ce,
  lineStartArrow: 0x01d0,
  lineEndArrow: 0x01d1,
  hidden: 0x03be, // groupshape.hidden
};

/** rtSp flags */
const SP_FLAG = {
  group: 0x0001,
  child: 0x0002,
  patriarch: 0x0004,
  deleted: 0x0008,
  flipH: 0x0040,
  flipV: 0x0080,
  connector: 0x0100,
};

function numProp(opts: Opt[], id: number): number | null {
  const p = opts.find((o) => o.id === id && !o.complex);
  return p ? p.value >>> 0 : null;
}

const DASH_STYLES = ["solid", "dot", "dash", "lash", "sdash", "sdlash", "ldash", "dddash", "ddash", "ldddash"];

function dashStyle(v: number): string {
  return DASH_STYLES[v] ?? "solid";
}

function uidOf(b: Uint8Array, off: number): string {
  let s = "";
  for (let i = 0; i < 16; i++) s += (b[off + i] ?? 0).toString(16).padStart(2, "0");
  return s;
}

function readOpts(rec: Rec, bytes: Uint8Array): Opt[] {
  const out: Opt[] = [];
  let pos = rec.start;
  const end = rec.start + rec.len;
  let guard = 0;
  while (pos + 6 <= end && guard++ < 2000) {
    const word = readU16(bytes, pos);
    const id = word & 0x3fff;
    const blipRef = (word & 0x4000) !== 0;
    const complex = (word & 0x8000) !== 0;
    const value = readU32(bytes, pos + 2);
    if (complex) {
      const cb = value & 0x3fffffff;
      const start = pos + 6;
      const data = bytes.subarray(start, Math.min(end, start + cb));
      out.push({ id, complex, blipRef, value: 0, data });
      pos = start + cb + (cb % 4 ? 4 - (cb % 4) : 0);
    } else {
      out.push({ id, complex: false, blipRef, value, data: new Uint8Array(0) });
      pos += 6;
    }
  }
  return out;
}

/** colour stored as a complex OfficeArtColorSchemeRef, or a simple operand */
function optColor(opts: Opt[], id: number, palette: RGBA[]): RGBA | null {
  const p = opts.find((o) => o.id === id);
  if (!p) return null;
  if (!p.complex) return resolveColor(p.value, palette);
  const d = p.data;
  if (d.length >= 6) {
    const type = d[2];
    if (type === 1) {
      const idx = d[3] | (d[4] << 8);
      return palette[idx] ?? null;
    }
    if (type === 2 || type === 3 || type === 4) {
      const rgb = d[3] | (d[4] << 8) | (d[5] << 16);
      return { r: rgb & 0xff, g: (rgb >> 8) & 0xff, b: (rgb >> 16) & 0xff, a: 1 };
    }
  }
  if (d.length >= 4) return resolveColor(readU32(d, 0), palette);
  return null;
}

/* ------------------------------------------------------------ text atoms */

interface SlideText {
  /** rtTextHeaderAtom type: TITLE 0, BODY 1, NOTES 2, OTHER 4, CENTER_BODY 5, CENTER_TITLE 6 */
  type: number;
  text: string;
}

function atomText(rec: Rec, bytes: Uint8Array): string {
  const raw =
    rec.type === RT.TextCharsAtom || rec.type === RT.CString || looksUtf16(bytes, rec.start, rec.len)
      ? readUtf16(bytes, rec.start, rec.len)
      : readLatin1(bytes, rec.start, rec.len);
  // \r ends a paragraph, \v separates lines inside one, 0x08 is a "bullet removed" marker
  return raw.replace(/\r/g, "\n").replace(/\v/g, "\n").replace(/[\0\u0007\u0008]/g, "");
}

/** text inside an Escher client textbox (this is where PowerPoint keeps it) */
function textboxText(rec: Rec, bytes: Uint8Array): string {
  const parts: string[] = [];
  walk([rec], (r) => {
    if (r.type === RT.TextCharsAtom || r.type === RT.TextBytesAtom || r.type === RT.CString)
      parts.push(atomText(r, bytes));
  });
  return parts.join("\n").trim();
}

/** slide index → ordered text blocks, from rtSlideListWithText (instance 0) */
const TEXT_TYPES = {
  TITLE: 0,
  BODY: 1,
  NOTES: 2,
  OTHER: 4,
  CENTER_BODY: 5,
  CENTER_TITLE: 6,
  HALF_BODY: 7,
  QUARTER_BODY: 8,
};

/** records that never belong to a slide's own text */
const TEXT_SKIP = new Set([RT.ProgTags, RT.ExOleObj, RT.ExOleObjStg]);

interface Collector {
  blocks: SlideText[];
  pendingType: number;
}

/**
 * One pass, shared state: writers put the rtTextHeaderAtom and its text atom in
 * sibling records all the time, so the type has to survive across children.
 */
function visitText(r: Rec, bytes: Uint8Array, c: Collector, depth: number): boolean | void {
  if (depth > 8) return false;
  if (r.type >= 0xf000 || TEXT_SKIP.has(r.type)) return false;
  if (r.type === RT.TextHeaderAtom && r.len >= 4) {
    c.pendingType = readI32(bytes, r.start);
    return;
  }
  if (r.type === RT.TextCharsAtom || r.type === RT.TextBytesAtom || r.type === RT.CString) {
    const t = atomText(r, bytes).trim();
    // notes pages and master placeholders are not slide content
    if (t && c.pendingType !== TEXT_TYPES.NOTES) c.blocks.push({ type: c.pendingType, text: t });
    c.pendingType = -1;
  }
}

function collectTextBlocks(root: Rec, bytes: Uint8Array): SlideText[] {
  const c: Collector = { blocks: [], pendingType: -1 };
  walk([root], (r) => visitText(r, bytes, c, 0));
  return c.blocks;
}

/**
 * slide index -> ordered outline text blocks.
 * Fast-saved decks are split over several rtSlideListWithText containers, so
 * every instance-0 one is read in stream order and the results concatenated.
 */
function slideTextBlocks(records: Rec[], bytes: Uint8Array): SlideText[][] {
  const dirs = findAll(records, RT.SlideListWithText).filter((d) => d.instance === 0);
  const out: SlideText[][] = [];

  for (const dir of dirs) {
    // most writers nest each slide's text inside its rtSlide container
    const inside = findAll(dir.children, RT.Slide);
    if (inside.length) {
      for (const s of inside) out.push(collectTextBlocks(s, bytes));
      continue;
    }

    // otherwise slides are delimited by their rtSlidePersistAtom, text follows in order
    const c: Collector = { blocks: [], pendingType: -1 };
    let current: SlideText[] | null = null;
    const flush = () => {
      if (!current) {
        current = [];
        out.push(current);
      }
      if (c.blocks.length) {
        current.push(...c.blocks);
        c.blocks.length = 0;
      }
    };
    for (const child of dir.children) {
      if (child.type === RT.SlidePersistAtom) {
        current = [];
        out.push(current);
        c.pendingType = -1;
        continue;
      }
      visitText(child, bytes, c, 1);
      if (c.blocks.length) flush();
    }
  }

  if (!out.some((b) => b.length)) {
    // fall back to the rtSlide records themselves, wherever they sit in the stream
    return findAll(records, RT.Slide).map((s) => collectTextBlocks(s, bytes));
  }
  return out;
}

/* ------------------------------------------------------------- pictures */

interface PictureStore {
  byUid: Map<string, ImageAsset>;
  ordered: ImageAsset[];
}

const BLANK_UID = "00".repeat(16);

function uidKey(bytes: Uint8Array, off: number): string {
  let s = "";
  for (let i = 0; i < 16; i++) s += bytes[off + i]?.toString(16).padStart(2, "0") ?? "00";
  return s;
}

/**
 * The `Pictures` stream is a flat list of MSODRAWPERSIST / blip records. The
 * image bytes sit after the blip header, so locate them by signature instead of
 * trusting every writer to have laid the record out the way the spec says.
 * The uid that Escher's fillBlip property points at is rgbUid: offset 4 in a
 * rtBSE (MSODRAWPERSIST), offset 8 in a blip record (after btWin32 + btMacOS).
 */
function readPictures(cfb: CompoundFile): PictureStore {
  const store: PictureStore = { byUid: new Map(), ordered: [] };
  const raw = cfb.read("Pictures");
  if (!raw || raw.length < 16) return store;
  const recs = parseRecords(raw, 0, raw.length);
  walk(recs, (r) => {
    const isBse = r.type === ES.BSE;
    const isBlip = r.type >= ES.BlipEmf && r.type <= ES.BlipTiffFarbi;
    if (!isBse && !isBlip) return;
    const to = Math.min(raw.length, r.start + 8 + r.len);
    const data = findImageSignature(raw, r.start, to);
    if (!data) return; // EMF/WMF and friends are not drawable here
    const asset = sniffImage(data, "picture");
    if (!asset) return;
    store.ordered.push(asset);
    // bodies start 8 bytes past the record header; a BSE keeps its uid first,
    // a blip keeps the *embedding* uid first and the picture uid second
    const uid = uidKey(raw, r.start + 8 + (isBse ? 4 : 0));
    if (uid !== BLANK_UID) store.byUid.set(uid, asset);
  });
  return store;
}

function findImageSignature(bytes: Uint8Array, from: number, to: number): Uint8Array | null {
  for (let i = from; i + 4 < to; i++) {
    if (bytes[i] === 0x89 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x4e && bytes[i + 3] === 0x47) {
      for (let j = i + 8; j + 8 <= bytes.length; j++)
        if (
          bytes[j] === 0 &&
          bytes[j + 1] === 0x49 &&
          bytes[j + 2] === 0x45 &&
          bytes[j + 3] === 0x4e &&
          bytes[j + 4] === 0x44 &&
          bytes[j + 5] === 0xae &&
          bytes[j + 6] === 0x42 &&
          bytes[j + 7] === 0x60
        )
          return bytes.subarray(i, j + 8);
      return bytes.subarray(i);
    }
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) {
      for (let j = i + 2; j + 1 < to; j++) if (bytes[j] === 0xff && bytes[j + 1] === 0xd9) return bytes.subarray(i, j + 2);
    }
    if (bytes[i] === 0x47 && bytes[i + 1] === 0x49 && bytes[i + 2] === 0x46 && bytes[i + 3] === 0x38) {
      for (let j = i + 4; j < to; j++) if (bytes[j] === 0x3b) return bytes.subarray(i, j + 1);
    }
  }
  return null;
}

/* ---------------------------------------------------------- escher walk */

interface Rect16 {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}
type Rect32 = Rect16;

interface LegacyShape {
  rect: { x: number; y: number; w: number; h: number } | null;
  shapeType: number;
  isGroup: boolean;
  fill: Fill;
  lineColor: RGBA | null;
  lineWidthPt: number;
  text: string;
  anchor: "t" | "ctr" | "b";
  wrap: boolean;
  rotation: number;
  image: ImageAsset | null;
  hidden: boolean;
  fillColorSet: boolean;
  lineDash: string;
  lineArrowEnd: boolean;
  /** rtOEPlaceholderAtom phType, when this shape fills a placeholder */
  phType: number;
  /** index of this placeholder's text in the slide's outline (rtOutlineTextRefAtom) */
  stIndex: number;
  flipH: boolean;
  flipV: boolean;
  /** geometry.left/top/right/bottom, in slide units */
  geo: Rect32 | null;
}

/** anchor units differ between PPT versions — detect once, apply everywhere */
type UnitFn = (v: number) => number;

function collectEscher(drawingRoots: Rec[], bytes: Uint8Array, palette: RGBA[], pictures: PictureStore, unit: UnitFn): LegacyShape[] {
  const shapes: LegacyShape[] = [];
  let blipCursor = 0;
  let storeCursor = 0;
  for (const root of drawingRoots) {
    const containers: Rec[] = [];
    walk([root], (r) => {
      if (r.type === ES.SpContainer) containers.push(r);
    });
    for (const c of containers) {
      const shape: LegacyShape = {
        rect: null,
        shapeType: 5,
        isGroup: false,
        fill: { kind: "none" },
        lineColor: null,
        lineWidthPt: 1,
        text: "",
        anchor: "t",
        wrap: true,
        rotation: 0,
        image: null,
        hidden: false,
        fillColorSet: false,
        lineDash: "solid",
        lineArrowEnd: false,
        phType: -1,
        stIndex: -1,
        flipH: false,
        flipV: false,
        geo: null,
      };
      const anchorRaw: Rect16[] = [];
      const childAnchor: Rect32[] = [];
      walk(c.children, (r) => {
        if (r.type === ES.Sp && r.len >= 12) {
          const flags = readU32(bytes, r.start + 8);
          shape.shapeType = (flags >> 4) & 0xff;
          shape.isGroup = (flags & SP_FLAG.group) !== 0;
          shape.hidden = (flags & SP_FLAG.deleted) !== 0;
          shape.flipH = (flags & SP_FLAG.flipH) !== 0;
          shape.flipV = (flags & SP_FLAG.flipV) !== 0;
          if (flags & SP_FLAG.connector) shape.shapeType = 1; // force a line
        } else if (r.type === ES.ClientAnchor && r.len >= 8) {
          anchorRaw.push({
            x1: readI16(bytes, r.start + 2),
            y1: readI16(bytes, r.start + 4),
            x2: readI16(bytes, r.start + 6),
            y2: readI16(bytes, r.start + 8),
          });
        } else if (r.type === ES.ChildAnchor && r.len >= 16) {
          childAnchor.push({
            x1: readI32(bytes, r.start),
            y1: readI32(bytes, r.start + 4),
            x2: readI32(bytes, r.start + 8),
            y2: readI32(bytes, r.start + 12),
          });
        } else if (r.type === ES.ClientTextbox || r.type === ES.Textbox) {
          shape.text = textboxText(r, bytes);
        } else if (r.type === ES.Opt) {
          const opts = readOpts(r, bytes);
          const fill = optColor(opts, PROP.fillColor, palette);
          if (fill) {
            shape.fill = { kind: "solid", color: fill };
            shape.fillColorSet = true;
          }
          const fillType = opts.find((o) => o.id === PROP.fillType && !o.complex);
          if (fillType && (fillType.value & 0x0006) === 0 && (fillType.value & 0x80000000) === 0) {
            // filltype bit 0/1 indicate pattern/none in some writers
            if ((fillType.value & 0x0001) === 0 && !fill) shape.fill = { kind: "none" };
          }
          const filled = opts.find((o) => o.id === PROP.filled && !o.complex);
          if (filled && filled.value === 0) shape.fill = { kind: "none" };
          shape.lineColor = optColor(opts, PROP.lineColor, palette);
          const lw = opts.find((o) => o.id === PROP.lineWidth && !o.complex);
          if (lw) shape.lineWidthPt = Math.max(0.5, (lw.value & 0xffff) / 12700);
          const rot = opts.find((o) => o.id === PROP.rotation && !o.complex);
          if (rot) shape.rotation = ((rot.value >>> 0) / 65536) % 360;
          const anchor = opts.find((o) => o.id === PROP.anchorText && !o.complex);
          if (anchor) {
            const v = (anchor.value >>> 8) & 0x3f;
            shape.anchor = v === 0x21 || v === 3 ? "ctr" : v === 0x22 ? "b" : "t";
          }
          const wrap = opts.find((o) => o.id === PROP.wrapText && !o.complex);
          if (wrap) shape.wrap = (wrap.value & 0x3f) !== 0;
          const hid = opts.find((o) => o.id === PROP.hidden && !o.complex);
          if (hid && hid.value !== 0) shape.hidden = true;

          // rtGeometry4 properties describe the box itself, in slide units
          const gl = numProp(opts, PROP.geoLeft);
          const gt = numProp(opts, PROP.geoTop);
          const gr = numProp(opts, PROP.geoRight);
          const gb = numProp(opts, PROP.geoBottom);
          if (gl !== null && gt !== null && gr !== null && gb !== null)
            shape.geo = { x1: gl, y1: gt, x2: gr, y2: gb };

          // pictures point at a blip either by uid or by blip-store index
          const pid = opts.find((o) => o.id === PROP.blipId && o.complex);
          if (pid && pid.data.length >= 16) {
            const hit = pictures.byUid.get(uidOf(pid.data, 0));
            if (hit) shape.image = hit;
          }
          const idx = numProp(opts, PROP.blipToDisplay);
          const byIndex = idx !== null ? pictures.ordered[idx] : undefined;
          if (byIndex && (!shape.image || byIndex.bytes.length > shape.image.bytes.length)) shape.image = byIndex;
          const dash = numProp(opts, PROP.lineDashing);
          if (dash !== null) shape.lineDash = dashStyle(dash);
          const arrow = numProp(opts, PROP.lineEndArrow);
          if (arrow !== null && arrow > 1) shape.lineArrowEnd = true;
        } else if (r.type === ES.ClientData) {
          walk(r.children, (d) => {
            if (d.type === RT.OEPlaceholderAtom && d.len >= 2) shape.phType = readU16(bytes, d.start);
            else if (d.type === RT.OutlineTextRefAtom && d.len >= 4) shape.stIndex = readI32(bytes, d.start);
          });
        } else if (r.type >= ES.BlipEmf && r.type <= ES.BlipTiff) {
          blipCursor++;
          const uid = uidKey(bytes, r.start + 8); // blip body begins with its uid
          const known = pictures.byUid.get(uid);
          const embedded = findImageSignature(bytes, r.start + 16, r.start + 8 + r.len);
          const asset = known ?? (embedded ? sniffImage(embedded, "blip") : null);
          // a shape can carry a small preview copy while the full image lives in
          // the Pictures stream — keep whichever copy has more bytes
          if (asset && (!shape.image || asset.bytes.length > shape.image.bytes.length)) shape.image = asset;
          if (!shape.image && pictures.ordered.length)
            shape.image = pictures.ordered[(blipCursor - 1) % pictures.ordered.length];
        }
      });

      const ca = childAnchor[0];
      const an = anchorRaw[0];
      // a shape can carry only a truncated preview copy of its picture (fast
      // saves do this); the full image then lives in the blip store, so swap in
      // the first store entry we can actually read the dimensions of
      if (shape.image && shape.image.width === 0 && pictures.ordered.length) {
        const usable = pictures.ordered.filter((p) => p.bytes.length >= shape.image!.bytes.length);
        const full = usable[storeCursor++ % usable.length];
        if (full) shape.image = full;
      }
      if (!shape.rect && shape.geo && shape.geo.x2 > shape.geo.x1 && shape.geo.y2 > shape.geo.y1) {
        // geometry props are SHAP (1/576 inch)
        shape.rect = {
          x: shapToPt(shape.geo.x1),
          y: shapToPt(shape.geo.y1),
          w: Math.max(0, shapToPt(shape.geo.x2 - shape.geo.x1)),
          h: Math.max(0, shapToPt(shape.geo.y2 - shape.geo.y1)),
        };
      } else if (ca && ca.x2 > ca.x1 && ca.y2 > ca.y1) {
        shape.rect = {
          x: emuToPt(ca.x1),
          y: emuToPt(ca.y1),
          w: emuToPt(ca.x2 - ca.x1),
          h: emuToPt(ca.y2 - ca.y1),
        };
      } else if (an && (an.x2 > an.x1 || an.y2 > an.y1)) {
        shape.rect = {
          x: unit(an.x1),
          y: unit(an.y1),
          w: Math.max(0, unit(an.x2 - an.x1)),
          h: Math.max(0, unit(an.y2 - an.y1)),
        };
      }
      shapes.push(shape);
    }
  }
  return shapes;
}

/* ================================================================= main */

export function debugTexts(bytes: Uint8Array): string[] {
  const cfb = new CompoundFile(bytes);
  const doc = cfb.read("PowerPoint Document");
  if (!doc) return ["no ppt stream"];
  const records = parseRecords(doc, 0, doc.length);
  const dirs = findAll(records, RT.SlideListWithText);
  const out: string[] = ["slwt instances: " + dirs.map((d) => d.instance).join(",")];
  const slideDir = dirs.find((d) => d.instance === 0);
  out.push("slides-with-text children: " + (slideDir ? slideDir.children.map((c) => c.type).join(",") : "none"));
  const blocks = slideTextBlocks(records, doc);
  blocks.forEach((b, i) =>
    out.push(`slide ${i}: ` + b.map((x) => `[type=${x.type} len=${x.text.length}] ${JSON.stringify(x.text.slice(0, 60))}`).join(" ")),
  );
  return out;
}

export function debugPictures(bytes: Uint8Array): string[] {
  const cfb = new CompoundFile(bytes);
  const raw = cfb.read("Pictures");
  if (!raw) return ["no Pictures stream, entries: " + cfb.entries.map((e) => e.id).join(",")];
  const out: string[] = ["pictures bytes " + raw.length];
  const recs = parseRecords(raw, 0, raw.length);
  const dump = (rs: Rec[], d: number) => {
    for (const r of rs) {
      out.push("  ".repeat(d) + `t=${r.type} inst=${r.instance} ver=${r.ver} len=${r.len}`);
      if (d < 2) dump(r.children, d + 1);
    }
  };
  dump(recs, 0);
  // first BSE payload hexdump
  const bse: Rec[] = [];
  walk(recs, (r) => void (r.type === ES.BSE && bse.push(r)));
  out.push("bse count " + bse.length);
  if (bse[0]) {
    const p = bse[0].start;
    out.push("bse0 payload hex " + Array.from(raw.slice(p, p + 64)).map((x) => x.toString(16).padStart(2, "0")).join(" "));
    out.push("bse0 len " + bse[0].len);
  }
  return out;
}


export function debugLegacy(bytes: Uint8Array): string[] {
  const cfb = new CompoundFile(bytes);
  const out: string[] = ["streams: " + cfb.entries.map((e) => `${e.id}(${e.size})`).join(", ")];
  const doc = cfb.read("PowerPoint Document");
  if (!doc) return out;
  const records = parseRecords(doc, 0, doc.length);
  const schemes = findAll(records, RT.ColorSchemeAtom);
  const palette = schemes.length ? paletteFromScheme(schemes[schemes.length - 1], doc) : [];
  out.push("palette " + palette.map((c) => cssHex(c)).join(" "));
  const pics = readPictures(cfb);
  out.push("pictures " + pics.ordered.length + " byUid " + pics.byUid.size);
  const slideRecs = findAll(records, RT.Slide);
  out.push("slideRecs " + slideRecs.length);
  let wPt = 720,
    hPt = 540;
  const atoms = findAll(records, RT.DocumentAtom);
  if (atoms.length) {
    wPt = shapToPt(readI32(doc, atoms[0].start));
    hPt = shapToPt(readI32(doc, atoms[0].start + 4));
  }
  const unit = pickUnit(doc, slideRecs, wPt, hPt);
  const roots: Rec[] = [];
  for (const s of slideRecs) {
    for (const d of findAll(s.children, RT.PPDrawingGroup)) roots.push(d);
    for (const d of findAll(s.children, RT.PPDrawing)) roots.push(d);
  }
  out.push("escherRoots " + roots.length);
  const shapes = collectEscher(roots, doc, palette, pics, unit);
  out.push(
    "shapes " +
      shapes.length +
      " withRect " +
      shapes.filter((x) => x.rect).length +
      " withText " +
      shapes.filter((x) => x.text).length +
      " withImage " +
      shapes.filter((x) => x.image).length +
      " group " +
      shapes.filter((x) => x.isGroup).length +
      " hidden " +
      shapes.filter((x) => x.hidden).length,
  );
  let spgr = 0;
  for (const r of roots) walk([r], (x) => void (x.type === ES.SpContainer && spgr++));
  out.push("spContainers " + spgr);
  const blocks = slideTextBlocks(records, doc);
  out.push("textSlides " + blocks.length + " blocks0 " + (blocks[0]?.length ?? 0));
  return out;
}

function cssHex(c: RGBA): string {
  const h = (v: number) => v.toString(16).padStart(2, "0");
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

export function debugRecords(bytes: Uint8Array): string[] {
  const cf = new CompoundFile(bytes);
  const out: string[] = ["streams: " + cf.entries.map((e) => `${e.id}:${e.size}`).join(", ")];
  const ppd = cf.read("PowerPoint Document");
  if (!ppd) return out;
  out.push("ppd bytes " + ppd.length);
  const recs = parseRecords(ppd, 0, ppd.length);
  const dump = (rs: Rec[], d: number) => {
    for (const r of rs) {
      out.push("  ".repeat(d) + `t=${r.type} inst=${r.instance} ver=${r.ver} len=${r.len}`);
      if (d < 6) dump(r.children, d + 1);
    }
  };
  dump(recs, 0);
  return out;
}

export async function loadPpt(bytes: ArrayBuffer | Uint8Array): Promise<PptDeck> {
  const buf = bytes instanceof Uint8Array ? (bytes.slice().buffer as ArrayBuffer) : bytes;
  const cfb = new CompoundFile(buf);
  const doc = cfb.read("PowerPoint Document");
  if (!doc || doc.length < 32) throw new Error("This .ppt file has no readable PowerPoint Document stream.");

  const records = parseRecords(doc, 0, doc.length);
  const warnings: string[] = [];
  let skipped = 0;

  /* --------------------------------------------------------- slide size */
  let wPt = 720;
  let hPt = 540;
  const docAtoms = findAll(records, RT.DocumentAtom);
  if (docAtoms.length) {
    const x = readI32(doc, docAtoms[0].start);
    const y = readI32(doc, docAtoms[0].start + 4);
    if (x > 64 && y > 64 && x < 4_000_000 && y < 4_000_000) {
      // stored in SHAP (1/576 inch)
      wPt = shapToPt(x);
      hPt = shapToPt(y);
    } else if (x > 100000 && y > 100000) {
      wPt = emuToPt(x);
      hPt = emuToPt(y);
    }
  }

  /* ------------------------------------------------------ palette, text */
  const schemes = findAll(records, RT.ColorSchemeAtom);
  const palette = schemes.length ? paletteFromScheme(schemes[schemes.length - 1], doc) : [WHITE, BLACK];
  const blocks = slideTextBlocks(records, doc);
  const pictures = readPictures(cfb);

  /* ------------------------------------------------- anchor unit guesswork */
  const slideRecs = findAll(records, RT.Slide);
  const unit: UnitFn = pickUnit(doc, slideRecs, wPt, hPt);

  const escherRoots: Rec[] = [];
  for (const s of slideRecs) {
    for (const d of findAll(s.children, RT.PPDrawingGroup)) escherRoots.push(d);
    for (const d of findAll(s.children, RT.PPDrawing)) escherRoots.push(d);
  }
  const escher = collectEscher(escherRoots, doc, palette, pictures, unit);

  /* Split the flat Escher shape list per slide: each slide's drawing group is
     one root, so group by root occurrence order. */
  const perSlideShapes: LegacyShape[][] = [];
  let idx = 0;
  for (const root of escherRoots) {
    let count = 0;
    walk([root], (r) => {
      if (r.type === ES.SpContainer) count++;
    });
    perSlideShapes.push(escher.slice(idx, idx + count));
    idx += count;
  }

  const slideCount = Math.max(slideRecs.length, perSlideShapes.length);
  // fast saves leave stale rtSlidePersistAtoms behind: pair by document order and
  // never invent more slides than the record stream actually has
  if (slideCount && blocks.length > slideCount) blocks.length = slideCount;
  const slides: PptSlide[] = [];
  for (let i = 0; i < slideCount; i++) {
    const shapeSet = perSlideShapes[i] ?? [];
    const textSet = blocks[i] ?? [];
    const shapes: Shape[] = [];

    const claimed = new Set<number>();
    for (const ls of shapeSet) {
      if (ls.isGroup && !ls.rect && !ls.text) continue; // the slide-level group shape
      const built = buildShape(ls, textSet, wPt, hPt, palette, i, claimed);
      if (built) shapes.push(built);
      else skipped++;
    }

    // Fast-saved decks routinely lose their placeholder shapes; the outline text
    // is still authoritative, so print whatever no shape took.
    const orphan: SlideText[] = [];
    textSet.forEach((b, bi) => {
      if (!claimed.has(bi)) orphan.push(b);
    });
    for (const sh of placeOutline(orphan, wPt, hPt, palette)) shapes.push(sh);

    if (!shapes.length && textSet.length) shapes.push(...reconstruct(textSet, wPt, hPt, palette));
    if (!shapes.length) skipped++;

    let title = "";
    for (const s of shapes) {
      if (s.kind !== "path" || !s.text) continue;
      const t = s.text.paras.map((p) => p.runs.map((r) => r.text).join("")).join(" ").trim();
      if (t && !title) title = t;
    }
    slides.push({
      index: i,
      shapes,
      bg: { kind: "solid", color: palette[SCHEME.background1] ?? WHITE },
      title,
    });
  }

  if (!slides.length) throw new Error("No slides could be read from this .ppt file.");

  warnings.push(
    pictures.ordered.length === 0 && escher.length === 0
      ? "This .ppt exposes very little structure — the output is rebuilt from its text outline."
      : "Legacy .ppt is rebuilt from the binary record stream: slide size, shape boxes, colours, text and pictures are preserved, but fine typography (embedded fonts, WordArt, animations) cannot be reproduced in a browser.",
  );

  return {
    wPt,
    hPt,
    slides,
    source: "ppt",
    reconstructed: true,
    skipped,
    warnings,
  };
}

/**
 * Escher client anchors are documented in SHAP (1/576 inch) but some writers
 * emit EMU. Pick whichever scale keeps the shapes inside the slide.
 */
function pickUnit(bytes: Uint8Array, slideRecs: Rec[], wPt: number, hPt: number): UnitFn {
  let maxSeen = 0;
  for (const s of slideRecs) {
    walk([s], (r) => {
      if (r.type === ES.ClientAnchor && r.len >= 8) {
        maxSeen = Math.max(maxSeen, Math.abs(readI16(bytes, r.start + 6)), Math.abs(readI16(bytes, r.start + 8)));
      }
    });
  }
  if (maxSeen === 0) return shapToPt;
  // SHAP: a 10in slide ends near 5760; EMU would be ~9,144,000
  if (maxSeen <= Math.max(wPt, hPt) * 12) return shapToPt;
  return emuToPt;
}

function buildShape(
  ls: LegacyShape,
  blocks: SlideText[],
  wPt: number,
  hPt: number,
  palette: RGBA[],
  slideIndex: number,
  consumed?: Set<number>,
): Shape | null {
  void slideIndex;
  let rect = ls.rect;

  // Text lives either in the shape's own Escher textbox or, for placeholders, in the
  // slide's outline where rtOutlineTextRefAtom points at it by index.
  let text = ls.text.trim();
  let blockType = -1;
  if (!text && ls.stIndex >= 0 && ls.stIndex < blocks.length) {
    text = blocks[ls.stIndex].text.trim();
    blockType = blocks[ls.stIndex].type;
    consumed?.add(ls.stIndex);
  }
  if (!text && rect && rect.w > wPt * 0.5 && rect.h > hPt * 0.5 && blocks.length === 1) text = blocks[0].text.trim();
  // A placeholder without an anchor still has text worth printing: give it the
  // box PowerPoint uses for that slot.
  if (!rect && text) rect = placeholderBox(ls.phType, blockType, wPt, hPt);
  if (!text && !rect) return null;

  if (ls.image) {
    const r = rect ?? { x: 0, y: 0, w: wPt, h: hPt };
    return {
      kind: "image",
      xf: box(r, ls.rotation),
      image: ls.image,
      crop: { l: 0, t: 0, r: 0, b: 0 },
      fill: { kind: "image", image: ls.image },
      line: defaultLine(false),
    };
  }

  if (!text) {
    if (!ls.fillColorSet && !ls.lineColor) return null; // decorative empty shape
    return {
      kind: "path",
      xf: box(rect!, ls.rotation),
      geom: SHAPE_GEOM[ls.shapeType] ?? { type: "rect" },
      fill: ls.fill,
      line: ls.lineColor
        ? { visible: true, widthPt: ls.lineWidthPt, fill: { kind: "solid", color: ls.lineColor } }
        : defaultLine(false),
    };
  }

  const titleish =
    blockType === 0 || blockType === 6 || ls.phType === 0 || ls.phType === 5 || ls.phType === 6
      ? true
      : !rect || (rect.y < hPt * 0.35 && rect.h < hPt * 0.35);
  const body = textBody(text, ls, titleish, palette);
  const r = rect ?? { x: wPt * 0.06, y: hPt * 0.06, w: wPt * 0.88, h: hPt * 0.5 };
  return {
    kind: "path",
    xf: box(r, ls.rotation),
    geom: SHAPE_GEOM[ls.shapeType] ?? { type: "rect" },
    fill: ls.fill,
    line: ls.lineColor
      ? { visible: true, widthPt: ls.lineWidthPt, fill: { kind: "solid", color: ls.lineColor } }
      : defaultLine(false),
    text: body,
  };
}

/**
 * Lay outline text that no shape claimed over the slide. Titles keep PowerPoint's
 * title slot; the rest share the body area as stacked bands sized by line count,
 * otherwise every block would land in the same box and print on top of itself.
 */
function placeOutline(blocks: SlideText[], wPt: number, hPt: number, palette: RGBA[]): Shape[] {
  if (!blocks.length) return [];
  const out: Shape[] = [];
  const titles = blocks.filter((b) => b.type === 0 || b.type === 6);
  const bodies = blocks.filter((b) => b.type !== 0 && b.type !== 6);

  const add = (r: { x: number; y: number; w: number; h: number }, b: SlideText, titleish: boolean) => {
    out.push({
      kind: "path",
      xf: box(r, 0),
      geom: { type: "rect" },
      fill: { kind: "none" },
      line: defaultLine(false),
      text: textBody(b.text, { anchor: "t", wrap: true, rect: r } as unknown as LegacyShape, titleish, palette),
    });
  };

  if (titles.length === 1) add(placeholderBox(-1, 0, wPt, hPt), titles[0], true);
  else titles.forEach((b) => add(placeholderBox(-1, b.type, wPt, hPt), b, true));

  if (!bodies.length) return out;
  if (bodies.length === 1) {
    add(placeholderBox(-1, bodies[0].type, wPt, hPt), bodies[0], false);
    return out;
  }
  const lines = bodies.map((b) => Math.max(1, b.text.split("\n").length));
  const total = lines.reduce((a, c) => a + c, 0);
  const top = titles.length ? hPt * 0.32 : hPt * 0.08;
  const area = hPt * 0.9 - top;
  let y = top;
  bodies.forEach((b, i) => {
    const h = Math.max(hPt * 0.06, (lines[i] / total) * area);
    add({ x: wPt * 0.07, y, w: wPt * 0.86, h: h - hPt * 0.015 }, b, false);
    y += h;
  });
  return out;
}

/** PowerPoint's own boxes for the common placeholder slots, in slide fractions */
function placeholderBox(phType: number, blockType: number, wPt: number, hPt: number) {
  const title = blockType === 0 || blockType === 6 || phType === 0 || phType === 5 || phType === 6;
  if (title) return { x: wPt * 0.08, y: hPt * 0.04, w: wPt * 0.84, h: hPt * 0.25 };
  if (blockType === 2 || phType === 2) return { x: wPt * 0.35, y: hPt * 0.9, w: wPt * 0.3, h: hPt * 0.07 };
  // 7 / 8 are the half- and quarter-sized body slots
  if (blockType === 7 || phType === 7)
    return { x: wPt * 0.08, y: hPt * 0.32, w: wPt * 0.42, h: hPt * 0.6 };
  if (blockType === 8 || phType === 8)
    return { x: wPt * 0.52, y: hPt * 0.32, w: wPt * 0.42, h: hPt * 0.6 };
  return { x: wPt * 0.08, y: hPt * 0.32, w: wPt * 0.84, h: hPt * 0.6 };
}

function box(r: { x: number; y: number; w: number; h: number }, rot: number): XForm {
  return { x: r.x, y: r.y, w: Math.max(1, r.w), h: Math.max(1, r.h), rot, flipH: false, flipV: false };
}

/**
 * Text styling for reconstructed slides: PowerPoint 97 decks rarely expose a
 * usable per-run style chain, so sizes come from the shape kind + the slide
 * size (titles scale with the page) which keeps the result readable.
 */
function textBody(raw: string, ls: LegacyShape, titleish: boolean, palette: RGBA[]): TextBody {
  const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
  const boxH = Math.max(24, ls.rect?.h ?? 100);
  const fit = Math.max(0.55, Math.min(1, (boxH * 0.92) / (lines.length * 34)));
  const titleSize = Math.round(Math.min(40, Math.max(20, (ls.rect?.h ?? 80) * 0.55)) * 2) / 2;
  const bodySize = Math.round(Math.min(24, Math.max(11, (34 * fit) / 1.2)) * 2) / 2;
  const ink = palette[SCHEME.titleText] ?? palette[SCHEME.text1] ?? BLACK;
  const paras: TextParagraph[] = lines.map((line, i) => {
    const leading = /^\s*[-•*\u2022]/.test(line);
    const size = titleish && i === 0 ? titleSize : bodySize;
    const run: TextRun = {
      text: line.replace(/^\s*[-•*\u2022]\s*/, ""),
      sizePt: size,
      bold: titleish && i === 0,
      italic: false,
      underline: false,
      strike: false,
      color: ink,
      font: "sans-serif",
      spacingPt: 0,
      baseline: 0,
    };
    return {
      runs: [run],
      align: titleish && i === 0 ? "ctr" : "l",
      level: 0,
      marL: leading ? 20 : 0,
      indent: leading ? -18 : 0,
      spaceBefore: 0,
      spaceAfter: titleish && i === 0 ? 6 : 4,
      bullet: leading ? { kind: "char", char: "•" } : undefined,
      defColor: ink,
      defSize: size,
    };
  });
  return {
    paras,
    anchor: ls.anchor,
    ins: { l: 7.2, r: 7.2, t: 3.6, b: 3.6 },
    wrap: ls.wrap,
    normAutofit: true,
    fontScale: 1,
    lnSpcReduction: 0,
  };
}

/** last resort: lay the outline text out on a plain page */
function reconstruct(blocks: SlideText[], wPt: number, hPt: number, palette: RGBA[]): Shape[] {
  const out: Shape[] = [];
  const ink = palette[SCHEME.text1] ?? BLACK;
  const titles = blocks.filter((b) => b.type === 0 || b.type === 1 || b.type === 6);
  const rest = blocks.filter((b) => !titles.includes(b));
  const mk = (text: string, x: number, y: number, w: number, h: number, size: number, bold: boolean, align: "l" | "ctr") => {
    const paras: TextParagraph[] = text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const run: TextRun = {
          text: line,
          sizePt: size,
          bold,
          italic: false,
          underline: false,
          strike: false,
          color: ink,
          font: "sans-serif",
          spacingPt: 0,
          baseline: 0,
        };
        return {
          runs: [run],
          align,
          level: 0,
          marL: 0,
          indent: 0,
          spaceBefore: 0,
          spaceAfter: size * 0.3,
          defColor: ink,
          defSize: size,
        };
      });
    if (!paras.length) return;
    out.push({
      kind: "path",
      xf: { x, y, w, h, rot: 0, flipH: false, flipV: false },
      geom: { type: "rect" },
      fill: { kind: "none" },
      line: defaultLine(false),
      text: {
        paras,
        anchor: "t",
        ins: { l: 0, r: 0, t: 0, b: 0 },
        wrap: true,
        normAutofit: true,
        fontScale: 1,
        lnSpcReduction: 0,
      },
    });
  };
  if (titles.length) mk(titles.map((t) => t.text).join("\n"), wPt * 0.06, hPt * 0.07, wPt * 0.88, hPt * 0.24, Math.round(hPt * 0.075), true, "ctr");
  if (rest.length) mk(rest.map((t) => t.text).join("\n"), wPt * 0.09, hPt * (titles.length ? 0.36 : 0.12), wPt * 0.82, hPt * (titles.length ? 0.56 : 0.76), Math.round(hPt * 0.042), false, "l");
  if (!out.length) mk(blocks.map((b) => b.text).join("\n"), wPt * 0.09, hPt * 0.12, wPt * 0.82, hPt * 0.76, Math.round(hPt * 0.042), false, "l");
  return out;
}
