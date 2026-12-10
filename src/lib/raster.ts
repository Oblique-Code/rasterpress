/**
 * Small raster helpers shared by every tool that draws into a canvas.
 *
 * They go through the `canvasHost()` seam in lib/ppt/host so the exact same
 * code runs in the browser and inside the node test harness (which installs a
 * @napi-rs/canvas host).
 */

import { canvasHost, type CanvasLike } from "./ppt/host";
import type { ImageAsset } from "./ppt/types";

export type RasterFormat = "jpeg" | "png" | "webp";

export const RASTER_MIME: Record<RasterFormat, string> = {
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/** does this browser agree it can encode the format? (Safari has no WebP encoder in older builds) */
export function canEncode(format: RasterFormat): boolean {
  try {
    const c = canvasHost().create(1, 1) as CanvasLike & { toDataURL?: (t?: string) => string };
    if (typeof c.toDataURL !== "function") return true;
  } catch {
    /* no host installed yet — assume yes */
  }
  if (typeof document === "undefined") return true;
  try {
    const c = document.createElement("canvas");
    c.width = 1;
    c.height = 1;
    return c.toDataURL(RASTER_MIME[format]).startsWith(`data:${RASTER_MIME[format]}`);
  } catch {
    return false;
  }
}

/** encode a canvas to bytes, whatever canvas implementation is installed */
export async function canvasToBytes(
  canvas: CanvasLike,
  format: RasterFormat,
  quality = 0.9,
): Promise<Uint8Array> {
  const mime = RASTER_MIME[format];
  const withMime = canvas as CanvasLike & {
    toBlob?: (cb: (b: Blob | null) => void, type?: string, q?: number) => void;
    toBuffer?: (type?: string, q?: number) => Uint8Array | ArrayBuffer;
    toDataURL?: (type?: string, q?: number) => string;
  };

  if (typeof withMime.toBlob === "function") {
    const blob = await new Promise<Blob | null>((resolve) =>
      withMime.toBlob!(resolve, mime, format === "png" ? undefined : quality),
    );
    if (!blob) throw new Error("Canvas encoding failed");
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof withMime.toBuffer === "function") {
    const buf = withMime.toBuffer(mime, format === "png" ? undefined : quality);
    return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  }
  if (typeof withMime.toDataURL === "function") {
    const url = withMime.toDataURL(mime, format === "png" ? undefined : quality);
    const b64 = url.slice(url.indexOf(",") + 1);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  throw new Error("No canvas encoder available in this environment");
}

/** data URL preview, used by the pickers' thumbnails */
export async function canvasToDataURL(canvas: CanvasLike): Promise<string> {
  const withUrl = canvas as CanvasLike & { toDataURL?: (type?: string) => string };
  if (typeof withUrl.toDataURL === "function") return withUrl.toDataURL("image/png");
  const bytes = await canvasToBytes(canvas, "png");
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return `data:image/png;base64,${btoa(bin)}`;
}

/** free the backing store of a canvas we are done with */
export function releaseCanvas(canvas: CanvasLike) {
  try {
    canvas.width = 0;
    canvas.height = 0;
  } catch {
    /* ignore */
  }
}

/**
 * Draw an image into a canvas of the requested size.
 *
 * `fit` decides what happens when the aspect ratios disagree:
 *   contain — whole image visible, letterboxed
 *   cover   — canvas filled, image cropped
 *   stretch — image squashed to the canvas
 */
export async function drawInto(
  canvas: CanvasLike,
  asset: ImageAsset,
  fit: "contain" | "cover" | "stretch" = "contain",
  background: string | null = "#ffffff",
): Promise<{ width: number; height: number } | null> {
  const host = canvasHost();
  const decoded = await host.decode(asset);
  if (!decoded) return null;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const W = canvas.width;
  const H = canvas.height;
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, W, H);
  } else ctx.clearRect(0, 0, W, H);

  const sw = decoded.width || W;
  const sh = decoded.height || H;
  let scale: number;
  if (fit === "stretch") scale = 0;
  else scale = fit === "cover" ? Math.max(W / sw, H / sh) : Math.min(W / sw, H / sh);

  ctx.save();
  if (fit === "stretch") {
    ctx.drawImage(decoded.source as CanvasImageSource, 0, 0, W, H);
  } else {
    const dw = sw * scale;
    const dh = sh * scale;
    ctx.drawImage(decoded.source as CanvasImageSource, (W - dw) / 2, (H - dh) / 2, dw, dh);
  }
  ctx.restore();
  return { width: W, height: H };
}

/** aspect-preserving resize target, capped by a maximum long edge */
export function fitWithin(w: number, h: number, maxSide: number | null): { w: number; h: number } {
  if (!maxSide || maxSide <= 0) return { w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) };
  const k = Math.min(1, maxSide / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/**
 * Paint an image into a canvas, optionally rotated by quarter turns.
 *
 * The canvas box describes the *final* appearance, so a 90° turn fits the
 * unrotated image into the swapped box before rotating — that is what a
 * "rotate right" button is expected to do.
 */
export async function paintImage(
  canvas: CanvasLike,
  asset: ImageAsset,
  opts: { turn?: number; fit?: "contain" | "cover" | "stretch"; background?: string | null } = {},
): Promise<boolean> {
  const host = canvasHost();
  const decoded = await host.decode(asset);
  if (!decoded) return false;
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;

  const W = canvas.width;
  const H = canvas.height;
  const turn = ((opts.turn ?? 0) % 360 + 360) % 360;
  const swap = turn === 90 || turn === 270;

  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  if (opts.background) {
    ctx.fillStyle = opts.background;
    ctx.fillRect(0, 0, W, H);
  } else {
    ctx.clearRect(0, 0, W, H);
  }
  ctx.translate(W / 2, H / 2);
  if (turn) ctx.rotate((turn * Math.PI) / 180);

  const boxW = swap ? H : W;
  const boxH = swap ? W : H;
  const sw = decoded.width || boxW;
  const sh = decoded.height || boxH;
  const fit = opts.fit ?? "contain";
  const k = fit === "stretch" ? 0 : fit === "cover" ? Math.max(boxW / sw, boxH / sh) : Math.min(boxW / sw, boxH / sh);
  if (fit === "stretch") ctx.drawImage(decoded.source as CanvasImageSource, -boxW / 2, -boxH / 2, boxW, boxH);
  else ctx.drawImage(decoded.source as CanvasImageSource, (-sw * k) / 2, (-sh * k) / 2, sw * k, sh * k);
  ctx.restore();
  return true;
}

export { canvasHost };
export type { CanvasLike, ImageAsset };
