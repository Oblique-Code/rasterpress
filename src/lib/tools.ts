/**
 * The tool registry: one place that describes every press in the shop.
 *
 * Nav, the App router, the drop-zone hints and the document title all read from
 * here, so adding a converter means adding one entry — nothing else has to
 * know the list exists.
 */

export type Tool = "pdf" | "slides" | "images" | "pdfkit";

export interface ToolMeta {
  id: Tool;
  /** short label for the navigation tab */
  tab: string;
  /** label for menus and headings */
  label: string;
  /** <h1>-ish phrasing used on the landing panel */
  headline: string;
  blurb: string;
  /** accepted extensions for <input accept> and drop hints */
  accept: string;
  multiple: boolean;
  /** lazy-load key used by App */
  chunk: "slides" | "images" | "pdfkit" | null;
  /** <title> + meta description when this tool is active */
  docTitle: string;
  docDescription: string;
}

export const TOOLS: Record<Tool, ToolMeta> = {
  pdf: {
    id: "pdf",
    tab: "PDF → Images",
    label: "PDF to JPG, PNG & WebP",
    headline: "Pages to pixels",
    blurb: "Rasterise every page of a PDF into JPG, PNG or WebP at up to 216 DPI.",
    accept: "application/pdf,.pdf",
    multiple: false,
    chunk: null,
    docTitle: "PDF to JPG, PNG & WebP, PPTX to PDF — Free, No Upload | Rasterpress",
    docDescription:
      "Convert PDF to JPG, PNG or WebP and PowerPoint (PPTX, PPT) to PDF free — no uploads, no sign-up, no watermarks, no page limits. Everything runs in your browser, up to 216 DPI with one-click ZIP export.",
  },
  slides: {
    id: "slides",
    tab: "Slides → PDF",
    label: "PowerPoint to PDF",
    headline: "Decks to pages",
    blurb: "Turn a .pptx or legacy .ppt deck into a real PDF, one page per slide.",
    accept:
      ".pptx,.ppt,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-powerpoint",
    multiple: false,
    chunk: "slides",
    docTitle: "PPTX & PPT to PDF — Free, No Upload | Rasterpress",
    docDescription:
      "Convert PowerPoint (.pptx and legacy .ppt) to PDF free, in your browser. One page per slide at the deck's own size, up to 216 DPI, plus JPG/PNG/WebP and Markdown export. No uploads, no sign-up, no page limits.",
  },
  images: {
    id: "images",
    tab: "Images → PDF",
    label: "Images to PDF & image converter",
    headline: "Photos to a document",
    blurb: "Merge JPG, PNG, WebP, HEIC or AVIF into one PDF — or shrink them.",
    accept: "image/*,.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.heic,.heif,.tif,.tiff",
    multiple: true,
    chunk: "images",
    docTitle: "Images to PDF (JPG, PNG, WebP, HEIC) — Free, No Upload | Rasterpress",
    docDescription:
      "Combine JPG, PNG, WebP, GIF, BMP, AVIF and HEIC images into one PDF, or re-encode them smaller — free, unlimited and entirely in your browser. Re-order, rotate, fit to A4 or US Letter. No uploads, no sign-up, no watermarks.",
  },
  pdfkit: {
    id: "pdfkit",
    tab: "PDF Workbench",
    label: "Merge, split, rotate, stamp, compress",
    headline: "PDFs, reworked",
    blurb: "Merge, split, rotate, number, watermark and compress PDFs locally.",
    accept: "application/pdf,.pdf",
    multiple: true,
    chunk: "pdfkit",
    docTitle: "Merge, Split, Rotate & Compress PDF — Free, No Upload | Rasterpress",
    docDescription:
      "Merge PDFs into one, split or extract page ranges, rotate and delete pages, add page numbers or a watermark, and compress scanned PDFs — all free and entirely in your browser. No uploads, no sign-up, no limits.",
  },
};

export const TOOL_ORDER: Tool[] = ["pdf", "slides", "images", "pdfkit"];

/* ------------------------------------------------------------- container */

export type Sniffed = "pdf" | "pptx" | "ppt" | "image" | "zip" | "ole" | "text" | "unknown";

/** identify a file from its magic bytes, falling back to the name */
export function sniffKind(bytes: Uint8Array, name = ""): Sniffed {
  const at = (i: number) => bytes[i] ?? 0;
  const tag = (start: number, text: string) => {
    for (let i = 0; i < text.length; i++) if (at(start + i) !== text.charCodeAt(i)) return false;
    return true;
  };
  if (bytes.length < 4) return "unknown";
  if (tag(0, "%PDF")) return "pdf";
  if (at(0) === 0x50 && at(1) === 0x4b) return "zip";
  if (at(0) === 0xd0 && at(1) === 0xcf && at(2) === 0x11 && at(3) === 0xe0) return "ole";
  if (at(0) === 0x89 && tag(1, "PNG")) return "image";
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image";
  if (tag(0, "GIF8")) return "image";
  if (tag(0, "BM")) return "image";
  if (tag(0, "RIFF") && tag(8, "WEBP")) return "image";
  if (tag(0, "II*\0") || tag(0, "MM\0*")) return "image";
  if (tag(4, "ftyp")) {
    const brand = String.fromCharCode(at(8), at(9), at(10), at(11));
    if (/^(avif|avis|heic|heix|hevc|hevx|mif1|msf1|crx)$/i.test(brand)) return "image";
  }
  if (at(0) === 0x3c || at(0) === 0xef) return "text";
  if (/\.(png|jpe?g|webp|gif|bmp|avif|heic|heif|tiff?)$/i.test(name)) return "image";
  if (/\.pptx$/i.test(name)) return "pptx";
  if (/\.ppt$/i.test(name)) return "ppt";
  return "unknown";
}

/** which tool should own this file? */
export function toolForFile(file: { name: string; type?: string }, bytes: Uint8Array): Tool | null {
  const kind = sniffKind(bytes, file.name);
  if (kind === "image") return "images";
  if (kind === "pptx" || kind === "ole") return /\.pptx?$/i.test(file.name) || /presentation/i.test(file.type ?? "") || kind === "ole" ? "slides" : null;
  if (kind === "pdf") return "pdf";
  return null;
}

/* ------------------------------------------------------------------ url */

const PARAM = "tool";

export function toolFromLocation(search: string): Tool {
  try {
    const raw = new URLSearchParams(search).get(PARAM);
    if (raw && raw in TOOLS) return raw as Tool;
  } catch {
    /* no URL in this environment */
  }
  return "pdf";
}

export function writeToolToUrl(tool: Tool) {
  if (typeof window === "undefined" || !window.history?.replaceState) return;
  try {
    const url = new URL(window.location.href);
    if (tool === "pdf") url.searchParams.delete(PARAM);
    else url.searchParams.set(PARAM, tool);
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  } catch {
    /* jsdom / file: URLs — ignore */
  }
}

/** keep the tab title + description honest for whichever tool is open */
export function applyToolMeta(tool: Tool) {
  if (typeof document === "undefined") return;
  const meta = TOOLS[tool];
  document.title = meta.docTitle;
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.setAttribute("content", meta.docDescription);
}
