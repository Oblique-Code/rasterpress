import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";

export interface MarkdownPage {
  page: number;
  text: string;
  ocr: boolean;
  previewDataUrl?: string;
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

async function renderPagePreview(page: PDFPageProxy): Promise<string> {
  const viewport = page.getViewport({ scale: 1.4 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  try {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas is unavailable");
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    return canvas.toDataURL("image/png");
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function extractPdfPage(
  doc: PDFDocumentProxy,
  pageNumber: number,
  runOcr: boolean,
  includePagePreview: boolean,
): Promise<MarkdownPage> {
  const page = await doc.getPage(pageNumber);
  try {
    const text = await extractPageText(page);
    let pageText = text;
    let usedOcr = false;
    // Image-only/scanned pages typically have no text layer. Keep real text
    // untouched and use OCR only when there is effectively nothing to extract.
    if (runOcr && text.replace(/\s/g, "").length < 20) {
      const recognized = await recognizePage(page);
      if (recognized) {
        pageText = recognized;
        usedOcr = true;
      }
    }
    let previewDataUrl: string | undefined;
    if (includePagePreview) {
      try {
        previewDataUrl = await renderPagePreview(page);
      } catch {
        // A failed preview must not discard text that was successfully read.
      }
    }
    return { page: pageNumber, text: pageText, ocr: usedOcr, previewDataUrl };
  } finally {
    page.cleanup();
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function buildMarkdownDocument(
  fileName: string,
  pages: MarkdownPage[],
): string {
  const title = fileName.replace(/\.pdf$/i, "").trim() || "PDF document";
  return (
    [
      `# ${title}`,
      ...pages.flatMap(({ page, text, ocr, previewDataUrl }) => {
        const preview = previewDataUrl
          ? `<div style="margin: 1rem 0 1.5rem; padding: 1rem; background: #f3f4f6; border: 1px solid #e5e7eb; border-radius: 12px; text-align: center;">\n<img src="${previewDataUrl}" alt="Original PDF page ${page}" style="display: block; width: 100%; max-width: 900px; height: auto; margin: 0 auto; background: white; border: 1px solid #dedede; box-shadow: 0 8px 24px rgba(0,0,0,.12);">\n</div>`
          : "";
        const extracted = text || "No text could be extracted from this page. Enable OCR for scanned pages and try again.";
        return [
          `## Page ${page}${ocr ? " · OCR text" : ""}`,
          preview,
          `<details open>\n<summary><strong>Extracted text${ocr ? " (OCR — check for errors)" : ""}</strong></summary>\n\n<div style="white-space: pre-wrap; line-height: 1.65; font-family: system-ui, sans-serif; font-size: 1rem;">${escapeHtml(extracted)}</div>\n</details>`,
        ].filter(Boolean);
      }),
    ].join("\n\n").trimEnd() + "\n"
  );
}
