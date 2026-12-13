import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";

export interface MarkdownPage {
  page: number;
  text: string;
  ocr: boolean;
}

/** Rebuild text runs into readable lines without changing page order. */
export async function extractPageText(page: PDFPageProxy): Promise<string> {
  const content = await page.getTextContent();
  const lines: string[] = [];
  let line = "";

  for (const item of content.items) {
    if (!("str" in item)) continue;
    const text = item.str.replace(/\s+/g, " ").trim();
    if (text) line = line ? `${line} ${text}` : text;
    if (item.hasEOL && line) {
      lines.push(line);
      line = "";
    }
  }
  if (line) lines.push(line);
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

type OcrWorker = {
  recognize: (image: HTMLCanvasElement) => Promise<{ data: { text: string } }>;
  terminate: () => Promise<unknown>;
};

let ocrWorkerPromise: Promise<OcrWorker> | null = null;

async function getOcrWorker(): Promise<OcrWorker> {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = import("tesseract.js").then(({ createWorker }) =>
      createWorker("eng") as Promise<OcrWorker>,
    );
  }
  try {
    return await ocrWorkerPromise;
  } catch (error) {
    ocrWorkerPromise = null;
    throw error;
  }
}

export async function disposeOcrWorker(): Promise<void> {
  const workerPromise = ocrWorkerPromise;
  ocrWorkerPromise = null;
  if (workerPromise) {
    try {
      await (await workerPromise).terminate();
    } catch {
      // OCR initialization may have failed; nothing remains to dispose.
    }
  }
}

async function recognizePage(page: PDFPageProxy): Promise<string> {
  // OCR runs in a browser worker; the PDF itself is never uploaded. The worker
  // is reused across scanned pages and disposed when the conversion completes.
  const worker = await getOcrWorker();
  const viewport = page.getViewport({ scale: 2 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable");
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    const result = await worker.recognize(canvas);
    return result.data.text.trim();
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function extractPdfPage(
  doc: PDFDocumentProxy,
  pageNumber: number,
  runOcr: boolean,
): Promise<MarkdownPage> {
  const page = await doc.getPage(pageNumber);
  try {
    const text = await extractPageText(page);
    // Image-only/scanned pages typically have no text layer. Keep real text
    // untouched and use OCR only when there is effectively nothing to extract.
    if (runOcr && text.replace(/\s/g, "").length < 20) {
      const recognized = await recognizePage(page);
      if (recognized) return { page: pageNumber, text: recognized, ocr: true };
    }
    return { page: pageNumber, text, ocr: false };
  } finally {
    page.cleanup();
  }
}

export function buildMarkdownDocument(
  fileName: string,
  pages: MarkdownPage[],
): string {
  const title = fileName.replace(/\.pdf$/i, "").trim() || "PDF document";
  return (
    [
      `# ${title}`,
      ...pages.flatMap(({ page, text, ocr }) => [
        `## Page ${page}${ocr ? " (OCR)" : ""}`,
        text || "*No selectable text was found on this page. Try enabling OCR for scanned pages.*",
      ]),
    ].join("\n\n").trimEnd() + "\n"
  );
}
