/**
 * Host seam: everything that touches the platform's canvas/image APIs goes
 * through here, so the same renderer can run in the browser and inside the
 * node test harness (which installs a @napi-rs/canvas host).
 */

import type { ImageAsset } from "./types";

export interface DecodedImage {
  width: number;
  height: number;
  source: CanvasImageSource;
}

export interface CanvasLike {
  width: number;
  height: number;
  getContext: (id: "2d") => CanvasRenderingContext2D | null;
  toBlob?: (cb: (b: Blob | null) => void, type?: string, q?: number) => void;
  toBuffer?: (type?: string, q?: number) => Uint8Array;
}

export interface CanvasHost {
  create(w: number, h: number): CanvasLike;
  decode(asset: ImageAsset): Promise<DecodedImage | null>;
}

/* ------------------------------------------------------------ browser */

const browserHost: CanvasHost = {
  create(w, h) {
    const c = (globalThis as unknown as { document: Document }).document.createElement("canvas");
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  },
  async decode(asset) {
    const g = globalThis as unknown as {
      createImageBitmap?: (b: Blob) => Promise<CanvasImageSource>;
      Image?: new () => HTMLImageElement;
      Blob?: typeof Blob;
      URL?: typeof URL;
    };
    const buf = asset.bytes.slice().buffer as ArrayBuffer;
    if (g.createImageBitmap && g.Blob) {
      try {
        const bmp = (await g.createImageBitmap(new g.Blob([buf], { type: asset.mime }))) as unknown as {
          width: number;
          height: number;
        };
        return { width: bmp.width, height: bmp.height, source: bmp as unknown as CanvasImageSource };
      } catch {
        /* fall through to <img> */
      }
    }
    if (g.Image && g.Blob && g.URL) {
      const url = g.URL.createObjectURL(new g.Blob([buf], { type: asset.mime }));
      try {
        const img = new g.Image();
        img.decoding = "async";
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error("decode failed"));
          img.src = url;
        });
        return { width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, source: img };
      } catch {
        return null;
      } finally {
        g.URL.revokeObjectURL(url);
      }
    }
    return null;
  },
};

let host: CanvasHost = browserHost;

/** install an alternative host (used by the node render harness) */
export function setCanvasHost(next: CanvasHost) {
  host = next;
}

export function canvasHost(): CanvasHost {
  return host;
}
