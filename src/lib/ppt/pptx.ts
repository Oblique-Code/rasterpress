/**
 * .pptx (Office Open XML) reader.
 *
 * A .pptx package is a zip of XML parts. We read the presentation part (slide
 * size + slide order), each slide's theme/master/layout chain — because colours,
 * fonts and placeholder geometry are inherited from those — and translate the
 * shape tree into the neutral `PptDeck` model used by the renderer.
 */

import JSZip from "jszip";
import {
  attr,
  attrBool,
  attrNum,
  childNodes,
  kid,
  kids,
  localOf,
  parseXml,
  text,
} from "./xml";
import {
  BLACK,
  WHITE,
  defaultLine,
  emuToPt,
  type AlignH,
  type BulletSpec,
  type Fill,
  type Geom,
  type GradientStop,
  type ImageAsset,
  type LineStyle,
  type PptDeck,
  type PptSlide,
  type RGBA,
  type Shape,
  type TableCell,
  type TextBody,
  type TextParagraph,
  type XForm,
} from "./types";

/* ================================================================ colours */

export type ThemeColors = Record<string, RGBA>;

const DEFAULT_CLR_MAP: Record<string, string> = {
  bg1: "lt1",
  tx1: "dk1",
  bg2: "lt2",
  tx2: "dk2",
  accent1: "accent1",
  accent2: "accent2",
  accent3: "accent3",
  accent4: "accent4",
  accent5: "accent5",
  accent6: "accent6",
  hlink: "hlink",
  folHlink: "folHlink",
  dk1: "dk1",
  lt1: "lt1",
  dk2: "dk2",
  lt2: "lt2",
  phClr: "accent1",
};

export function hexColor(v: string | null | undefined): RGBA | null {
  if (!v) return null;
  const s = v.trim().replace(/^#/, "");
  if (/^[0-9a-fA-F]{6}$/.test(s))
    return {
      r: parseInt(s.slice(0, 2), 16),
      g: parseInt(s.slice(2, 4), 16),
      b: parseInt(s.slice(4, 6), 16),
      a: 1,
    };
  if (/^[0-9a-fA-F]{3}$/.test(s))
    return {
      r: parseInt(s[0] + s[0], 16),
      g: parseInt(s[1] + s[1], 16),
      b: parseInt(s[2] + s[2], 16),
      a: 1,
    };
  return null;
}

export function rgbaToCss(c: RGBA): string {
  return `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${c.a})`;
}

function rgbToHsl({ r, g, b }: RGBA): [number, number, number] {
  const rr = r / 255,
    gg = g / 255,
    bb = b / 255;
  const max = Math.max(rr, gg, bb),
    min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  let h = 0,
    s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rr) h = (gg - bb) / d + (gg < bb ? 6 : 0);
    else if (max === gg) h = (bb - rr) / d + 2;
    else h = (rr - gg) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) {
    const v = Math.round(Math.max(0, Math.min(1, l)) * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const conv = (t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [
    Math.round(conv(h + 1 / 3) * 255),
    Math.round(conv(h) * 255),
    Math.round(conv(h - 1 / 3) * 255),
  ];
}

const clamp255 = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** ECMA-376 colour transforms, applied in document order. */
function applyTransforms(c: RGBA, clrEl: Element): RGBA {
  let out = { ...c };
  for (const t of kids(clrEl)) {
    const name = localOf(t);
    const pct = attrNum(t, "val", 100000) / 100000;
    let hsl: [number, number, number];
    switch (name) {
      case "alpha":
        out = { ...out, a: clamp01(pct) };
        break;
      case "alphaOff":
        out = { ...out, a: clamp01(out.a + pct) };
        break;
      case "hue":
        hsl = rgbToHsl(out);
        out = { ...out, ...wrapRgb(hslToRgb((((hsl[0] + pct) % 1) + 1) % 1, hsl[1], hsl[2])) };
        break;
      case "satMod":
      case "sat":
        hsl = rgbToHsl(out);
        out = { ...out, ...wrapRgb(hslToRgb(hsl[0], clamp01(hsl[1] * pct), hsl[2])) };
        break;
      case "satOff":
        hsl = rgbToHsl(out);
        out = { ...out, ...wrapRgb(hslToRgb(hsl[0], clamp01(hsl[1] + pct), hsl[2])) };
        break;
      case "shade":
      case "lumMod":
        hsl = rgbToHsl(out);
        out = { ...out, ...wrapRgb(hslToRgb(hsl[0], hsl[1], clamp01(hsl[2] * pct))) };
        break;
      case "tint":
        hsl = rgbToHsl(out);
        out = { ...out, ...wrapRgb(hslToRgb(hsl[0], hsl[1], clamp01(hsl[2] + (1 - hsl[2]) * pct))) };
        break;
      case "lumOff":
        hsl = rgbToHsl(out);
        out = { ...out, ...wrapRgb(hslToRgb(hsl[0], hsl[1], clamp01(hsl[2] + pct))) };
        break;
      case "lum":
        hsl = rgbToHsl(out);
        out = { ...out, ...wrapRgb(hslToRgb(hsl[0], hsl[1], clamp01(pct))) };
        break;
      case "inv":
        out = { r: 255 - out.r, g: 255 - out.g, b: 255 - out.b, a: out.a };
        break;
      default:
        break;
    }
  }
  return { r: clamp255(out.r), g: clamp255(out.g), b: clamp255(out.b), a: clamp01(out.a) };
}

const wrapRgb = (rgb: [number, number, number]) => ({ r: rgb[0], g: rgb[1], b: rgb[2] });

/** how a `phClr` placeholder colour should be resolved in this context */
interface ColorCtx {
  theme: ThemeColors;
  clrMap: Record<string, string>;
  /** colour substituted for `phClr` (from a style ref), if any */
  ph?: RGBA | null;
}

/** resolve a colour element: srgbClr / schemeClr / sysClr (with transforms) */
function colorFromClr(el: Element | null, ctx: ColorCtx): RGBA | null {
  if (!el) return null;
  const tag = localOf(el);
  let base: RGBA | null = null;
  if (tag === "srgbClr") base = hexColor(attr(el, "val"));
  else if (tag === "sysClr")
    base =
      hexColor(attr(el, "lastClr")) ??
      (attr(el, "val") === "window" || attr(el, "val") === "background" ? WHITE : BLACK);
  else if (tag === "schemeClr") {
    const token = attr(el, "val") || "tx1";
    if (token === "phClr") return ctx.ph ?? ctx.theme.accent1 ?? null;
    const schemeName = ctx.clrMap[token] ?? DEFAULT_CLR_MAP[token] ?? token;
    base = ctx.theme[schemeName] ?? null;
  } else if (tag === "prstClr") {
    base = hexColor(attr(el, "val"));
  }
  if (!base) return null;
  return applyTransforms(base, el);
}

/** resolve the first colour element inside a container (`solidFill`, `buClr`…) */
function colorFromContainer(el: Element | null, ctx: ColorCtx): RGBA | null {
  if (!el) return null;
  for (const c of kids(el)) {
    if (localOf(c) === "noFill") return null;
    const col = colorFromClr(c, ctx);
    if (col) return col;
  }
  return colorFromClr(el, ctx);
}

/* ============================================================= package io */

interface Rel {
  type: string;
  target: string;
  external: boolean;
}

function parseRels(xml: string | null): Record<string, Rel> {
  const out: Record<string, Rel> = {};
  if (!xml) return out;
  let doc: Document;
  try {
    doc = parseXml(xml);
  } catch {
    return out;
  }
  for (const r of kids(doc.documentElement, "Relationship")) {
    const id = r.getAttribute("Id") ?? attr(r, "Id");
    if (!id) continue;
    out[id] = {
      type: attr(r, "Type") || "",
      target: attr(r, "Target") || "",
      external: attr(r, "TargetMode") === "External",
    };
  }
  return out;
}

function relByType(rels: Record<string, Rel>, suffix: string): Rel | null {
  for (const id of Object.keys(rels)) if (rels[id].type.endsWith(suffix)) return rels[id];
  return null;
}

function resolveTarget(basePart: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const stack = basePart.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") stack.pop();
    else if (seg !== "." && seg !== "") stack.push(seg);
  }
  return stack.join("/");
}

function siblingRels(path: string): string {
  const i = path.lastIndexOf("/");
  return `${path.slice(0, i)}/_rels/${path.slice(i + 1)}.rels`;
}

class Package {
  private imgCache = new Map<string, ImageAsset | null>();

  constructor(
    readonly zip: JSZip,
    private texts = new Map<string, Promise<string | null>>(),
  ) {}

  async text(path: string | null): Promise<string | null> {
    if (!path) return null;
    if (!this.texts.has(path)) {
      const f = this.zip.file(path);
      this.texts.set(path, f ? f.async("string") : Promise.resolve(null));
    }
    return this.texts.get(path)!;
  }

  async xml(path: string | null): Promise<Element | null> {
    const raw = await this.text(path);
    if (!raw) return null;
    try {
      return parseXml(raw).documentElement;
    } catch {
      return null;
    }
  }

  async rels(path: string): Promise<Record<string, Rel>> {
    return parseRels(await this.text(siblingRels(path)));
  }

  async image(path: string): Promise<ImageAsset | null> {
    if (this.imgCache.has(path)) return this.imgCache.get(path)!;
    const f = this.zip.file(path);
    if (!f) {
      this.imgCache.set(path, null);
      return null;
    }
    const bytes = await f.async("uint8array");
    const asset = sniffImage(bytes, path);
    this.imgCache.set(path, asset);
    return asset;
  }

  async imageByRid(rels: Record<string, Rel>, basePart: string, rid: string | null): Promise<ImageAsset | null> {
    if (!rid) return null;
    const rel = rels[rid];
    if (!rel || rel.external) return null;
    return this.image(resolveTarget(basePart, rel.target));
  }
}

export function sniffImage(bytes: Uint8Array, path: string): ImageAsset | null {
  if (bytes.length < 12) return null;
  const at = (i: number) => bytes[i];
  let mime = "";
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) mime = "image/png";
  else if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) mime = "image/jpeg";
  else if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) mime = "image/gif";
  else if (at(0) === 0x42 && at(1) === 0x4d) mime = "image/bmp";
  else if (at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) mime = "image/webp";
  else if (path.toLowerCase().endsWith(".webp")) mime = "image/webp";
  if (!mime) return null;
  const dim = imageDims(bytes, mime);
  return { bytes, mime, width: dim?.w ?? 0, height: dim?.h ?? 0 };
}

/** read intrinsic size from the header so layout works before decoding */
function imageDims(bytes: Uint8Array, mime: string): { w: number; h: number } | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (mime === "image/png" && bytes.length > 24) return { w: dv.getUint32(16), h: dv.getUint32(20) };
    if (mime === "image/jpeg") {
      const sof = (i: number) => {
        const marker = bytes[i + 1];
        return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      };
      // walk the marker chain; PowerPoint and Photoshop exports routinely carry
      // APP segments whose declared length is wrong, which would make the jump
      // skip straight over the frame header, so resync byte-wise when it does
      let i = 2;
      while (i + 9 < bytes.length) {
        if (bytes[i] !== 0xff || bytes[i + 1] === 0x00 || bytes[i + 1] === 0xff) {
          i++;
          continue;
        }
        if (sof(i)) {
          const h = dv.getUint16(i + 5);
          const w = dv.getUint16(i + 7);
          if (w > 0 && h > 0 && w <= 65535 && h <= 65535) return { w, h };
        }
        const size = bytes[i + 1] >= 0xd0 && bytes[i + 1] <= 0xd9 ? 0 : dv.getUint16(i + 2);
        if (size >= 2 && i + 2 + size <= bytes.length) i += 2 + size;
        else i++;
      }
    }
    if (mime === "image/gif") return { w: dv.getUint16(6), h: dv.getUint16(8) };
    if (mime === "image/bmp") return { w: dv.getInt32(18, true), h: Math.abs(dv.getInt32(22, true)) };
    if (mime === "image/webp" && bytes.length > 30) {
      if (at0(bytes, 12, "VP8X")) return { w: 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16)), h: 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16)) };
      if (at0(bytes, 12, "VP8L")) return { w: 1 + (((bytes[21] & 0x3f) << 8) | bytes[20]), h: 1 + (((bytes[23] & 0xf) << 10) | (bytes[22] << 2) | ((bytes[21] & 0xc0) >> 6)) };
      if (at0(bytes, 12, "VP8 "))
        return { w: dv.getUint16(26, true) & 0x3fff, h: dv.getUint16(28, true) & 0x3fff };
    }
  } catch {
    /* fall through */
  }
  return null;
}

function at0(bytes: Uint8Array, off: number, tag: string): boolean {
  for (let i = 0; i < 4; i++) if (bytes[off + i] !== tag.charCodeAt(i)) return false;
  return true;
}

/* ================================================================ fonts */

const FONT_MAP: Record<string, string> = {
  calibri: "'Carlito','Calibri',sans-serif",
  "calibri light": "'Carlito','Calibri Light','Calibri',sans-serif",
  arial: "'Liberation Sans',Arial,Helvetica,sans-serif",
  "arial narrow": "'Liberation Sans Narrow','Arial Narrow',Arial,sans-serif",
  "arial black": "'Arial Black','Liberation Sans',Arial,sans-serif",
  "times new roman": "'Liberation Serif','Times New Roman',serif",
  cambria: "'Caladea','Cambria',Georgia,serif",
  "cambria math": "'Caladea','Cambria Math',Georgia,serif",
  carlito: "'Carlito','Calibri',sans-serif",
  caladea: "'Caladea','Cambria',serif",
  georgia: "Georgia,serif",
  verdana: "Verdana,Geneva,sans-serif",
  tahoma: "Tahoma,Verdana,sans-serif",
  "segoe ui": "'Segoe UI',Tahoma,sans-serif",
  "segoe ui light": "'Segoe UI Light','Segoe UI',sans-serif",
  "segoe ui semibold": "'Segoe UI Semibold','Segoe UI',sans-serif",
  "segoe ui symbol": "'Segoe UI',sans-serif",
  consolas: "Consolas,'DejaVu Sans Mono',monospace",
  "courier new": "'DejaVu Sans Mono','Courier New',monospace",
  "comic sans ms": "'Comic Sans MS','Comic Neue',cursive",
  impact: "Impact,'DejaVu Sans',sans-serif",
  "trebuchet ms": "'Trebuchet MS','DejaVu Sans',sans-serif",
  helvetica: "Helvetica,Arial,sans-serif",
  lucida: "'Lucida Sans Unicode','Lucida Grande',sans-serif",
  "garamond": "Garamond,'EB Garamond',serif",
};

export function mapFont(name?: string | null): string {
  if (!name) return "sans-serif";
  const clean = name.replace(/["',;]/g, "").trim();
  const key = clean.toLowerCase();
  if (FONT_MAP[key]) return FONT_MAP[key];
  const stripped = key
    .replace(/\b(light|semibold|bold|italic|regular|thin|black|medium|condensed|extralight|semilight)\b/g, "")
    .trim();
  if (FONT_MAP[stripped]) return FONT_MAP[stripped];
  const generic = /serif|georgia|garamond|palatino|book|times|minion|caslon|constantia|cambria|minion/.test(key)
    ? "serif"
    : /mono|consol|courier|menlo|code|inconsolata/.test(key)
      ? "monospace"
      : "sans-serif";
  return `'${clean}',${generic}`;
}

/* ============================================================== geometry */

const PT_SPACE = 100000;

function xfrmOf(el: Element | null): XForm | null {
  const xf = el ? kid(el, "xfrm") : null;
  if (!xf) return null;
  const off = kid(xf, "off");
  const ext = kid(xf, "ext");
  const chOff = kid(xf, "chOff");
  const chExt = kid(xf, "chExt");
  if (!off && !chOff) return null;
  return {
    x: emuToPt(attrNum(off, "x", 0)),
    y: emuToPt(attrNum(off, "y", 0)),
    w: emuToPt(attrNum(ext, "cx", 0)),
    h: emuToPt(attrNum(ext, "cy", 0)),
    rot: attrNum(xf, "rot", 0) / 60000,
    flipH: attrBool(xf, "flipH"),
    flipV: attrBool(xf, "flipV"),
    chOff: chOff ? { x: emuToPt(attrNum(chOff, "x", 0)), y: emuToPt(attrNum(chOff, "y", 0)) } : undefined,
    chExt: chExt ? { w: emuToPt(attrNum(chExt, "cx", 0)), h: emuToPt(attrNum(chExt, "cy", 0)) } : undefined,
  };
}

function adjustmentsOf(geomEl: Element | null): Record<string, number> {
  const out: Record<string, number> = {};
  if (!geomEl) return out;
  const avLst = kid(geomEl, "avLst");
  for (const gd of kids(avLst, "gd")) {
    const name = attr(gd, "name");
    const m = /val\s+(-?\d+(?:\.\d+)?)/.exec(attr(gd, "fmla") || "");
    if (name && m) out[name] = Number(m[1]);
  }
  return out;
}

const LINE_PRESETS = new Set(["line", "straightConnector1", "bentConnector1"]);
const CIRCLE_PRESETS = new Set(["ellipse", "oval", "donut", "blockArc", "pie", "chord", "arc"]);
const TRI_PRESETS = new Set(["triangle", "rtTriangle"]);
const DIAMOND_PRESETS = new Set(["diamond"]);
const PARA_PRESETS = new Set(["parallelogram", "trapezoid"]);
const STAR_PRESETS = /^star(\d+)/;
const ARROW_PRESETS = /^(right|left|up|down|leftRight|upDown|quad|bent|curved)Arrow/;

/** preset geometry → the neutral geometry model (normalized 0..1 points) */
function geomFromPreset(prst: string, adj: Record<string, number>, pathFallback?: Geom | null): Geom {
  if (LINE_PRESETS.has(prst)) return { type: "line" };
  if (CIRCLE_PRESETS.has(prst)) return { type: "ellipse" };
  if (TRI_PRESETS.has(prst)) return { type: "triangle" };
  if (DIAMOND_PRESETS.has(prst)) return { type: "diamond" };
  if (PARA_PRESETS.has(prst)) return { type: "parallelogram" };
  if (prst === "roundRect" || prst.startsWith("round")) {
    const v = adj.adj ?? 16667;
    return { type: "roundRect", radius: clamp01(v / 100000) * 0.5 };
  }
  if (prst === "rect" || prst === "plainText" || prst === "txBox") return { type: "rect" };
  const star = STAR_PRESETS.exec(prst);
  if (star) return starPath(Number(star[1]));
  if (ARROW_PRESETS.test(prst)) return arrowLike(prst);
  return pathFallback ?? { type: "rect" };
}

function starPath(n: number): Geom {
  const pts: Array<[number, number]> = [];
  const inner = 0.382;
  for (let i = 0; i < n * 2; i++) {
    const a = (Math.PI * i) / n - Math.PI / 2;
    const r = i % 2 === 0 ? 0.5 : 0.5 * inner;
    pts.push([0.5 + r * Math.cos(a), 0.5 + r * Math.sin(a)]);
  }
  return { type: "poly", pts, closed: true };
}

/** crude but recognisable arrow silhouettes for the common arrow presets */
function arrowLike(prst: string): Geom {
  const t = 0.28; // shaft thickness
  const h = 0.5;
  if (prst.startsWith("right"))
    return {
      type: "poly",
      closed: true,
      pts: [
        [0, h - t / 2],
        [0.62, h - t / 2],
        [0.62, 0],
        [1, h],
        [0.62, 2 * h],
        [0.62, h + t / 2],
        [0, h + t / 2],
      ],
    };
  if (prst.startsWith("left"))
    return {
      type: "poly",
      closed: true,
      pts: [
        [1, h - t / 2],
        [0.38, h - t / 2],
        [0.38, 0],
        [0, h],
        [0.38, 2 * h],
        [0.38, h + t / 2],
        [1, h + t / 2],
      ],
    };
  return { type: "rect" };
}

/** a:custGeom / a:pathLst → normalized polygon (curves flattened) */
function geomFromCust(geomEl: Element): Geom | null {
  const pathLst = kid(geomEl, "pathLst");
  const paths = kids(pathLst, "path");
  if (!paths.length) return null;
  const allPts: Array<Array<[number, number]>> = [];
  for (const path of paths) {
    const w = attrNum(path, "w", PT_SPACE) || PT_SPACE;
    const h = attrNum(path, "h", PT_SPACE) || PT_SPACE;
    const gd: Record<string, number> = { ss: Math.min(w, h) / 100000, hc: w / 2, vc: h / 2, ...adjustmentsOf(geomEl) };
    let lx = 0,
      ly = 0;
    const pts: Array<[number, number]> = [];
    const resolve = (v: string | null, fallback: number) => {
      if (v == null) return fallback;
      if (v.startsWith("#")) {
        const g = gd[v.slice(1)];
        return g == null ? fallback : g;
      }
      const n = Number(v);
      return Number.isFinite(n) ? n : fallback;
    };
    for (const cmdEl of childNodes(path)) {
      if (cmdEl.nodeType !== 1) continue;
      const cmd = cmdEl as Element;
      const name = localOf(cmd);
      if (name === "close") {
        if (pts.length) allPts.push(pts);
        continue;
      }
      if (!["moveTo", "lnTo", "cubicBezTo", "quadraticBezTo", "rect"].includes(name)) continue;
      const cps = kids(cmd, "pt").map((p) => {
        const x = resolve(attr(p, "x"), lx);
        const y = resolve(attr(p, "y"), ly);
        lx = x;
        ly = y;
        return [x / w, y / h] as [number, number];
      });
      if (!cps.length) continue;
      if (name === "cubicBezTo" && cps.length === 3) {
        const [c1, c2, end] = cps;
        const start = pts[pts.length - 1] ?? c1;
        for (let i = 1; i <= 12; i++) {
          const t = i / 12;
          pts.push(cubic(start, c1, c2, end, t));
        }
      } else if (name === "quadraticBezTo" && cps.length === 2) {
        const [c, end] = cps;
        const start = pts[pts.length - 1] ?? c;
        for (let i = 1; i <= 10; i++) {
          const t = i / 10;
          pts.push(quad(start, c, end, t));
        }
      } else {
        pts.push(...cps);
      }
    }
    if (pts.length > 1) allPts.push(pts);
  }
  const flat = allPts.flat();
  if (flat.length < 2) return null;
  return { type: "poly", pts: flat, closed: true };
}

function cubic(p0: [number, number], p1: [number, number], p2: [number, number], p3: [number, number], t: number): [number, number] {
  const u = 1 - t;
  const a = u * u * u,
    b = 3 * u * u * t,
    c = 3 * u * t * t,
    d = t * t * t;
  return [a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]];
}

function quad(p0: [number, number], p1: [number, number], p2: [number, number], t: number): [number, number] {
  const u = 1 - t;
  return [u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]];
}

/* ================================================================= text */

const ALIGN: Record<string, AlignH> = {
  l: "l",
  ctr: "ctr",
  r: "r",
  just: "just",
  dist: "dist",
  both: "just",
  justify: "just",
};

interface TextStyle {
  sizePt?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: RGBA;
  font?: string;
  spacingPt?: number;
  baseline?: number;
}

interface LevelStyle {
  sizePt?: number;
  bold?: boolean;
  italic?: boolean;
  color?: RGBA;
  font?: string;
  algn?: AlignH;
  marL?: number;
  indent?: number;
  bullet?: BulletSpec;
  lnSpc?: number;
  spcBef?: number;
  spcAft?: number;
}

function readRunProps(rPr: Element | null, ctx: ColorCtx): TextStyle | null {
  if (!rPr) return null;
  const t: TextStyle = {};
  const sz = rPr.getAttribute("sz") ?? attr(rPr, "sz");
  if (sz != null) t.sizePt = Number(sz) / 100;
  for (const [key, fn] of [
    ["b", "bold"],
    ["i", "italic"],
    ["strike", "strike"],
  ] as const) {
    if (rPr.getAttribute(key) != null) (t as Record<string, unknown>)[fn] = attrBool(rPr, key);
  }
  const u = rPr.getAttribute("u") ?? attr(rPr, "u");
  if (u != null) t.underline = u !== "none";
  const spc = rPr.getAttribute("spc") ?? attr(rPr, "spc");
  if (spc != null) t.spacingPt = Number(spc) / 100;
  const base = rPr.getAttribute("baseline") ?? attr(rPr, "baseline");
  if (base != null) t.baseline = Number(base) / 100;
  const fill = kid(rPr, "solidFill") || kid(rPr, "gradFill");
  const col = fill ? colorFromContainer(fill, ctx) : null;
  if (col) t.color = col;
  const face = kid(rPr, "latin") || kid(rPr, "cs") || kid(rPr, "ea");
  const typeface = face ? attr(face, "typeface") : null;
  if (typeface) t.font = typeface;
  return t;
}

/**
 * `a:lvl1pPr … a:lvl9pPr` blocks (each holding paragraph props plus a nested
 * `a:defRPr`) from a `p:lstStyle` or a master `p:txStyles` section.
 */
function readLevelStyles(host: Element | null, ctx: ColorCtx): LevelStyle[] {
  const out: LevelStyle[] = [];
  if (!host) return out;
  for (const pPr of kids(host)) {
    const m = /^lvl(\d)pPr$/.exec(localOf(pPr));
    if (!m) continue;
    const lvl = Number(m[1]) - 1;
    while (out.length <= lvl) out.push({});
    const s = out[lvl];
    const algn = attr(pPr, "algn");
    if (algn) s.algn = ALIGN[algn] ?? "l";
    if (attr(pPr, "marL") != null) s.marL = emuToPt(Number(attr(pPr, "marL")));
    if (attr(pPr, "indent") != null) s.indent = emuToPt(Number(attr(pPr, "indent")));
    const lnSpc = kid(pPr, "lnSpc");
    if (lnSpc) {
      const pct = kid(lnSpc, "spcPct");
      const pts = kid(lnSpc, "spcPts");
      if (pct) s.lnSpc = attrNum(pct, "val", 100000) / 100000;
      else if (pts) s.lnSpc = attrNum(pts, "val", 0) / 100 / 18;
    }
    const bef = kid(pPr, "spcBef");
    if (bef) s.spcBef = spacePt(bef);
    const aft = kid(pPr, "spcAft");
    if (aft) s.spcAft = spacePt(aft);
    if (kids(pPr, "buNone").length) s.bullet = { kind: "none" };
    const buChar = kid(pPr, "buChar");
    if (buChar) {
      s.bullet = {
        kind: "char",
        char: attr(buChar, "char") || "•",
        font: attr(kid(pPr, "buFont"), "typeface") || undefined,
        color: colorFromContainer(kid(pPr, "buClr"), ctx) ?? undefined,
      };
    }
    const buAuto = kid(pPr, "buAutoNum");
    if (buAuto) {
      s.bullet = {
        kind: "auto",
        fmt: attr(buAuto, "type") || "arabicPeriod",
        color: colorFromContainer(kid(pPr, "buClr"), ctx) ?? undefined,
      };
    }
    const def = readRunProps(kid(pPr, "defRPr"), ctx);
    if (def) {
      if (def.sizePt != null) s.sizePt = def.sizePt;
      if (def.bold != null) s.bold = def.bold;
      if (def.italic != null) s.italic = def.italic;
      if (def.color) s.color = def.color;
      if (def.font) s.font = def.font;
    }
  }
  // master lstStyles can also be written as direct lvlNdefRPr siblings
  for (const defEl of kids(host)) {
    const m = /^lvl(\d)defRPr$/.exec(localOf(defEl));
    if (!m) continue;
    const lvl = Number(m[1]) - 1;
    while (out.length <= lvl) out.push({});
    const t = readRunProps(defEl, ctx);
    if (t) Object.assign(out[lvl], prune(t));
  }
  return out;
}

function prune<T extends object>(o: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out as Partial<T>;
}

function spacePt(el: Element): number {
  const pct = kid(el, "spcPct");
  if (pct) return (attrNum(pct, "val", 0) / 100000) * 18;
  const pts = kid(el, "spcPts");
  if (pts) return attrNum(pts, "val", 0) / 100;
  return 0;
}

function bulletFromPPr(pPr: Element, ctx: ColorCtx): BulletSpec | undefined {
  if (kids(pPr, "buNone").length) return { kind: "none" };
  const buClr = colorFromContainer(kid(pPr, "buClr"), ctx) ?? undefined;
  const buChar = kid(pPr, "buChar");
  if (buChar)
    return {
      kind: "char",
      char: attr(buChar, "char") || "•",
      font: attr(kid(pPr, "buFont"), "typeface") || undefined,
      color: buClr,
    };
  const buAuto = kid(pPr, "buAutoNum");
  if (buAuto) return { kind: "auto", fmt: attr(buAuto, "type") || "arabicPeriod", color: buClr };
  return undefined;
}

const AUTO_BULLET = "•";

function readParagraph(
  p: Element,
  ctx: ColorCtx,
  levels: LevelStyle[],
  base: TextStyle,
): TextParagraph | null {
  const pPr = kid(p, "pPr");
  const lvl = attrNum(pPr, "lvl", 0);
  const ls = levels[lvl] ?? {};
  // PowerPoint writes most "whole paragraph" styling into a:pPr/a:defRPr, and
  // runs inherit it unless they override it explicitly.
  const paraDef = readRunProps(pPr ? kid(pPr, "defRPr") : null, ctx) ?? {};
  const inherited: TextStyle = { ...base, ...prune(ls as TextStyle), ...paraDef };
  const bullet: BulletSpec | undefined = (pPr ? bulletFromPPr(pPr, ctx) : undefined) ?? ls.bullet;

  const para: TextParagraph = {
    runs: [],
    align: (pPr && ALIGN[attr(pPr, "algn") || ""]) || ls.algn || "l",
    level: lvl,
    marL: pPr && attr(pPr, "marL") != null ? emuToPt(Number(attr(pPr, "marL"))) : ls.marL ?? (lvl ? lvl * 24 : 0),
    indent: pPr && attr(pPr, "indent") != null ? emuToPt(Number(attr(pPr, "indent"))) : ls.indent ?? (lvl ? -16 : 0),
    spaceBefore: pPr && kid(pPr, "spcBef") ? spacePt(kid(pPr, "spcBef")!) : ls.spcBef ?? 0,
    spaceAfter: pPr && kid(pPr, "spcAft") ? spacePt(kid(pPr, "spcAft")!) : ls.spcAft ?? 0,
    lineSpacing: ls.lnSpc,
    bullet,
    defColor: ls.color ?? base.color,
    defSize: ls.sizePt ?? base.sizePt,
    bulletFont: ls.bullet?.kind === "char" ? ls.bullet.font : undefined,
  };

  let any = false;
  for (const c of kids(p)) {
    const name = localOf(c);
    if (name === "r" || name === "fld") {
      const t = readRunProps(kid(c, "rPr"), ctx) ?? {};
      let value = text(kid(c, "t"));
      if (name === "fld") {
        const type = attr(c, "type") || "";
        value = type === "slidenum" ? "{slide}" : value || text(kid(c, "fld"));
      }
      if (!value) continue;
      any = true;
      const size = t.sizePt ?? inherited.sizePt ?? 18;
      para.runs.push({
        text: value,
        sizePt: size,
        bold: t.bold ?? inherited.bold ?? false,
        italic: t.italic ?? inherited.italic ?? false,
        underline: t.underline ?? inherited.underline ?? false,
        strike: t.strike ?? inherited.strike ?? false,
        color: t.color ?? inherited.color ?? BLACK,
        font: mapFont(t.font ?? inherited.font),
        spacingPt: t.spacingPt ?? inherited.spacingPt ?? 0,
        baseline: t.baseline ?? 0,
      });
    } else if (name === "br") {
      any = true;
      para.runs.push({
        text: "\n",
        sizePt: inherited.sizePt ?? 18,
        bold: false,
        italic: false,
        underline: false,
        strike: false,
        color: inherited.color ?? BLACK,
        font: mapFont(inherited.font),
        spacingPt: 0,
        baseline: 0,
      });
    }
  }
  if (!any && !para.bullet) return null;
  if (!any) para.runs.push({
    text: "",
    sizePt: inherited.sizePt ?? 18,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    color: inherited.color ?? BLACK,
    font: mapFont(inherited.font),
    spacingPt: 0,
    baseline: 0,
  });
  // default bullets: PowerPoint shows "•" for level-1 body text unless buNone
  if (!para.bullet && para.level > 0) para.bullet = { kind: "char", char: AUTO_BULLET };
  return para;
}

function readTextBody(
  txBody: Element | null,
  ctx: ColorCtx,
  levels: LevelStyle[],
  base: TextStyle,
): TextBody | null {
  if (!txBody) return null;
  const bodyPr = kid(txBody, "bodyPr");
  const paras: TextParagraph[] = [];
  for (const p of kids(txBody, "p")) {
    const para = readParagraph(p, ctx, levels, base);
    if (para) paras.push(para);
  }
  if (!paras.length) return null;
  const insPt = (v: number) => (v ? emuToPt(v) : undefined);
  const autofit = bodyPr
    ? kids(bodyPr).find((c) => ["normAutofit", "spAutoFit", "noAutofit"].includes(localOf(c)))
    : null;
  return {
    paras,
    anchor: ((attr(bodyPr, "anchor") as "t" | "ctr" | "b") || "t"),
    ins: {
      l: insPt(bodyPr ? attrNum(bodyPr, "lIns", 91440) : 0) ?? 7.2,
      r: insPt(bodyPr ? attrNum(bodyPr, "rIns", 91440) : 0) ?? 7.2,
      t: insPt(bodyPr ? attrNum(bodyPr, "tIns", 45720) : 0) ?? 3.6,
      b: insPt(bodyPr ? attrNum(bodyPr, "bIns", 45720) : 0) ?? 3.6,
    },
    wrap: !bodyPr || (attr(bodyPr, "wrap") ?? "square") !== "none",
    normAutofit: !!autofit && localOf(autofit) === "normAutofit",
    fontScale: autofit ? attrNum(autofit, "fontScale", 100000) / 100000 : 1,
    lnSpcReduction: autofit ? attrNum(autofit, "lnSpcReduction", 0) / 100000 : 0,
    vert: attr(bodyPr, "vert") || undefined,
  };
}

/* ================================================== theme style schemes */

interface ThemeStyleLists {
  fills: Element[];
  lines: Element[];
  effects: Element[];
  bgFills: Element[];
  majorFont: string;
  minorFont: string;
}

const EMPTY_STYLES: ThemeStyleLists = {
  fills: [],
  lines: [],
  effects: [],
  bgFills: [],
  majorFont: "",
  minorFont: "",
};

async function readTheme(pkg: Package, path: string): Promise<{ colors: ThemeColors; styles: ThemeStyleLists }> {
  const el = await pkg.xml(path);
  const colors: ThemeColors = {
    dk1: BLACK,
    lt1: WHITE,
    dk2: BLACK,
    lt2: WHITE,
    accent1: { r: 0x44, g: 0x72, b: 0xc4, a: 1 },
    accent2: { r: 0xed, g: 0x7d, b: 0x31, a: 1 },
    accent3: { r: 0xa5, g: 0xa5, b: 0xa5, a: 1 },
    accent4: { r: 0xff, g: 0xc0, b: 0x00, a: 1 },
    accent5: { r: 0x5b, g: 0x9b, b: 0xd5, a: 1 },
    accent6: { r: 0x6a, g: 0xf1, b: 0xc0, a: 1 },
    hlink: { r: 0x05, g: 0x63, b: 0xc1, a: 1 },
    folHlink: { r: 0x95, g: 0x4f, b: 0x7a, a: 1 },
  };
  if (!el) return { colors, styles: EMPTY_STYLES };
  const elements = kid(el, "themeElements");
  const scheme = kid(elements, "clrScheme");
  if (scheme) {
    for (const c of kids(scheme)) {
      const name = localOf(c);
      const col = colorFromContainer(c, { theme: {}, clrMap: DEFAULT_CLR_MAP });
      if (col) colors[name] = col;
    }
  }
  const fmt = kid(elements, "fmtScheme");
  const fontScheme = kid(elements, "fontScheme");
  const major = kid(fontScheme, "majorFont");
  const minor = kid(fontScheme, "minorFont");
  const styles: ThemeStyleLists = {
    fills: kids(kid(fmt, "fillStyleLst")).filter((c) =>
      ["solidFill", "gradFill", "blipFill", "pattFill", "noFill", "grpFill"].includes(localOf(c)),
    ),
    lines: kids(kid(fmt, "lnStyleLst"), "ln"),
    effects: kids(kid(fmt, "effectStyleLst"), "effectStyle"),
    bgFills: kids(kid(fmt, "bgFillStyleLst")),
    majorFont: attr(kid(major, "latin"), "typeface") || "",
    minorFont: attr(kid(minor, "latin"), "typeface") || "",
  };
  return { colors, styles };
}

/**
 * Fill from a `p:style/a:fillRef` (or an explicit spPr fill) using the theme's
 * fill-style list. `phClr` inside the referenced style is replaced by the
 * colour named on the ref itself.
 */
async function fillFromRef(
  ref: Element | null,
  lists: ThemeStyleLists,
  ctxNoPh: ColorCtx,
  pkg: Package,
  basePart: string,
  rels: Record<string, Rel>,
): Promise<Fill | null> {
  if (!ref) return null;
  const idx = attrNum(ref, "idx", 1);
  const phColor = colorFromContainer(ref, { ...ctxNoPh, ph: null }) ?? ctxNoPh.theme.accent1 ?? null;
  const ctx: ColorCtx = { ...ctxNoPh, ph: phColor };
  const style = lists.fills[idx - 1];
  if (!style) return null;
  return materializeFill(style, ctx, pkg, basePart, rels);
}

async function materializeFill(
  el: Element,
  ctx: ColorCtx,
  pkg: Package,
  basePart: string,
  rels: Record<string, Rel>,
): Promise<Fill | null> {
  const name = localOf(el);
  if (name === "noFill") return { kind: "none" };
  if (name === "solidFill") {
    const c = colorFromContainer(el, ctx);
    return c ? { kind: "solid", color: c } : null;
  }
  if (name === "gradFill") {
    const stops: GradientStop[] = kids(kid(el, "gsLst"), "gs").map((g) => ({
      pos: attrNum(g, "pos", 0) / 100000,
      color: colorFromContainer(g, ctx) ?? BLACK,
    }));
    if (!stops.length) return null;
    stops.sort((a, b) => a.pos - b.pos);
    const lin = kid(el, "lin");
    return {
      kind: "gradient",
      stops,
      angleDeg: lin ? (attrNum(lin, "ang", 0) / 60000) % 360 : 90,
      radial: !lin,
    };
  }
  if (name === "blipFill") {
    const blip = kid(el, "blip");
    const img = await pkg.imageByRid(rels, basePart, blip ? attr(blip, "embed") || attr(blip, "link") : null);
    return img ? { kind: "image", image: img } : null;
  }
  if (name === "pattFill") {
    return {
      kind: "pattern",
      prst: attr(el, "prst") || "pct50",
      fg: colorFromContainer(kid(el, "fgClr"), ctx) ?? BLACK,
      bg: colorFromContainer(kid(el, "bgClr"), ctx) ?? WHITE,
    };
  }
  if (name === "grpFill") return null;
  // a style-list entry may itself be the fill element wrapper (e.g. gradFill/@gsLst)
  const inner = kids(el).find((c) => ["solidFill", "gradFill", "blipFill", "pattFill", "noFill"].includes(localOf(c)));
  return inner ? materializeFill(inner, ctx, pkg, basePart, rels) : null;
}

async function readFillFromPr(
  spPr: Element | null,
  ctx: ColorCtx,
  pkg: Package,
  basePart: string,
  rels: Record<string, Rel>,
): Promise<Fill | null> {
  if (!spPr) return null;
  for (const c of kids(spPr)) {
    if (!["solidFill", "gradFill", "blipFill", "pattFill", "noFill", "grpFill"].includes(localOf(c))) continue;
    const f = await materializeFill(c, ctx, pkg, basePart, rels);
    if (f) return f;
    return null; // explicit noFill / grpFill / unresolvable
  }
  return null;
}

async function readLine(
  spPr: Element | null,
  styleRefs: Element | null,
  lists: ThemeStyleLists,
  ctx: ColorCtx,
  pkg: Package,
  basePart: string,
  rels: Record<string, Rel>,
): Promise<LineStyle> {
  const ln = spPr ? kid(spPr, "ln") : null;
  if (ln) {
    if (kids(ln, "noFill").length) return defaultLine(false);
    const fill = (await readFillFromPr(ln, ctx, pkg, basePart, rels)) ?? {
      kind: "solid" as const,
      color: colorFromContainer(ln, ctx) ?? BLACK,
    };
    const dash = kid(ln, "prstDash");
    return {
      visible: true,
      widthPt: Math.max(0.25, attrNum(ln, "w", 9525) / 12700),
      fill,
      dash: dash ? attr(dash, "val") || "solid" : "solid",
      head: attr(kid(ln, "headEnd"), "type") || undefined,
      tail: attr(kid(ln, "tailEnd"), "type") || undefined,
    };
  }
  const ref = styleRefs ? kid(styleRefs, "lnRef") : null;
  if (ref) {
    const idx = attrNum(ref, "idx", 0);
    if (idx > 0) {
      const phColor = colorFromContainer(ref, { ...ctx, ph: null }) ?? ctx.theme.accent1 ?? BLACK;
      const styleLn = lists.lines[idx - 1];
      if (styleLn) {
        const c2: ColorCtx = { ...ctx, ph: phColor };
        const fill = (await readFillFromPr(styleLn, c2, pkg, basePart, rels)) ?? { kind: "solid" as const, color: phColor };
        const dash = kid(styleLn, "prstDash");
        return {
          visible: true,
          widthPt: Math.max(0.25, attrNum(styleLn, "w", 9525) / 12700),
          fill,
          dash: dash ? attr(dash, "val") || "solid" : "solid",
        };
      }
    }
  }
  return defaultLine(false);
}

/* ================================================== masters and layouts */

interface MasterData {
  path: string;
  placeholders: PhRef[];
  colors: ThemeColors;
  styles: ThemeStyleLists;
  clrMap: Record<string, string>;
  tx: { title: LevelStyle[]; body: LevelStyle[]; other: LevelStyle[] };
  bg: Element | null;
  majorFont: string;
  minorFont: string;
}

interface LayoutData {
  path: string;
  master: MasterData;
  placeholders: PhRef[];
  showMasterSp: boolean;
}

/* ============================================================ the loader */

export async function loadPptx(bytes: ArrayBuffer | Uint8Array): Promise<PptDeck> {
  const zip = await JSZip.loadAsync(bytes as ArrayBuffer);
  const pkg = new Package(zip);
  const warnings: string[] = [];
  let skipped = 0;

  const pres = await pkg.xml("ppt/presentation.xml");
  if (!pres) throw new Error("This file is not a valid .pptx package.");
  const sldSz = kid(pres, "sldSz");
  if (!sldSz) throw new Error("The presentation part has no slide size.");
  const wPt = emuToPt(attrNum(sldSz, "cx", 9144000));
  const hPt = emuToPt(attrNum(sldSz, "cy", 6858000));

  const presRels = await pkg.rels("ppt/presentation.xml");
  const sldIds = kids(kid(pres, "sldIdLst"), "sldId");
  const slidePaths: string[] = [];
  for (const s of sldIds) {
    const rid = s.getAttribute("r:id") ?? attr(s, "r:id");
    const rel = rid ? presRels[rid] : null;
    if (rel) slidePaths.push(resolveTarget("ppt/presentation.xml", rel.target));
  }
  if (!slidePaths.length) {
    const files = zip.file(/^ppt\/slides\/slide\d+\.xml$/);
    files
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a.name)?.[1] ?? 0) - Number(/(\d+)\.xml$/.exec(b.name)?.[1] ?? 0))
      .forEach((f) => slidePaths.push(f.name));
  }

  /* ----------------------------------------------- master / layout cache */
  const masterCache = new Map<string, Promise<MasterData>>();
  const getMaster = (path: string): Promise<MasterData> => {
    if (!masterCache.has(path))
      masterCache.set(
        path,
        (async () => {
          const el = await pkg.xml(path);
          const rels = await pkg.rels(path);
          const themeRel = relByType(rels, "/theme");
          const { colors, styles } = await readTheme(pkg, themeRel ? resolveTarget(path, themeRel.target) : "ppt/theme/theme1.xml");
          const clrMap: Record<string, string> = { ...DEFAULT_CLR_MAP };
          const mapEl = el ? kid(el, "clrMap") : null;
          if (mapEl?.attributes)
            for (let i = 0; i < mapEl.attributes.length; i++) {
              const a = mapEl.attributes[i];
              clrMap[a.name] = a.value;
            }
          const tx = el ? kid(el, "txStyles") : null;
          const ctx: ColorCtx = { theme: colors, clrMap };
          return {
            path,
            placeholders: collectPlaceholders(el ? kid(kid(el, "cSld"), "spTree") : null),
            colors,
            styles,
            clrMap,
            tx: {
              title: readLevelStyles(kid(tx, "titleStyle"), ctx),
              body: readLevelStyles(kid(tx, "bodyStyle"), ctx),
              other: readLevelStyles(kid(tx, "otherStyle"), ctx),
            },
            bg: el ? kid(kid(el, "cSld"), "bg") : null,
            majorFont: styles.majorFont,
            minorFont: styles.minorFont,
          };
        })(),
      );
    return masterCache.get(path)!;
  };

  const layoutCache = new Map<string, Promise<LayoutData | null>>();
  const getLayout = (path: string): Promise<LayoutData | null> => {
    if (!layoutCache.has(path))
      layoutCache.set(
        path,
        (async () => {
          const el = await pkg.xml(path);
          if (!el) return null;
          const rels = await pkg.rels(path);
          const mRel = relByType(rels, "/slideMaster");
          const master = await getMaster(mRel ? resolveTarget(path, mRel.target) : "ppt/slideMasters/slideMaster1.xml");
          const tree = kid(kid(el, "cSld"), "spTree");
          return {
            path,
            master,
            placeholders: collectPlaceholders(tree),
            showMasterSp: attrBool(kid(el, "sldLayout"), "showMasterSp", true),
          };
        })(),
      );
    return layoutCache.get(path)!;
  };

  /* ------------------------------------------------------------ slides */
  const slides: PptSlide[] = [];
  for (let i = 0; i < slidePaths.length; i++) {
    const path = slidePaths[i];
    const el = await pkg.xml(path);
    if (!el) {
      warnings.push(`Slide ${i + 1} could not be read and was skipped.`);
      skipped++;
      continue;
    }
    const rels = await pkg.rels(path);
    const layoutRel = relByType(rels, "/slideLayout");
    const layout = layoutRel ? await getLayout(resolveTarget(path, layoutRel.target)) : null;
    const master: MasterData = layout?.master ?? (await getMaster("ppt/slideMasters/slideMaster1.xml"));

    const ctx: ColorCtx = { theme: master.colors, clrMap: master.clrMap };
    const bg = await buildBackground(kid(kid(el, "cSld"), "bg"), master, ctx, pkg, path, rels);
    const tree = kid(kid(el, "cSld"), "spTree");

    const shapes: Shape[] = [];
    for (const child of kids(tree)) {
      const s = await buildShape(child, ctx, master, layout, pkg, path, rels, i + 1, (n) => (skipped += n));
      if (s) shapes.push(s);
    }
    // master/layout background shapes are already covered by bg; skip their shapes
    let title = "";
    for (const s of shapes) {
      const t = shapePlainText(s);
      if (t && !title) title = t;
    }
    slides.push({ index: i, shapes, bg, title });
  }

  if (!slides.length) throw new Error("This .pptx file contains no slides.");

  return {
    wPt,
    hPt,
    slides,
    source: "pptx",
    reconstructed: false,
    skipped,
    warnings,
  };
}

async function buildBackground(
  bgEl: Element | null,
  master: MasterData,
  ctx: ColorCtx,
  pkg: Package,
  basePart: string,
  rels: Record<string, Rel>,
): Promise<Fill> {
  const source = bgEl ?? master.bg;
  if (source) {
    const pr = kid(source, "bgPr") ?? kid(source, "bgRef");
    if (pr) {
      // a:bgRef points into the theme's background fill-style list
      if (localOf(pr) === "bgRef") {
        const phColor = colorFromContainer(pr, ctx) ?? null;
        const c2: ColorCtx = { ...ctx, ph: phColor };
        const style = master.styles.bgFills[Math.max(1, attrNum(pr, "idx", 1)) - 1];
        if (style) {
          const f = await materializeFill(style, c2, pkg, basePart, rels);
          if (f) return f;
        }
      }
      const f = await materializeFill(pr, ctx, pkg, basePart, rels);
      if (f) return f;
      const c = colorFromContainer(pr, ctx);
      if (c) return { kind: "solid", color: c };
    }
    const inner = kids(source).find((c) => ["solidFill", "gradFill", "blipFill", "pattFill"].includes(localOf(c)));
    if (inner) {
      const f = await materializeFill(inner, ctx, pkg, basePart, rels);
      if (f) return f;
    }
  }
  const tx1 = ctx.clrMap.bg1 ?? "lt1";
  return { kind: "solid", color: ctx.theme[tx1] ?? ctx.theme.lt1 ?? WHITE };
}

/* ======================================================= shape building */

type PhRef = { type: string; idx: number; sp: Element };

/** `title` and `ctrTitle` are the same slot under different names, likewise the body family */
const PH_ALIAS: Record<string, string[]> = {
  title: ["title", "ctrTitle"],
  ctrTitle: ["title", "ctrTitle"],
  subTitle: ["subTitle", "body"],
  body: ["body", "subTitle"],
};

function collectPlaceholders(tree: Element | null): PhRef[] {
  const out: PhRef[] = [];
  if (!tree) return out;
  for (const sp of kids(tree, "sp")) {
    const ph = placeholderOf(sp);
    if (!ph) continue;
    out.push({ type: attr(ph, "type") || "body", idx: attrNum(ph, "idx", -1), sp });
  }
  return out;
}

/** pick the inherited box for a placeholder, preferring an exact match */
function pickPlaceholderSp(pool: PhRef[], masterPool: PhRef[], type: string, idx: number): Element | null {
  const families = PH_ALIAS[type] ?? [type];
  const stages: Array<(p: PhRef) => boolean> = [];
  if (type && idx >= 0) stages.push((p) => p.type === type && p.idx === idx);
  if (type) stages.push((p) => p.type === type && families.includes(p.type));
  if (type) stages.push((p) => families.includes(p.type) && (idx < 0 || p.idx === idx));
  if (idx >= 0) stages.push((p) => p.idx === idx);
  for (const source of [pool, masterPool]) {
    for (const test of stages) {
      const hit = source.find(test);
      if (hit) return hit.sp;
    }
  }
  return null;
}

/** `p:ph` sits inside `p:nvPr` of the shape's non-visual properties */
function placeholderOf(sp: Element): Element | null {
  for (const nv of kids(sp)) {
    if (!localOf(nv).startsWith("nv")) continue;
    const inner = kid(nv, "nvPr");
    const ph = inner ? kid(inner, "ph") : null;
    if (ph) return ph;
    const direct = kid(nv, "ph");
    if (direct) return direct;
  }
  return null;
}


const SHAPE_ELEMENTS = new Set(["sp", "pic", "graphicFrame", "grpSp", "cxnSp"]);

async function buildShape(
  el: Element,
  ctx: ColorCtx,
  master: MasterData,
  layout: LayoutData | null,
  pkg: Package,
  basePart: string,
  rels: Record<string, Rel>,
  slideNo: number,
  countSkip: (n: number) => void,
): Promise<Shape | null> {
  const name = localOf(el);
  if (!SHAPE_ELEMENTS.has(name)) return null;

  if (name === "grpSp") {
    const children: Shape[] = [];
    for (const c of kids(el)) {
      const s = await buildShape(c, ctx, master, layout, pkg, basePart, rels, slideNo, countSkip);
      if (s) children.push(s);
    }
    if (!children.length) return null;
    const outer = xfrmOf(kid(el, "grpSpPr"));
    return { kind: "group", xf: outer ?? groupBBox(children), children };
  }

  if (name === "graphicFrame") {
    const data = kid(kid(el, "graphic"), "graphicData");
    const uri = data ? attr(data, "uri") || "" : "";
    const xf = xfrmOf(el); // p:xfrm is a direct child of the frame
    if (uri.includes("/table") && xf) {
      const tbl = kids(data).find((c) => localOf(c) === "tbl");
      const table = await buildTable(tbl ?? null, xf, ctx, pkg, basePart, rels);
      if (table) return table;
    }
    countSkip(1); // charts, SmartArt, embedded objects
    return null;
  }

  if (name === "pic") {
    const spPr = kid(el, "spPr");
    const blipFill = kid(el, "blipFill");
    const blip = blipFill ? kid(blipFill, "blip") : null;
    const img = await pkg.imageByRid(
      rels,
      basePart,
      blip ? blip.getAttribute("r:embed") || attr(blip, "embed") || attr(blip, "link") : null,
    );
    if (!img) {
      countSkip(1); // EMF/WMF or a missing media part
      return null;
    }
    const srcRect = blipFill ? kid(blipFill, "srcRect") : null;
    const xf =
      xfrmOf(spPr) ??
      {
        x: 0,
        y: 0,
        w: img.width ? (img.width * 72) / 96 : 240,
        h: img.height ? (img.height * 72) / 96 : 180,
        rot: 0,
        flipH: false,
        flipV: false,
      };
    return {
      kind: "image",
      xf,
      image: img,
      crop: srcRect
        ? {
            l: attrNum(srcRect, "l", 0) / 100000,
            t: attrNum(srcRect, "t", 0) / 100000,
            r: attrNum(srcRect, "r", 0) / 100000,
            b: attrNum(srcRect, "b", 0) / 100000,
          }
        : { l: 0, t: 0, r: 0, b: 0 },
      fill: { kind: "image", image: img },
      line: await readLine(spPr, kid(el, "style"), master.styles, ctx, pkg, basePart, rels),
      name: attr(kid(kid(el, "nvPicPr"), "cNvPr"), "name") || "",
    };
  }

  /* sp / cxnSp */
  const nvName = name === "sp" ? "nvSpPr" : "nvCxnSpPr";
  const nv = kid(el, nvName);
  const cNvPr = nv ? kid(nv, "cNvPr") : null;
  if (attrBool(cNvPr, "hidden")) return null;
  const ph = placeholderOf(el);
  const phType = ph ? attr(ph, "type") || "body" : "";
  const phIdx = ph ? attrNum(ph, "idx", -1) : -1;
  const spPr = kid(el, "spPr");

  // geometry + position, falling back to the layout / master placeholder box
  // Placeholder boxes are inherited: slide → layout → master.
  const layoutSp = ph ? pickPlaceholderSp(layout?.placeholders ?? [], master.placeholders, phType, phIdx) : null;
  const xf = xfrmOf(spPr) ?? (layoutSp ? xfrmOf(kid(layoutSp, "spPr")) : null);
  if (!xf) {
    countSkip(1); // a placeholder with no resolvable position
    return null;
  }

  const geomEl = spPr ? kid(spPr, "prstGeom") : null;
  const custEl = spPr ? kid(spPr, "custGeom") : null;
  const geomFallback = custEl ? geomFromCust(custEl) : null;
  let geom: Geom = geomEl
    ? geomFromPreset(attr(geomEl, "prst") || "rect", adjustmentsOf(geomEl), geomFallback)
    : (geomFallback ?? { type: "rect" });
  if (name === "cxnSp") geom = { type: "line" };

  const styleRefs = kid(el, "style");
  let fill = await readFillFromPr(spPr, ctx, pkg, basePart, rels);
  if (!fill) fill = await fillFromRef(styleRefs ? kid(styleRefs, "fillRef") : null, master.styles, ctx, pkg, basePart, rels);
  const line = await readLine(spPr, styleRefs, master.styles, ctx, pkg, basePart, rels);

  const effectRef = styleRefs ? attrNum(kid(styleRefs, "effectRef"), "idx", 0) : 0;
  const effectStyle = effectRef > 0 ? master.styles.effects[effectRef - 1] : null;
  const effectLst = spPr ? kid(spPr, "effectLst") : null;
  const shadowEl = effectLst ? kid(effectLst, "outerShdw") : effectStyle ? kid(kid(effectStyle, "effectLst"), "outerShdw") : null;

  const fontRef = styleRefs ? kid(styleRefs, "fontRef") : null;
  const fontScheme = fontRef ? attr(fontRef, "scheme") || "minor" : phType === "title" || phType === "ctrTitle" ? "major" : "minor";
  const themeFont = fontScheme === "major" ? master.majorFont : master.minorFont;

  const base: TextStyle = {
    color: ctx.theme[ctx.clrMap.tx1 ?? "dk1"] ?? ctx.theme.dk1 ?? BLACK,
    font: mapFont(themeFont),
  };

  const levels = levelChain(master, layout, layoutSp, el, phType, ctx);
  const body = readTextBody(kid(el, "txBody"), { ...ctx, ph: ctx.theme.accent1 }, levels, base);

  if (!body && fill?.kind === "none" && !line.visible) {
    return null;
  }

  return {
    kind: "path",
    xf,
    geom,
    fill: fill ?? { kind: "none" },
    line,
    text: body ?? undefined,
    prst: geomEl ? attr(geomEl, "prst") || undefined : undefined,
    name: attr(cNvPr, "name") || "",
    shadow: shadowEl
      ? {
          color: colorFromContainer(kid(shadowEl, "srgbClr") || kid(shadowEl, "schemeClr"), ctx) ?? { ...BLACK, a: 0.35 },
          blurPt: emuToPt(attrNum(shadowEl, "blurRad", 38100)),
          distPt: emuToPt(attrNum(shadowEl, "dist", 38100)),
          dirDeg: (attrNum(shadowEl, "dir", 5400000) / 60000) % 360,
        }
      : undefined,
  };
}

/** merged level styles: master txStyles → layout placeholder → slide placeholder */
function levelChain(
  master: MasterData,
  layout: LayoutData | null,
  layoutSp: Element | null,
  slideSp: Element,
  phType: string,
  ctx: ColorCtx,
): LevelStyle[] {
  void layout;
  const set =
    phType === "title" || phType === "ctrTitle"
      ? master.tx.title
      : phType === "body" || phType === "obj" || phType === "bull" || phType === "subTitle"
        ? phType === "subTitle"
          ? master.tx.other
          : master.tx.body
        : master.tx.other; // text boxes and autoshapes
  const fromLayout = layoutSp ? readLevelStyles(kid(layoutSp, "lstStyle"), ctx) : [];
  const fromSlide = readLevelStyles(kid(slideSp, "lstStyle"), ctx);
  const depth = Math.max(set.length, fromLayout.length, fromSlide.length, 1);
  const merged: LevelStyle[] = [];
  for (let i = 0; i < depth; i++) merged.push({ ...(set[i] ?? {}), ...(fromLayout[i] ?? {}), ...(fromSlide[i] ?? {}) });
  return merged;
}

/* ================================================================ tables */

async function buildTable(
  tbl: Element | null,
  xf: XForm,
  ctx: ColorCtx,
  pkg: Package,
  basePart: string,
  rels: Record<string, Rel>,
): Promise<Shape | null> {
  if (!tbl) return null;
  const grid = kid(tbl, "tblGrid");
  const colW = kids(grid, "gridCol").map((c) => emuToPt(attrNum(c, "w", 0)));
  const trs = kids(tbl, "tr");
  if (!colW.length || !trs.length) return null;
  const rowH = trs.map((r) => emuToPt(attrNum(r, "h", 0)));

  const cells: TableCell[][] = [];
  for (const tr of trs) {
    const row: TableCell[] = [];
    for (const tc of kids(tr, "tc")) {
      const tcPr = kid(tc, "tcPr");
      const fill = (await readFillFromPr(tcPr, ctx, pkg, basePart, rels)) ?? { kind: "none" as const };
      const levels: LevelStyle[] = [];
      const body = readTextBody(kid(tc, "txBody"), ctx, levels, {
        sizePt: 14,
        color: ctx.theme[ctx.clrMap.tx1 ?? "dk1"] ?? BLACK,
        font: mapFont("Calibri"),
      });
      row.push({
        body: body ?? undefined,
        fill,
        spanH: attr(tcPr, "gridSpan") ? Number(attr(tcPr, "gridSpan")) : 1,
        spanV: attr(tcPr, "rowSpan") ? Number(attr(tcPr, "rowSpan")) : 1,
        isHeader: false,
      });
    }
    cells.push(row);
  }
  const tblPr = kid(tbl, "tblPr");
  return {
    kind: "table",
    xf,
    colW,
    rowH,
    cells,
    firstRow: attrBool(tblPr, "firstRow", true),
    bandRow: attrBool(tblPr, "bandRow", false),
  };
}

/* ============================================================== helpers */

export function shapePlainText(s: Shape): string {
  if (s.kind === "group") return s.children.map(shapePlainText).find(Boolean) ?? "";
  if (!("text" in s) || !s.text) return "";
  return s.text.paras
    .map((p) => p.runs.map((r) => r.text).join(""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function groupBBox(children: Shape[]): XForm {
  let minX = Infinity,
    minY = Infinity,
    maxX = -Infinity,
    maxY = -Infinity;
  for (const c of children) {
    minX = Math.min(minX, c.xf.x);
    minY = Math.min(minY, c.xf.y);
    maxX = Math.max(maxX, c.xf.x + c.xf.w);
    maxY = Math.max(maxY, c.xf.y + c.xf.h);
  }
  if (!Number.isFinite(minX)) return { x: 0, y: 0, w: 0, h: 0, rot: 0, flipH: false, flipV: false };
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY, rot: 0, flipH: false, flipV: false };
}
