/**
 * Headless UI smoke test: mounts the app in jsdom, drives the top navigation and
 * the slide press with real clicks, and renders a presentation end-to-end with a
 * napi-canvas host (so the PDF path is exercised too).
 *
 *   npx vite-node scripts/smoke-dom.ts
 */
import "./dom-env";
import fs from "node:fs";
import * as Canvas from "@napi-rs/canvas";
import React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setCanvasHost } from "../src/lib/ppt/host";
import type { CanvasHost, CanvasLike, DecodedImage } from "../src/lib/ppt/host";
import App from "../src/App";
import SlidesTool from "../src/components/SlidesTool";
import ImagesTool from "../src/components/ImagesTool";
import PdfKitTool from "../src/components/PdfKitTool";
import { loadPresentation, prepareImages, deckToPdf, deckToText } from "../src/lib/ppt";
import { imagesToPdf } from "../src/lib/imgpdf";
import * as Kit from "../src/lib/pdftools";

const doc = document;

/* -------------------------------------------------- canvas host (napi) */

function makeCanvas(w: number, h: number): CanvasLike {
  const c = Canvas.createCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
  return {
    width: c.width,
    height: c.height,
    getContext: (id: "2d") =>
      id === "2d" ? (c.getContext("2d") as unknown as CanvasRenderingContext2D) : null,
    toDataURL: (type = "image/png") => c.toDataURL(type),
    toBuffer: (type = "image/png", q?: number) => new Uint8Array(c.toBuffer(type as never, q)),
    toBlob: (cb: (b: unknown) => void, type = "image/png", q?: number) =>
      cb(new Blob([c.toBuffer(type as never, q)], { type })),
  } as unknown as CanvasLike;
}

setCanvasHost({
  create: makeCanvas,
  async decode(asset) {
    const bytes = asset.bytes;
    try {
      const img = new Canvas.Image();
      img.data = bytes;
      return {
        width: img.width || 1,
        height: img.height || 1,
        source: img as unknown as CanvasImageSource,
      } satisfies DecodedImage;
    } catch {
      return null;
    }
  },
} satisfies CanvasHost);

/* ------------------------------------------------------------- helpers */

let failures = 0;
const check = (label: string, ok: boolean, extra = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failures++;
};

async function mount(el: React.ReactElement): Promise<Root> {
  const host = doc.createElement("div");
  doc.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => root.render(el));
  return root;
}

const byText = (sel: string, text: string) =>
  Array.from(doc.querySelectorAll(sel)).find((n) => (n.textContent ?? "").includes(text));

async function settle(ms: number, until?: () => boolean) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    if (until?.()) return;
  }
}

async function click(node: Element | undefined) {
  if (!node) throw new Error("click target missing");
  await act(async () => {
    node.dispatchEvent(new (window as unknown as { MouseEvent: typeof MouseEvent }).MouseEvent("click", { bubbles: true }));
  });
}

/* ---------------------------------------------------------------- test */

async function main() {
  /* 1. the landing page + top navigation */
  const appRoot = await mount(React.createElement(App));
  const nav = doc.querySelector("header nav");
  check("top navigation renders", !!nav, nav?.textContent?.trim().slice(0, 60));
  const links = Array.from(doc.querySelectorAll("header button")).map((b) => b.textContent?.trim());
  const wanted = ["PDF → Images", "Slides → PDF", "Images → PDF", "PDF Workbench"];
  check(
    "nav links every converter",
    wanted.every((w) => links.some((l) => l?.includes(w))),
    `${wanted.filter((w) => !links.some((l) => l?.includes(w))).join(", ") || "all four tabs"} · ${links.length} header buttons`,
  );
  const drop = doc.querySelector('input[type="file"]');
  check("landing accepts pptx/ppt", !!drop && /\.pptx/.test(drop.getAttribute("accept") ?? ""), drop?.getAttribute("accept") ?? "");
  check("hero sections are linkable", !!doc.querySelector("#convert") && !!doc.querySelector("#how") && !!doc.querySelector("#faq"));

  /* 1b. the presses grid on the landing page */
  const presses = Array.from(doc.querySelectorAll('#tools button[aria-label^="Open the"]'));
  check(
    "landing advertises all four presses",
    presses.length === 4,
    presses.map((b) => b.getAttribute("aria-label")).join(" | "),
  );
  await click(presses[3]);
  await settle(2500, () => !!doc.querySelector('[data-tool="pdfkit"]'));
  check("a press card switches tool", !!doc.querySelector('[data-tool="pdfkit"]'), doc.querySelector('[data-tool="pdfkit"] h1')?.textContent ?? "");
  await click(Array.from(doc.querySelectorAll("header nav button")).find((b) => b.textContent?.includes("PDF → Images")));
  await settle(1500, () => !!doc.querySelector("#tools"));

  /* 1c. dropped images route themselves to the images press */
  const jpegSmall = new Uint8Array(Canvas.createCanvas(600, 400).toBuffer("image/jpeg", 0.85));
  const zone = doc.querySelector<HTMLElement>("[aria-label^=\"Upload\"]");
  const dropped = new File([jpegSmall as unknown as BlobPart], "scan.jpg", { type: "image/jpeg" });
  const drag = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(drag, "dataTransfer", { value: { files: [dropped], items: [], getData: () => "" } });
  await act(async () => {
    zone?.dispatchEvent(drag);
  });
  await settle(4000, () => !!doc.querySelector('[data-tool="images"]'));
  check("dropping an image opens the images press", !!doc.querySelector('[data-tool="images"]'), doc.body.textContent?.match(/scan\.jpg/)?.[0] ?? "");

  /* 2. switching tools through the nav */
  const slidesLink = Array.from(doc.querySelectorAll("header nav button")).find((b) => b.textContent?.includes("Slides → PDF"));
  await click(slidesLink);
  await settle(3000, () => !!byText("p", "Drop a presentation here") || !!byText("h1", "to PDF"));
  check(
    "nav switches to the slide press",
    !!byText("p", "Drop a presentation here") || !!byText("h1", "to PDF"),
    doc.body.textContent?.replace(/\s+/g, " ").slice(0, 90),
  );
  appRoot.unmount();

  /* 3. the slide press, loaded with a real deck */
  let captured: { blob: Blob; pages: number } | null = null;
  const bytes = new Uint8Array(fs.readFileSync("test-fixtures/sample.pptx"));
  const file = new File([bytes], "sample.pptx", {
    type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  });

  let picked: File | null = file;
  const toolRoot = await mount(
    React.createElement(SlidesTool, {
      file,
      onPick: (f) => {
        picked = f;
      },
    }),
  );
  await settle(4000, () => doc.querySelectorAll('[data-tool="slides"] button[aria-label^="Slide "]').length > 0);
  const cards = doc.querySelectorAll('[data-tool="slides"] button[aria-label^="Slide "]');
  check("slide grid rendered", cards.length === 5, `${cards.length} cards · ${doc.body.textContent?.replace(/\s+/g, " ").slice(0, 220)}`);
  check("deck header shown", !!byText("p", "5 SLIDES"), doc.querySelector("p")?.textContent ?? "");
  check("settings panel", !!byText("span", "EXPORT SETTINGS") && !!byText("p", "RESOLUTION"));

  // convert with the default settings
  const go = byText("button", "CONVERT TO PDF");
  await click(go);
  await settle(8000, () => !!byText("button", "DOWNLOAD PDF"));
  const dl = byText("button", "DOWNLOAD PDF");
  check("conversion finished", !!dl, doc.body.textContent?.match(/PP · [^A-Z]{0,20}/)?.[0]);
  toolRoot.unmount();
  void captured;
  void picked;

  /* 4. the pipeline itself, same options the UI uses */
  const deck = await loadPresentation(bytes, "sample.pptx");
  const images = await prepareImages(deck);
  const out = await deckToPdf(
    deck,
    deck.slides,
    images,
    { pxPerPt: 2, format: "jpeg", quality: 0.86, pageSize: "match", marginPt: 0 },
    { title: "sample" },
  );
  check("pdf produced", out.blob.size > 20_000 && out.pages === deck.slides.length, `${out.pages} pp, ${(out.blob.size / 1024) | 0} KB`);
  const { PDFDocument } = await import("pdf-lib");
  const reloaded = await PDFDocument.load(out.bytes);
  check("pdf re-opens, page size matches the slide", reloaded.getPageCount() === deck.slides.length && Math.round(reloaded.getPage(0).getWidth()) === Math.round(deck.wPt), `${reloaded.getPageCount()} pp ${Math.round(reloaded.getPage(0).getWidth())}×${Math.round(reloaded.getPage(0).getHeight())} pt`);

  /* 5. the legacy binary path */
  const legacy = fs.readFileSync("test-fixtures/with_textbox.ppt");
  const ldeck = await loadPresentation(legacy, "with_textbox.ppt");
  const limages = await prepareImages(ldeck);
  const lout = await deckToPdf(
    ldeck,
    ldeck.slides,
    limages,
    { pxPerPt: 2, format: "jpeg", quality: 0.86, pageSize: "a4-landscape", marginPt: 24 },
    { title: "legacy" },
  );
  const lpdf = await PDFDocument.load(lout.bytes);
  const lpage = lpdf.getPage(0);
  check(
    "legacy .ppt → A4 landscape PDF",
    ldeck.source === "ppt" && ldeck.reconstructed && lout.pages === 1 && Math.round(lpage.getWidth()) === 842,
    `${ldeck.slides.length} slides, ${ldeck.slides[0].shapes.length} shapes, page ${Math.round(lpage.getWidth())}×${Math.round(lpage.getHeight())} pt`,
  );

  /* 5b. deep link: ?tool=images opens that press on first paint */
  try {
    history.replaceState(null, "", "/?tool=images");
  } catch {
    /* jsdom may refuse opaque origins */
  }
  const deepRoot = await mount(React.createElement(App));
  await settle(3000, () => !!doc.querySelector('[data-tool="images"]') || /images/i.test(doc.title));
  check(
    "?tool= deep link + document title",
    /Images to PDF/i.test(doc.title),
    doc.title.slice(0, 70),
  );
  deepRoot.unmount();

  /* 6. images → PDF through the real component */
  const jpeg = new Uint8Array(Canvas.createCanvas(1200, 800).toBuffer("image/jpeg", 0.9));
  const pngBytes = new Uint8Array(Canvas.createCanvas(400, 400).toBuffer("image/png"));
  const imgFiles = [
    new File([jpeg as unknown as BlobPart], "photo-a.jpg", { type: "image/jpeg" }),
    new File([pngBytes as unknown as BlobPart], "logo.png", { type: "image/png" }),
  ];
  let handed: File[] = [];
  const imgRoot = await mount(
    React.createElement(ImagesTool, {
      files: imgFiles,
      onFiles: (f: File[]) => {
        handed = f;
      },
    }),
  );
  await settle(4000, () => doc.querySelectorAll('[data-tool="images"] button[aria-label^="photo-a"]').length > 0);
  const imgCards = doc.querySelectorAll('[data-tool="images"] [aria-label^="photo-a"], [data-tool="images"] [aria-label^="logo.png"]');
  check("images workspace lists the dropped files", imgCards.length === 2 && handed.length === 2, `${imgCards.length} cards · ${handed.length} reported`);
  await click(byText("button", "Press 2 to PDF"));
  await settle(6000, () => !!byText("button", "DOWNLOAD PDF"));
  check("images → PDF converts in the UI", !!byText("button", "DOWNLOAD PDF"), doc.body.textContent?.match(/2 PP · [^U]{0,24}UNCHANGED/)?.[0] ?? "");
  const imgPdf = await imagesToPdf(
    [await (await import("../src/lib/imgpdf")).readImageFile(imgFiles[0], "x1"), await (await import("../src/lib/imgpdf")).readImageFile(imgFiles[1], "x2")].filter(Boolean) as never,
    { pageSize: "letter", orientation: "auto", marginPt: 36, fit: "contain", format: "jpeg", quality: 0.9, maxSide: 1600 },
  );
  const imgDoc = await PDFDocument.load(imgPdf.bytes);
  check(
    "images → PDF fits US Letter with margins",
    imgPdf.pages === 2 && Math.round(imgDoc.getPage(0).getWidth()) === 792 && imgPdf.passthrough === 2,
    `${Math.round(imgDoc.getPage(0).getWidth())}×${Math.round(imgDoc.getPage(0).getHeight())} pt · ${imgPdf.passthrough} lossless`,
  );
  imgRoot.unmount();

  /* 7. the PDF workbench */
  const kitA: Kit.KitPdf = { id: "k1", name: "one.pdf", bytes: imgPdf.bytes, size: imgPdf.bytes.length, pages: imgPdf.pages };
  const kitB: Kit.KitPdf = { id: "k2", name: "two.pdf", bytes: out.bytes, size: out.bytes.length, pages: out.pages };
  const merged = await Kit.mergePdfs([kitA, kitB]);
  check("workbench merges two PDFs", (await PDFDocument.load(merged)).getPageCount() === imgPdf.pages + out.pages, `${(await PDFDocument.load(merged)).getPageCount()} pp`);
  const extracted = await Kit.editPdf(kitA, { keep: [2], turn: { 2: 90 } });
  const exDoc = await PDFDocument.load(extracted);
  check("workbench extracts + rotates a page", exDoc.getPageCount() === 1 && exDoc.getPage(0).getRotation().angle === 90);
  const numbered = await Kit.stampPdf(kitB, { text: "{PAGE} / {TOTAL}", size: 10, marginPt: 18, position: "bottom-center", color: [0, 0, 0], opacity: 1, startAt: 1 });
  check("workbench stamps page numbers", (await PDFDocument.load(numbered)).getPageCount() === out.pages, `${(numbered.length / 1024).toFixed(1)} KB`);
  const flat = await Kit.compressPdf(kitB.bytes, { scale: 1, quality: 0.6, keepPageSize: true }, async () => {
    const shot = Canvas.createCanvas(700, 400);
    return { bytes: new Uint8Array(shot.toBuffer("image/jpeg", 0.6)), width: 700, height: 400, pageW: 700, pageH: 400 };
  });
  check("workbench compresses by flattening", (await PDFDocument.load(flat.bytes)).getPageCount() === out.pages && flat.after > 0, `${flat.before}B → ${flat.after}B`);

  const kitRoot = await mount(
    React.createElement(PdfKitTool, {
      files: [new File([imgPdf.bytes as unknown as BlobPart], "one.pdf", { type: "application/pdf" })],
      onFiles: () => {},
    }),
  );
  await settle(3000, () => !!byText("h1", "Rotate & Trim") || !!byText("button", "Merge (1)"));
  const kitReady = !!byText("div", "JOB SETTINGS") || !!byText("span", "MERGE");
  check("pdf workbench mounts a document", kitReady, doc.body.textContent?.replace(/\s+/g, " ").slice(0, 80));
  kitRoot.unmount();

  /* 8. slides → markdown through the component */
  const textRoot = await mount(React.createElement(SlidesTool, { file, onPick: () => {} }));
  await settle(4000, () => doc.querySelectorAll('button[aria-label^="Slide "]').length > 0);
  await click(byText("button", "TEXT"));
  await settle(500, () => !!byText("button", "EXPORT SLIDE TEXT"));
  await click(byText("button", "EXPORT SLIDE TEXT"));
  await settle(4000, () => !!byText("button", "DOWNLOAD MD"));
  check("slides → markdown export in the UI", !!byText("button", "DOWNLOAD MD"), doc.body.textContent?.match(/\d+ SLIDES · [^·]{0,14}KB/)?.[0] ?? "");
  textRoot.unmount();
  const md = deckToText(deck, { format: "markdown" });
  check("deck markdown keeps headings, bullets and tables", md.includes("## Slide 1") && md.includes("| JPG |"), `${md.length} chars`);

  console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error("SMOKE CRASH:", e);
  process.exitCode = 1;
});
