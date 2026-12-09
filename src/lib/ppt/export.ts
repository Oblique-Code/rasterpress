/**
 * Presentation → PDF pipeline.
 *
 * 1. sniff the file (zip container = .pptx, OLE2 container = legacy .ppt)
 * 2. parse it into the neutral model (./pptx or ./ppt97)
 * 3. rasterise the chosen slides onto canvases
 * 4. wrap those rasters in a real PDF whose page size equals the slide size,
 *    so the document prints at the correct physical dimensions.
 */

import { canvasHost, type CanvasLike } from "./host";
import { drawSlide, prepareImages, type ImageMap } from "./draw";
import { loadPptx } from "./pptx";
import { loadPpt } from "./ppt97";
import type { PptDeck, PptSlide } from "./types";

export type PptFormat = "jpeg" | "png";

export interface PdfOptions {
  /** device pixels per PostScript point — 2 ≈ 144 dpi, 3 ≈ 216 dpi */
  pxPerPt: number;
  format: PptFormat;
  /** 0..1, JPEG only */
  quality: number;
  /** "match" keeps the slide size as PDF page size */
  pageSize: "match" | "a4-landscape" | "a4" | "letter" | "letter-landscape";
  marginPt: number;
}

export const PAGE_SIZES: Record<
  Exclude<PdfOptions["pageSize"], "match"> | "match",
  { w: number; h: number; label: string; hint: string }
> = {
  match: { w: 0, h: 0, label: "MATCH SLIDES", hint: "Keep the deck's own page size" },
  "a4-landscape": { w: 841.89, h: 595.28, label: "A4 ↔", hint: "A4 landscape with margins" },
  a4: { w: 595.28, h: 841.89, label: "A4", hint: "A4 portrait with margins" },
  letter: { w: 612, h: 792, label: "US LETTER", hint: "Letter portrait with margins" },
  "letter-landscape": { w: 792, h: 612, label: "LETTER ↔", hint: "Letter landscape with margins" },
};

/* --------------------------------------------------------------- sniff */

export type Container = "pptx" | "ppt" | "pdf" | "unknown";

export function containerOf(bytes: Uint8Array): Container {
  if (bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) return "pptx"; // PK zip
  if (bytes.length > 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) return "ppt";
  if (bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return "pdf";
  return "unknown";
}

export async function loadPresentation(bytes: ArrayBuffer | Uint8Array, name = ""): Promise<PptDeck> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const kind = containerOf(view);
  if (kind === "pptx") return loadPptx(bytes);
  if (kind === "ppt") return loadPpt(bytes);
  if (kind === "pdf")
    throw new Error("That is a PDF — this tool goes the other way: drop a .pptx or .ppt presentation.");
  const ext = /\.pptx$/i.test(name) ? "pptx" : "ppt";
  try {
    return ext === "pptx" ? await loadPptx(bytes) : await loadPpt(bytes);
  } catch {
    throw new Error("Unrecognised presentation. Supported formats: .pptx (PowerPoint 2007+) and .ppt (97–2003).");
  }
}

export function friendlyPptError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (/password|encrypt/i.test(msg)) return "This presentation is password-protected. Remove the password and try again.";
  if (/Not an OLE2|PowerPoint Document/i.test(msg))
    return "This .ppt file is damaged or write-protected in a way the browser reader can't parse. Open it in PowerPoint and save as .pptx, then try again.";
  if (/zip|Corrupted|unsupported compression/i.test(msg))
    return "The .pptx package could not be unzipped — the file may be truncated or still downloading.";
  return msg || "Something went wrong while reading that presentation.";
}

/* ------------------------------------------------------------ rendering */

export interface SlideImage {
  bytes: Uint8Array;
  width: number;
  height: number;
  mime: "image/jpeg" | "image/png";
}

function canvasToBytes(canvas: CanvasLike, format: PptFormat, quality: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const mime = format === "png" ? "image/png" : "image/jpeg";
    if (typeof canvas.toBlob === "function") {
      canvas.toBlob(
        (blob) => {
          if (!blob) return reject(new Error("Canvas encoding failed"));
          blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)), reject);
        },
        mime,
        format === "png" ? undefined : quality,
      );
      return;
    }
    if (typeof canvas.toBuffer === "function") {
      try {
        resolve(new Uint8Array(canvas.toBuffer(mime, quality)));
      } catch (e) {
        reject(e);
      }
      return;
    }
    reject(new Error("No canvas encoder available in this environment"));
  });
}

export async function renderSlideImage(
  deck: PptDeck,
  slide: PptSlide,
  images: ImageMap,
  opts: Pick<PdfOptions, "pxPerPt" | "format" | "quality">,
): Promise<SlideImage> {
  const host = canvasHost();
  const w = Math.max(1, Math.round(deck.wPt * opts.pxPerPt));
  const h = Math.max(1, Math.round(deck.hPt * opts.pxPerPt));
  const canvas = host.create(w, h);
  const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  drawSlide(deck, slide, ctx, { pxPerPt: opts.pxPerPt, images, slideNo: slide.index + 1 });
  const bytes = await canvasToBytes(canvas, opts.format, opts.quality);
  canvas.width = 0;
  canvas.height = 0;
  return { bytes, width: w, height: h, mime: opts.format === "png" ? "image/png" : "image/jpeg" };
}

/** data URL preview for the on-screen slide grid */
export async function renderSlideThumb(
  deck: PptDeck,
  slide: PptSlide,
  images: ImageMap,
  targetWidth = 560,
): Promise<string> {
  const host = canvasHost();
  const pxPerPt = Math.max(0.4, targetWidth / deck.wPt);
  const w = Math.max(1, Math.round(deck.wPt * pxPerPt));
  const h = Math.max(1, Math.round(deck.hPt * pxPerPt));
  const canvas = host.create(w, h);
  const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  drawSlide(deck, slide, ctx, { pxPerPt, images, slideNo: slide.index + 1 });
  const url = (canvas as unknown as { toDataURL: (t: string) => string }).toDataURL("image/png");
  canvas.width = 0;
  canvas.height = 0;
  return url;
}

/* ----------------------------------------------------------- PDF export */

export interface PdfResult {
  blob: Blob;
  bytes: Uint8Array;
  pages: number;
  widthPt: number;
  heightPt: number;
}

export async function deckToPdf(
  deck: PptDeck,
  slides: PptSlide[],
  images: ImageMap,
  opts: PdfOptions,
  meta: { title?: string; author?: string } = {},
  onProgress?: (done: number, total: number) => void,
): Promise<PdfResult> {
  const { PDFDocument: PdfLibDocument } = await import("pdf-lib");
  const pdf = await PdfLibDocument.create();
  pdf.setProducer("Rasterpress — client-side PPT to PDF converter");
  if (meta.title) pdf.setTitle(meta.title);
  if (meta.author) pdf.setAuthor(meta.author);
  pdf.setCreationDate(new Date());

  const page = pageSizeFor(deck, opts);
  for (let i = 0; i < slides.length; i++) {
    const img = await renderSlideImage(deck, slides[i], images, opts);
    const embedded =
      img.mime === "image/png" ? await pdf.embedPng(img.bytes) : await pdf.embedJpg(img.bytes);
    const p = pdf.addPage([page.w, page.h]);
    const avail = { w: page.w - opts.marginPt * 2, h: page.h - opts.marginPt * 2 };
    const k = Math.min(avail.w / img.width, avail.h / img.height);
    const drawW = img.width * k;
    const drawH = img.height * k;
    p.drawImage(embedded, {
      x: (page.w - drawW) / 2,
      y: (page.h - drawH) / 2,
      width: drawW,
      height: drawH,
    });
    onProgress?.(i + 1, slides.length);
    // let the UI breathe between pages
    if (typeof navigator !== "undefined" && i % 3 === 2) await new Promise((r) => setTimeout(r, 0));
  }

  const bytes = await pdf.save();
  const blob =
    typeof Blob !== "undefined"
      ? new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/pdf" })
      : (undefined as unknown as Blob);
  return { blob, bytes, pages: slides.length, widthPt: page.w, heightPt: page.h };
}

function pageSizeFor(deck: PptDeck, opts: PdfOptions): { w: number; h: number } {
  if (opts.pageSize === "match") return { w: deck.wPt, h: deck.hPt };
  const preset = PAGE_SIZES[opts.pageSize];
  // honour the deck's own orientation when the preset disagrees
  if (deck.wPt >= deck.hPt && preset.w < preset.h) return { w: preset.h, h: preset.w };
  if (deck.wPt < deck.hPt && preset.w > preset.h) return { w: preset.h, h: preset.w };
  return { w: preset.w, h: preset.h };
}

/** re-open a produced PDF with pdf-lib — used by the test harness */
export async function pdfPageCount(bytes: Uint8Array): Promise<number> {
  const { PDFDocument: PdfLibDocument } = await import("pdf-lib");
  const doc = await PdfLibDocument.load(bytes);
  return doc.getPageCount();
}

export { prepareImages };
