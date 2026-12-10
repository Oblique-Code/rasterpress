/**
 * PDF toolkit — merge, split, extract, rotate, re-order, page numbers,
 * watermark and rasterise-to-compress.
 *
 * All of it is vector-preserving except `compressPdf`, which intentionally
 * throws away text to shrink scanned/photo-heavy documents; the UI says so.
 */

import { renderPageImage, type PDFDocument as PDFDocumentProxy } from "./pdf";

/* ------------------------------------------------------------------ load */

export interface KitPdf {
  id: string;
  name: string;
  bytes: Uint8Array;
  /** original file size, for the "saved X%" read-out */
  size: number;
  pages: number;
}

export async function readKitPdf(file: File, id: string): Promise<KitPdf> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const { PDFDocument: PdfLib } = await import("pdf-lib");
  const doc = await PdfLib.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  return { id, name: file.name, bytes, size: file.size, pages: doc.getPageCount() };
}

export function toBlob(bytes: Uint8Array): Blob {
  const copy = bytes.slice().buffer as ArrayBuffer;
  return new Blob([copy], { type: "application/pdf" });
}

/* ---------------------------------------------------------------- ranges */

/**
 * "1-3, 5, 8-" against a 10 page document → [1,2,3,5,6,7,8,9,10]
 * Returns an empty array when nothing matches.
 */
export function parsePageRanges(spec: string, total: number): number[] {
  const out: number[] = [];
  const seen = new Set<number>();
  for (const chunk of spec.split(/[,;]+/)) {
    const part = chunk.trim();
    if (!part) continue;
    const range = part.match(/^(\d+)?\s*(?:-|–|to)\s*(\d+)?$/i);
    const single = part.match(/^\d+$/);
    if (single) {
      const n = Number(single[0]);
      if (n >= 1 && n <= total && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
      continue;
    }
    if (range) {
      const from = range[1] ? Number(range[1]) : 1;
      const to = range[2] ? Number(range[2]) : total;
      if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) continue;
      for (let n = Math.max(1, from); n <= Math.min(total, to); n++) {
        if (!seen.has(n)) {
          seen.add(n);
          out.push(n);
        }
      }
      continue;
    }
    if (/^last$/i.test(part) && total > 0 && !seen.has(total)) {
      seen.add(total);
      out.push(total);
    }
  }
  return out;
}

/** "1-2,3-4,5-" style chunking used by the split operation */
export function splitGroups(spec: string, total: number): number[][] {
  const groups: number[][] = [];
  for (const chunk of spec.split(/[,;]+/)) {
    const part = chunk.trim();
    if (!part) continue;
    const range = part.match(/^(\d+)\s*(?:-|–|to)\s*(\d+)?$/i);
    if (range) {
      const from = Number(range[1]);
      const to = range[2] ? Number(range[2]) : total;
      if (from <= to) groups.push(Array.from({ length: Math.min(to, total) - from + 1 }, (_, i) => from + i));
    } else if (/^\d+$/.test(part)) {
      const n = Number(part);
      if (n >= 1 && n <= total) groups.push([n]);
    }
  }
  return groups;
}

/* ----------------------------------------------------------------- merge */

export interface MergeOptions {
  /** pages to take from each document, 1-based; defaults to everything */
  pick?: Record<string, number[]>;
  /** quarter turns applied to every page of a document */
  turn?: Record<string, number>;
  /** global order of the documents */
  order?: string[];
  removeBlankPages?: boolean;
}

export async function mergePdfs(pdfs: KitPdf[], opts: MergeOptions = {}): Promise<Uint8Array> {
  const { PDFDocument: PdfLib, degrees } = await import("pdf-lib");
  const out = await PdfLib.create();
  out.setProducer("Rasterpress — client-side PDF merger");

  const order = opts.order?.length ? opts.order : pdfs.map((p) => p.id);
  const byId = new Map(pdfs.map((p) => [p.id, p]));

  for (const id of order) {
    const src = byId.get(id);
    if (!src) continue;
    const doc = await PdfLib.load(src.bytes, { ignoreEncryption: true, updateMetadata: false });
    // pick lists are 1-based, like every other page number in this toolkit
    const want = opts.pick?.[id]?.length ? opts.pick[id]!.map((n) => n - 1) : doc.getPageIndices();
    const turn = opts.turn?.[id] ?? 0;
    for (const index of want) {
      if (index < 0 || index >= doc.getPageCount()) continue;
      const [copied] = await out.copyPages(doc, [index]);
      if (turn) copied.setRotation(degrees((copied.getRotation().angle + turn) % 360));
      out.addPage(copied);
    }
  }

  if (out.getPageCount() === 0) throw new Error("Nothing to merge — select at least one page.");
  return out.save();
}

/* ---------------------------------------------------------------- modify */

export interface EditOptions {
  /** page order to keep, 1-based */
  keep?: number[];
  /** extra quarter turns, keyed by 1-based original page number */
  turn?: Record<number, number>;
}

export async function editPdf(pdf: KitPdf, opts: EditOptions): Promise<Uint8Array> {
  const { PDFDocument: PdfLib, degrees } = await import("pdf-lib");
  const src = await PdfLib.load(pdf.bytes, { ignoreEncryption: true, updateMetadata: false });
  const out = await PdfLib.create();
  out.setProducer("Rasterpress — client-side PDF editor");

  const keep = opts.keep?.length ? opts.keep : Array.from({ length: src.getPageCount() }, (_, i) => i + 1);
  const indices: number[] = [];
  const turns: number[] = [];
  for (const n of keep) {
    if (n < 1 || n > src.getPageCount()) continue;
    indices.push(n - 1);
    turns.push(((opts.turn?.[n] ?? 0) % 360 + 360) % 360);
  }
  if (!indices.length) throw new Error("Select at least one page.");

  const copied = await out.copyPages(src, indices);
  copied.forEach((page, i) => {
    if (turns[i]) page.setRotation(degrees((page.getRotation().angle + turns[i]) % 360));
    out.addPage(page);
  });
  return out.save();
}

/** one PDF per group of pages — the "split" operation */
export async function splitPdf(pdf: KitPdf, groups: number[][], stem: string): Promise<{ name: string; bytes: Uint8Array }[]> {
  const out: { name: string; bytes: Uint8Array }[] = [];
  for (let i = 0; i < groups.length; i++) {
    const bytes = await editPdf(pdf, { keep: groups[i] });
    out.push({ name: `${stem}-part-${i + 1}.pdf`, bytes });
  }
  return out;
}

/* --------------------------------------------------------------- stamps */

export type StampPosition = "bottom-center" | "bottom-right" | "bottom-left" | "top-center" | "top-right" | "top-left";

export interface StampOptions {
  /** literal text, or a token: {PAGE} {PAGES} {FILE} */
  text: string;
  size: number;
  marginPt: number;
  position: StampPosition;
  color: [number, number, number];
  opacity: number;
  startAt: number;
  /** draw on the front of the page (false) or behind the content (true is not supported → always front) */
  skipFirst?: number;
}

export async function stampPdf(pdf: KitPdf, opts: StampOptions): Promise<Uint8Array> {
  const { PDFDocument: PdfLib, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PdfLib.load(pdf.bytes, { ignoreEncryption: true, updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const total = doc.getPageCount();

  const clean = (value: string) =>
    // the 14 standard fonts are WinAnsi only — drop anything they cannot encode
    // eslint-disable-next-line no-control-regex
    value.replace(/[^\x20-\x7e\u00a0-\u00ff]/g, " ");

  doc.getPages().forEach((page, i) => {
    if (opts.skipFirst && i < opts.skipFirst) return;
    const n = i + 1;
    const text = clean(
      opts.text
        .replace(/\{page\}/gi, String(n + opts.startAt - 1))
        .replace(/\{pages?\s*of\s*\{?total\}?\}/gi, `${n} / ${total}`)
        .replace(/\{total\}/gi, String(total))
        .replace(/\{file\}/gi, pdf.name.replace(/\.pdf$/i, "")),
    );
    const { width: pw, height: ph } = page.getSize();
    const width = font.widthOfTextAtSize(text, opts.size);
    const height = font.heightAtSize(opts.size);

    const at: Record<StampPosition, [number, number]> = {
      "bottom-center": [(pw - width) / 2, opts.marginPt],
      "bottom-right": [pw - width - opts.marginPt, opts.marginPt],
      "bottom-left": [opts.marginPt, opts.marginPt],
      "top-center": [(pw - width) / 2, ph - height - opts.marginPt],
      "top-right": [pw - width - opts.marginPt, ph - height - opts.marginPt],
      "top-left": [opts.marginPt, ph - height - opts.marginPt],
    };
    const [x, y] = at[opts.position];
    page.drawText(text, {
      x,
      y,
      size: opts.size,
      font,
      color: rgb(opts.color[0], opts.color[1], opts.color[2]),
      opacity: Math.max(0.02, Math.min(1, opts.opacity)),
    });
  });

  return doc.save();
}

/* ------------------------------------------------------------- compress */

export interface PageRaster {
  /** encoded JPEG */
  bytes: Uint8Array;
  width: number;
  height: number;
  /** original media box, in points */
  pageW: number;
  pageH: number;
}

export type PageRasterizer = (pageNum: number) => Promise<PageRaster>;

/**
 * Turn a loaded pdf.js document into a rasteriser. Pages keep their own media
 * box, so the flattened file still prints at the original size.
 */
export function pdfjsRasterizer(doc: PDFDocumentProxy, scale: number, quality: number): PageRasterizer {
  return async (pageNum) => {
    const page = await doc.getPage(pageNum);
    const base = page.getViewport({ scale: 1 });
    const { blob, width, height } = await renderPageImage(doc, pageNum, scale, "jpeg", quality);
    page.cleanup();
    return { bytes: new Uint8Array(await blob.arrayBuffer()), width, height, pageW: base.width, pageH: base.height };
  };
}

export interface CompressOptions {
  /** rasterise scale — 1 ≈ 72 dpi, 2 ≈ 144 dpi */
  scale: number;
  quality: number;
  /** keep each page's original media box (true) or use the raster's pixels (false) */
  keepPageSize: boolean;
  /** page numbers to process, defaults to all */
  pages?: number[];
}

export interface CompressReport {
  bytes: Uint8Array;
  before: number;
  after: number;
  pixels: string;
  pages: number;
}

/**
 * Flatten a PDF to JPEG pages. Effective on scans and exported slide decks;
 * a text-only PDF can end up bigger, and text stops being selectable — the UI
 * has to say so.
 */
export async function compressPdf(
  input: Uint8Array,
  opts: CompressOptions,
  rasterize: PageRasterizer,
  onProgress?: (done: number, total: number) => void,
): Promise<CompressReport> {
  const { PDFDocument: PdfLib } = await import("pdf-lib");
  const target = await PdfLib.create();
  target.setProducer("Rasterpress — client-side PDF compressor");

  const list = opts.pages?.length ? opts.pages : Array.from({ length: await pageCount(input) }, (_, i) => i + 1);
  let maxW = 0;
  let maxH = 0;

  for (let i = 0; i < list.length; i++) {
    const shot = await rasterize(list[i]);
    const embedded = await target.embedJpg(shot.bytes);
    const w = opts.keepPageSize ? shot.pageW : shot.width;
    const h = opts.keepPageSize ? shot.pageH : shot.height;
    const page = target.addPage([w, h]);
    page.drawImage(embedded, { x: 0, y: 0, width: w, height: h });
    maxW = Math.max(maxW, shot.width);
    maxH = Math.max(maxH, shot.height);
    onProgress?.(i + 1, list.length);
    if (typeof navigator !== "undefined" && i % 2 === 1) await new Promise((r) => setTimeout(r, 0));
  }

  const bytes = await target.save();
  return { bytes, before: input.length, after: bytes.length, pixels: `${maxW} × ${maxH}`, pages: list.length };
}

/** page count through pdf-lib, which never needs a canvas */
export async function pageCount(bytes: Uint8Array): Promise<number> {
  const { PDFDocument: PdfLib } = await import("pdf-lib");
  const doc = await PdfLib.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  return doc.getPageCount();
}

/* ----------------------------------------------------------------- misc */

export function pdfBaseName(name: string): string {
  const base = name.replace(/\.pdf$/i, "").trim() || "document";
  return base.replace(/[^\w\- ]+/g, "").replace(/\s+/g, "-").slice(0, 60);
}

export async function zipPdfs(
  items: { name: string; bytes: Uint8Array }[],
  onProgress?: (pct: number) => void,
): Promise<Blob> {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  for (const item of items) zip.file(item.name, item.bytes);
  return zip.generateAsync({ type: "blob", compression: "STORE" }, (meta) => onProgress?.(meta.percent));
}
