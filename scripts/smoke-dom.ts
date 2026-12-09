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
import { loadPresentation, prepareImages, deckToPdf } from "../src/lib/ppt";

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
  check("nav links the two tools", links.some((l) => l?.includes("PDF → Images")) && links.some((l) => l?.includes("Slides → PDF")), JSON.stringify(links));
  const drop = doc.querySelector('input[type="file"]');
  check("landing accepts pptx/ppt", !!drop && /\.pptx/.test(drop.getAttribute("accept") ?? ""), drop?.getAttribute("accept") ?? "");
  check("hero sections are linkable", !!doc.querySelector("#convert") && !!doc.querySelector("#how") && !!doc.querySelector("#faq"));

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
  await settle(4000, () => doc.querySelectorAll('button[aria-label^="Slide "]').length > 0);
  const cards = doc.querySelectorAll('button[aria-label^="Slide "]');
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

  console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
  process.exitCode = failures ? 1 : 0;
}

main().catch((e) => {
  console.error("SMOKE CRASH:", e);
  process.exitCode = 1;
});
