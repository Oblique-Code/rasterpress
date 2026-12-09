/**
 * Installs a browser-shaped environment inside node so the presentation
 * renderer can run head-less for visual regression checks:
 *
 *   • @napi-rs/canvas  → real 2D context, image decoding, PNG output
 *   • @xmldom/xmldom   → DOMParser for the OOXML parts
 *
 * Only used by `npm run render:ppt`. The app itself never imports this file.
 */

import { createCanvas, DOMMatrix, GlobalFonts, Image, loadImage } from "@napi-rs/canvas";
import { DOMParser as XmldomParser, XMLSerializer } from "@xmldom/xmldom";
import fs from "node:fs";
import path from "node:path";

const g = globalThis as unknown as Record<string, unknown>;

g.DOMParser = XmldomParser;
g.XMLSerializer = XMLSerializer;
g.DOMMatrix = DOMMatrix;
g.Image = Image;
g.createCanvas = createCanvas;
g.loadImage = loadImage;

/* minimal document shim: only createElement("canvas") is ever requested */
g.document = {
  createElement(tag: string) {
    if (tag === "canvas") return createCanvas(1, 1);
    throw new Error(`document.createElement(${tag}) is not implemented in the node harness`);
  },
};

/**
 * The sandbox ships the classic Office metric families under their Linux
 * equivalent names; registering them by name lets the renderer measure Calibri
 * and Cambria the way a real install of PowerPoint would.
 */
export function registerOfficeFonts() {
  const candidates = [
    ["/usr/share/fonts/truetype/crosextra/Carlito-Regular.ttf", { family: "Carlito", style: "normal" }],
    ["/usr/share/fonts/truetype/crosextra/Carlito-Bold.ttf", { family: "Carlito", style: "bold" }],
    ["/usr/share/fonts/truetype/crosextra/Carlito-Italic.ttf", { family: "Carlito", style: "italic" }],
    ["/usr/share/fonts/truetype/crosextra/Caladea-Regular.ttf", { family: "Caladea", style: "normal" }],
    ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", { family: "sans-serif", style: "normal" }],
    ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", { family: "sans-serif", style: "bold" }],
    ["/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", { family: "serif", style: "normal" }],
  ] as const;
  if (!GlobalFonts?.registerFromPath) return;
  for (const [file, opts] of candidates) {
    if (fs.existsSync(file)) {
      try {
        GlobalFonts.registerFromPath(file, opts.style ? `${opts.family} ${opts.style}` : opts.family);
        GlobalFonts.registerFromPath(file, opts.family);
      } catch {
        /* font already registered or unusable */
      }
    }
  }
}

registerOfficeFonts();

/** install the node canvas host into the renderer */
export async function useNodeCanvasHost() {
  const { setCanvasHost } = await import("../src/lib/ppt/host");
  setCanvasHost({
    create(w, h) {
      const c = createCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
      return c as unknown as ReturnType<typeof createCanvas>;
    },
    async decode(asset) {
      try {
        const img = await loadImage(Buffer.from(asset.bytes));
        return { width: img.width, height: img.height, source: img as never };
      } catch {
        return null;
      }
    },
  });
}

export function outDir(p: string) {
  fs.mkdirSync(p, { recursive: true });
  return path.resolve(p);
}
