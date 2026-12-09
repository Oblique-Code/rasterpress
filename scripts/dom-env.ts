/**
 * A jsdom window for headless smoke tests of the UI.
 * Canvas is stubbed: nothing here can rasterise, it only proves the React tree
 * builds and the click paths run without throwing.
 */
import { JSDOM } from "jsdom";

const dom = new JSDOM(`<!doctype html><html><body><div id="root"></div></body></html>`, {
  url: "http://localhost/",
  pretendToBeVisual: true,
});

const w = dom.window as unknown as Record<string, unknown> & Window;
const g = globalThis as Record<string, unknown>;

const missing: Record<string, unknown> = {
  DOMMatrix: class DOMMatrix {
    a = 1;
    b = 0;
    c = 0;
    d = 1;
    e = 0;
    f = 0;
    is2D = true;
    inverse() {
      return new DOMMatrix();
    }
    multiply() {
      return new DOMMatrix();
    }
  },
  Path2D: class Path2D {},
  ImageData: class ImageData {
    data: Uint8ClampedArray;
    constructor(w = 1, h = 1) {
      this.data = new Uint8ClampedArray(w * h * 4);
    }
  },
  Worker: class Worker {
    postMessage() {}
    terminate() {}
    addEventListener() {}
  },
};

for (const [k, v] of Object.entries(missing)) if (!(k in g)) g[k] = v;
for (const [k, v] of Object.entries(missing)) if (!(k in w)) (w as Record<string, unknown>)[k] = v;

const define = (k: string, v: unknown) => {
  try {
    Object.defineProperty(g, k, { value: v, configurable: true, writable: true });
  } catch {
    g[k] = v;
  }
};

define("window", w);
define("document", w.document);
define("navigator", w.navigator);
define("self", w);
define("location", w.location);
define("history", w.history);
for (const k of [
  "HTMLElement",
  "HTMLCanvasElement",
  "HTMLInputElement",
  "Element",
  "Node",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "DragEvent",
  "DataTransfer",
  "File",
  "FileList",
  "Blob",
  "FileReader",
  "URL",
  "CSS",
  "SVGElement",
  "Image",
  "DOMParser",
  "XMLSerializer",
  "Text",
  "Comment",
  "DocumentFragment",
]) {
  if (k in w) define(k, (w as Record<string, unknown>)[k]);
}
define("getComputedStyle", w.getComputedStyle.bind(w));
define("requestAnimationFrame", (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 0));
define("cancelAnimationFrame", (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));
define("IntersectionObserver", class {
  observe() {}
  unobserve() {}
  disconnect() {}
});
define("ResizeObserver", class {
  observe() {}
  unobserve() {}
  disconnect() {}
});
define("matchMedia", () => ({
  matches: false,
  media: "",
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
}));
if (typeof URL.createObjectURL !== "function") {
  const u = URL as unknown as Record<string, unknown>;
  u.createObjectURL = () => "blob:mock";
  u.revokeObjectURL = () => {};
}

export const jsdomWindow = w;
export const jsdomDocument = w.document;

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
