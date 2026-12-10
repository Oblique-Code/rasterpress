/**
 * Images → PDF.
 *
 * The interesting part is that we almost never re-encode: a JPEG that only
 * needs scaling is handed to pdf-lib as the original bytes, so a 4 MB phone
 * photo becomes a 4 MB PDF page with zero quality loss and no canvas work.
 * Only images that must be rotated, cropped or converted go through a canvas.
 */

import { PAGE_PRESETS, orientTo, pxToPt, type PageKey } from "./pages";
import {
  canvasToBytes,
  canvasToDataURL,
  fitWithin,
  paintImage,
  releaseCanvas,
  type RasterFormat,
} from "./raster";
import { canvasHost } from "./ppt/host";
import { sniffImage } from "./ppt/pptx";
import type { ImageAsset } from "./ppt/types";

export interface ImgSource {
  id: string;
  name: string;
  bytes: Uint8Array;
  mime: string;
  width: number;
  height: number;
  /** quarter turns applied by the user */
  turn: 0 | 90 | 180 | 270;
}

export interface ImgPdfOptions {
  pageSize: PageKey;
  orientation: "auto" | "portrait" | "landscape";
  marginPt: number;
  fit: "contain" | "cover";
  /** encoding used when a page must be rasterised */
  format: RasterFormat extends "webp" ? "jpeg" | "png" : "jpeg" | "png";
  quality: number;
  /** downscale anything larger than this many pixels on its long edge */
  maxSide: number | null;
}

export interface ImgPdfResult {
  blob: Blob;
  bytes: Uint8Array;
  pages: number;
  /** how many pages were embedded without re-encoding */
  passthrough: number;
}

/* --------------------------------------------------------------- intake */

/** read a dropped file into an embeddable source, or null if it is not an image */
export async function readImageFile(file: File, id: string): Promise<ImgSource | null> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length < 16) return null;
  let asset = sniffImage(bytes, file.name);
  if (!asset) {
    // webp/avif/heic variants we cannot sniff: let the platform decoder answer
    asset = await canvasHost()
      .decode({ bytes, mime: file.type || "image/*", width: 0, height: 0 })
      .then((d) => (d ? { bytes, mime: file.type || "image/*", width: d.width, height: d.height } : null));
    if (!asset) return null;
  }
  return {
    id,
    name: file.name,
    bytes,
    mime: asset.mime,
    width: asset.width || 0,
    height: asset.height || 0,
    turn: 0,
  };
}

/* ---------------------------------------------------------------- layout */

function effectiveSize(img: ImgSource) {
  const swap = img.turn === 90 || img.turn === 270;
  const w = swap ? img.height || img.width : img.width;
  const h = swap ? img.width || img.height : img.height;
  return { w: w || 1, h: h || 1 };
}

export function pageFor(img: ImgSource, opts: ImgPdfOptions): { w: number; h: number } {
  const eff = effectiveSize(img);
  const wide = eff.w > eff.h;
  if (opts.pageSize === "match") {
    const base = { w: pxToPt(eff.w), h: pxToPt(eff.h) };
    if (opts.orientation === "portrait" && base.w > base.h) return { w: base.h, h: base.w };
    if (opts.orientation === "landscape" && base.w < base.h) return { w: base.h, h: base.w };
    return base;
  }
  const preset = PAGE_PRESETS[opts.pageSize];
  if (opts.orientation === "portrait")
    return { w: Math.min(preset.w, preset.h), h: Math.max(preset.w, preset.h) };
  if (opts.orientation === "landscape")
    return { w: Math.max(preset.w, preset.h), h: Math.min(preset.w, preset.h) };
  return orientTo(preset, wide);
}

/** drawn rectangle for one image, in points, already inside the margins */
function boxFor(img: ImgSource, opts: ImgPdfOptions) {
  const page = pageFor(img, opts);
  const avail = { w: Math.max(1, page.w - opts.marginPt * 2), h: Math.max(1, page.h - opts.marginPt * 2) };
  const eff = effectiveSize(img);
  const k =
    opts.fit === "cover" ? Math.max(avail.w / eff.w, avail.h / eff.h) : Math.min(avail.w / eff.w, avail.h / eff.h);
  return { page, avail, draw: { w: eff.w * k, h: eff.h * k } };
}

/* ------------------------------------------------------------- assembling */

const DIRECT: Record<string, "jpg" | "png"> = { "image/jpeg": "jpg", "image/png": "png" };

export async function imagesToPdf(
  images: ImgSource[],
  opts: ImgPdfOptions,
  onProgress?: (done: number, total: number) => void,
): Promise<ImgPdfResult> {
  const { PDFDocument: PdfLib } = await import("pdf-lib");
  const pdf = await PdfLib.create();
  pdf.setProducer("Rasterpress — client-side image to PDF converter");
  pdf.setCreationDate(new Date());

  let passthrough = 0;

  for (let i = 0; i < images.length; i++) {
    const img = images[i];
    const { page, draw } = boxFor(img, opts);
    const p = pdf.addPage([page.w, page.h]);

    const kind = DIRECT[img.mime];
    const needsCanvas =
      !kind ||
      img.turn !== 0 ||
      opts.fit === "cover" ||
      (opts.maxSide !== null && Math.max(img.width, img.height) > opts.maxSide);

    if (!needsCanvas && kind) {
      // original bytes, untouched
      const embedded = kind === "jpg" ? await pdf.embedJpg(img.bytes) : await pdf.embedPng(img.bytes);
      p.drawImage(embedded, {
        x: (page.w - draw.w) / 2,
        y: (page.h - draw.h) / 2,
        width: draw.w,
        height: draw.h,
      });
      passthrough += 1;
    } else {
      // rotated, cropped or downsampled: bake the pixels first, then centre them
      const raster = await rasterise(img, draw, opts);
      const embedded = opts.format === "png" ? await pdf.embedPng(raster) : await pdf.embedJpg(raster);
      p.drawImage(embedded, {
        x: (page.w - draw.w) / 2,
        y: (page.h - draw.h) / 2,
        width: draw.w,
        height: draw.h,
      });
    }
    onProgress?.(i + 1, images.length);
    if (typeof navigator !== "undefined" && i % 4 === 3) await new Promise((r) => setTimeout(r, 0));
  }

  const bytes = await pdf.save();
  const blob =
    typeof Blob !== "undefined"
      ? new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/pdf" })
      : (undefined as unknown as Blob);
  return { blob, bytes, pages: images.length, passthrough };
}

/** rotate / crop / downscale a source through a canvas and return encoded bytes */
async function rasterise(
  img: ImgSource,
  draw: { w: number; h: number },
  opts: ImgPdfOptions,
): Promise<Uint8Array> {
  const host = canvasHost();
  // two device pixels per point keeps screenshots crisp without inflating photos
  const target = fitWithin(Math.round(draw.w * 2), Math.round(draw.h * 2), opts.maxSide ?? 4200);
  const canvas = host.create(target.w, target.h);
  const asset: ImageAsset = { bytes: img.bytes, mime: img.mime, width: img.width, height: img.height };
  const ok = await paintImage(canvas, asset, {
    turn: img.turn,
    fit: opts.fit,
    background: opts.format === "jpeg" ? "#ffffff" : null,
  });
  if (!ok) {
    releaseCanvas(canvas);
    throw new Error(`Could not decode ${img.name}`);
  }
  const bytes = await canvasToBytes(canvas, opts.format, opts.quality);
  releaseCanvas(canvas);
  return bytes;
}

/** preview data URL for the picker grid (small, PNG so alpha survives) */
export async function imagePreview(img: ImgSource, targetWidth = 480): Promise<string> {
  const host = canvasHost();
  const eff = effectiveSize(img);
  const scale = Math.min(1, targetWidth / (eff.w || targetWidth));
  const canvas = host.create(Math.max(1, Math.round(eff.w * scale)), Math.max(1, Math.round(eff.h * scale)));
  const asset: ImageAsset = { bytes: img.bytes, mime: img.mime, width: img.width, height: img.height };
  const ok = await paintImage(canvas, asset, { turn: img.turn, fit: "contain", background: "#ffffff" });
  if (!ok) throw new Error("decode failed");
  const url = await canvasToDataURL(canvas);
  releaseCanvas(canvas);
  return url;
}

export function imageBaseName(name: string): string {
  const base = name.replace(/\.[a-z0-9]+$/i, "").trim() || "image";
  return base.replace(/[^\w\- ]+/g, "").replace(/\s+/g, "-").slice(0, 60);
}

/* ---------------------------------------------------------- re-encoding */

export interface Converted {
  name: string;
  blob: Blob;
  bytes: Uint8Array;
  width: number;
  height: number;
  mime: string;
  from: number;
  to: number;
}

const MIME_EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const MIME_OF: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

/** convert / resize / recompress one image — the "shrink this photo" path */
export async function convertImage(
  img: ImgSource,
  opts: { format: "jpeg" | "png" | "webp"; quality: number; maxSide: number | null; turn?: number },
): Promise<Converted> {
  const host = canvasHost();
  const swap = (opts.turn ?? 0) % 180 !== 0;
  const target = fitWithin(img.width || 1200, img.height || 900, opts.maxSide ?? null);
  const canvas = host.create(swap ? target.h : target.w, swap ? target.w : target.h);
  const ok = await paintImage(canvas, { bytes: img.bytes, mime: img.mime, width: img.width, height: img.height }, {
    turn: opts.turn ?? 0,
    fit: "stretch",
    background: opts.format === "jpeg" ? "#ffffff" : null,
  });
  if (!ok) {
    releaseCanvas(canvas);
    throw new Error(`Could not decode ${img.name}`);
  }
  const bytes = await canvasToBytes(canvas, opts.format, opts.quality);
  const width = canvas.width;
  const height = canvas.height;
  releaseCanvas(canvas);
  const mime = MIME_OF[opts.format];
  const blob = typeof Blob !== "undefined" ? new Blob([bytes.slice().buffer as ArrayBuffer], { type: mime }) : (undefined as unknown as Blob);
  return {
    name: `${imageBaseName(img.name)}.${MIME_EXT[mime] ?? opts.format}`,
    blob,
    bytes,
    width,
    height,
    mime,
    from: img.bytes.length,
    to: bytes.length,
  };
}

export async function zipImages(files: Array<{ name: string; bytes: Uint8Array }>, onProgress?: (pct: number) => void): Promise<Blob> {
  const JSZip = (await import("jszip")).default;
  const zip = new JSZip();
  const used = new Set<string>();
  for (const f of files) {
    let name = f.name;
    let n = 2;
    while (used.has(name)) name = f.name.replace(/(\.[a-z0-9]+)$/i, `-${n++}$1`);
    used.add(name);
    zip.file(name, f.bytes);
  }
  return zip.generateAsync({ type: "blob", compression: "STORE" }, (meta) => onProgress?.(meta.percent));
}

