/**
 * Deck → image files.
 *
 * The slide press already rasterises every slide to embed it in a PDF, so a
 * "PPTX to JPG" export is the same pixels without the PDF wrapper — useful for
 * thumbnails, web heroes and slide decks that need to live in an image gallery.
 */

import { canvasHost } from "./host";
import { drawSlide, type ImageMap } from "./draw";
import { canvasToBytes, releaseCanvas, type RasterFormat } from "../raster";
import type { PptDeck, PptSlide } from "./types";

export interface DeckImageOptions {
  pxPerPt: number;
  format: RasterFormat;
  quality: number;
}

export interface DeckImageFile {
  name: string;
  bytes: Uint8Array;
  blob: Blob;
  width: number;
  height: number;
  mime: string;
}

const MIME: Record<RasterFormat, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

const EXT: Record<RasterFormat, string> = { jpeg: "jpg", png: "png", webp: "webp" };

export async function renderDeckImage(
  deck: PptDeck,
  slide: PptSlide,
  images: ImageMap,
  opts: DeckImageOptions,
): Promise<DeckImageFile> {
  const host = canvasHost();
  const w = Math.max(1, Math.round(deck.wPt * opts.pxPerPt));
  const h = Math.max(1, Math.round(deck.hPt * opts.pxPerPt));
  const canvas = host.create(w, h);
  const ctx = canvas.getContext("2d") as unknown as CanvasRenderingContext2D;
  // JPEG and WebP have no alpha channel — give them a page to sit on
  if (opts.format === "png") ctx.clearRect(0, 0, w, h);
  else {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
  }
  drawSlide(deck, slide, ctx, { pxPerPt: opts.pxPerPt, images, slideNo: slide.index + 1, paintBg: opts.format === "png" ? false : true });
  const bytes = await canvasToBytes(canvas, opts.format, opts.quality);
  releaseCanvas(canvas);

  const name = `slide-${String(slide.index + 1).padStart(2, "0")}.${EXT[opts.format]}`;
  const mime = MIME[opts.format];
  const blob = typeof Blob !== "undefined" ? new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime }) : (undefined as unknown as Blob);
  return { name, bytes, blob, width: w, height: h, mime };
}

export async function deckToImages(
  deck: PptDeck,
  slides: PptSlide[],
  images: ImageMap,
  opts: DeckImageOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<DeckImageFile[]> {
  const out: DeckImageFile[] = [];
  for (let i = 0; i < slides.length; i++) {
    out.push(await renderDeckImage(deck, slides[i], images, opts));
    onProgress?.(i + 1, slides.length);
    if (typeof navigator !== "undefined" && i % 3 === 2) await new Promise((r) => setTimeout(r, 0));
  }
  return out;
}

export async function zipDeckImages(files: DeckImageFile[], onProgress?: (pct: number) => void): Promise<Blob> {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  for (const f of files) zip.file(f.name, f.bytes);
  return zip.generateAsync({ type: "blob", compression: "STORE" }, (meta) => onProgress?.(meta.percent));
}
