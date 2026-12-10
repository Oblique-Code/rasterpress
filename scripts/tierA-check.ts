/**
 * Headless checks for the Tier-A libraries (images → PDF, PDF toolkit,
 * deck → images / markdown). Run with:  npx vite-node scripts/tierA-check.ts
 */
import { useNodeCanvasHost } from "./node-env";
import fs from "node:fs";
import * as Canvas from "@napi-rs/canvas";
await useNodeCanvasHost();

const { imagesToPdf, readImageFile, convertImage, imagePreview, pageFor } = await import("../src/lib/imgpdf");
const { pxToPt } = await import("../src/lib/pages");
const kit = await import("../src/lib/pdftools");
const { PDFDocument } = await import("pdf-lib");

let failures = 0;
const check = (label: string, ok: boolean, extra = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${extra ? ` — ${extra}` : ""}`);
  if (!ok) failures++;
};

function makeImage(kind: "jpeg" | "png" | "webp", w = 900, h = 600): Uint8Array {
  const c = Canvas.createCanvas(w, h);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#1b1813";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#ff4a1c";
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, Math.min(w, h) / 3, 0, Math.PI * 2);
  ctx.fill();
  const mime = kind === "jpeg" ? "image/jpeg" : `image/${kind}`;
  return new Uint8Array(c.toBuffer(mime as never, kind === "png" ? undefined : 0.9));
}

const file = (name: string, type: string, bytes: Uint8Array) =>
  new File([bytes as unknown as BlobPart], name, { type });

/* ---------------------------------------------------------- images → PDF */

const jpg = await readImageFile(file("photo-a.jpg", "image/jpeg", makeImage("jpeg", 1200, 800)), "1");
const png = await readImageFile(file("logo.png", "image/png", makeImage("png", 400, 400)), "2");
const webp = await readImageFile(file("shot.webp", "image/webp", makeImage("webp", 700, 500)), "3");
check("readImageFile sniffs jpg/png/webp", !!jpg && !!png && !!webp, `${jpg?.width}x${jpg?.height} ${jpg?.mime} · ${webp?.mime}`);

const match = await imagesToPdf([jpg!, png!, webp!], {
  pageSize: "match",
  orientation: "auto",
  marginPt: 0,
  fit: "contain",
  format: "jpeg",
  quality: 0.9,
  maxSide: null,
});
const matchDoc = await PDFDocument.load(match.bytes);
const p0 = matchDoc.getPage(0);
check(
  "images → PDF: one page per image, sized to the artwork",
  match.pages === 3 && Math.round(p0.getWidth()) === Math.round(pxToPt(1200)) && Math.round(p0.getHeight()) === Math.round(pxToPt(800)),
  `${match.pages} pp · ${Math.round(p0.getWidth())}×${Math.round(p0.getHeight())} pt`,
);
check("JPEG/PNG pages are embedded without re-encoding", match.passthrough === 2, `${match.passthrough} of 3`);

const turned = await imagesToPdf(
  [{ ...jpg!, turn: 90 as const }, { ...png!, turn: 180 as const }],
  { pageSize: "match", orientation: "auto", marginPt: 0, fit: "contain", format: "jpeg", quality: 0.9, maxSide: null },
);
const turnedDoc = await PDFDocument.load(turned.bytes);
const t0 = turnedDoc.getPage(0);
check(
  "rotated images swap their page aspect",
  Math.round(t0.getWidth()) === Math.round(pxToPt(800)) && Math.round(t0.getHeight()) === Math.round(pxToPt(1200)),
  `${Math.round(t0.getWidth())}×${Math.round(t0.getHeight())} pt`,
);

const a4 = await imagesToPdf([jpg!, png!], {
  pageSize: "a4",
  orientation: "auto",
  marginPt: 36,
  fit: "contain",
  format: "jpeg",
  quality: 0.9,
  maxSide: 1500,
});
const a4Doc = await PDFDocument.load(a4.bytes);
const portrait = a4Doc.getPage(1);
check(
  "A4 pages follow each image's own orientation",
  Math.round(a4Doc.getPage(0).getWidth()) === 842 && Math.round(portrait.getWidth()) === 595 && Math.round(portrait.getHeight()) === 842,
  `p1 ${Math.round(a4Doc.getPage(0).getWidth())}×${Math.round(a4Doc.getPage(0).getHeight())} · p2 ${Math.round(portrait.getWidth())}×${Math.round(portrait.getHeight())}`,
);

const shrunk = await convertImage(jpg!, { format: "webp", quality: 0.7, maxSide: 600 });
check(
  "convertImage re-encodes + downscales",
  shrunk.width === 600 && shrunk.height === 400 && shrunk.mime === "image/webp" && shrunk.bytes.length > 100,
  `${shrunk.width}×${shrunk.height} ${shrunk.mime} ${shrunk.to}B from ${shrunk.from}B`,
);
const preview = await imagePreview(jpg!, 320);
check("imagePreview returns a PNG data URL", preview.startsWith("data:image/png"), `${preview.length} chars`);

/* ------------------------------------------------------------ PDF toolkit */

const second = await imagesToPdf([png!], {
  pageSize: "match",
  orientation: "auto",
  marginPt: 0,
  fit: "contain",
  format: "png",
  quality: 0.9,
  maxSide: null,
});
const kitA: kit.KitPdf = { id: "a", name: "a.pdf", bytes: match.bytes, size: match.bytes.length, pages: 3 };
const kitB: kit.KitPdf = { id: "b", name: "b.pdf", bytes: second.bytes, size: second.bytes.length, pages: 1 };

const merged = await kit.mergePdfs([kitA, kitB]);
check("merge concatenates page counts", (await PDFDocument.load(merged)).getPageCount() === 4, `${(await PDFDocument.load(merged)).getPageCount()} pp`);

const mergedPick = await kit.mergePdfs([kitA, kitB], { pick: { a: [1, 3], b: [1] }, turn: { a: 90 } });
const pickDoc = await PDFDocument.load(mergedPick);
// pdf-lib reports the raw media box; /Rotate is applied by the viewer
check(
  "merge can pick pages and pre-rotate a document",
  pickDoc.getPageCount() === 3 && pickDoc.getPage(0).getRotation().angle === 90 && pickDoc.getPage(2).getRotation().angle === 0,
  `${pickDoc.getPageCount()} pp · rotations ${pickDoc.getPages().map((p) => p.getRotation().angle).join(",")}`,
);

check(
  "parsePageRanges understands lists, open ends and 'last'",
  JSON.stringify(kit.parsePageRanges("1-3, 5, 8-, last", 10)) === JSON.stringify([1, 2, 3, 5, 8, 9, 10]),
  JSON.stringify(kit.parsePageRanges("1-3, 5, 8-, last", 10)),
);
check("splitGroups chunks for the split op", JSON.stringify(kit.splitGroups("1-2,3-", 6)) === JSON.stringify([[1, 2], [3, 4, 5, 6]]), JSON.stringify(kit.splitGroups("1-2,3-", 6)));

const edited = await kit.editPdf(kitA, { keep: [3, 1], turn: { 3: 180 } });
const editDoc = await PDFDocument.load(edited);
check(
  "editPdf re-orders and rotates pages",
  editDoc.getPageCount() === 2 && editDoc.getPage(0).getRotation().angle === 180,
  `${editDoc.getPageCount()} pp · rotation ${editDoc.getPage(0).getRotation().angle}`,
);

const parts = await kit.splitPdf(kitA, [[1, 2], [3]], "deck");
check("splitPdf writes one document per group", parts.length === 2 && (await PDFDocument.load(parts[1].bytes)).getPageCount() === 1, parts.map((p) => p.name).join(", "));

const stamped = await kit.stampPdf(kitA, {
  text: "Page {PAGE} of {TOTAL} · {FILE}",
  size: 11,
  marginPt: 24,
  position: "bottom-center",
  color: [0, 0, 0],
  opacity: 1,
  startAt: 1,
});
check("stampPdf re-opens with the same page count", (await PDFDocument.load(stamped)).getPageCount() === 3, `${(stamped.length / 1024).toFixed(1)} KB`);

const report = await kit.compressPdf(match.bytes, { scale: 1, quality: 0.6, keepPageSize: true }, async (n) => {
  const src = [jpg!, png!, webp!][n - 1];
  const out = await convertImage(src, { format: "jpeg", quality: 0.6, maxSide: 900 });
  const page = (await PDFDocument.load(match.bytes)).getPage(n - 1);
  return { bytes: out.bytes, width: out.width, height: out.height, pageW: page.getWidth(), pageH: page.getHeight() };
});
const flatDoc = await PDFDocument.load(report.bytes);
check(
  "compressPdf flattens pages and keeps the media box",
  report.pages === 3 && Math.round(flatDoc.getPage(0).getWidth()) === Math.round(pxToPt(1200)),
  `${report.before}B → ${report.after}B`,
);
check("pageCount helper", (await kit.pageCount(match.bytes)) === 3);

/* -------------------------------------------------------------- deck out */

const ppt = await import("../src/lib/ppt");
const deck = await ppt.loadPresentation(fs.readFileSync("test-fixtures/sample.pptx"), "sample.pptx");
const images = await ppt.prepareImages(deck);

const files = await ppt.deckToImages(deck, deck.slides, images, { pxPerPt: 2, format: "webp", quality: 0.9 });
check(
  "deck → WebP images",
  files.length === deck.slides.length && files[0].mime === "image/webp" && /^slide-01\.webp$/.test(files[0].name) && files[0].bytes.length > 2000,
  `${files.length} files · ${files[0].width}×${files[0].height} · ${(files.reduce((a, f) => a + f.bytes.length, 0) / 1024) | 0} KB`,
);
const zip = await ppt.zipDeckImages(files);
check("deck images zip", zip.size > 4000, `${(zip.size / 1024).toFixed(1)} KB`);

const md = ppt.deckToText(deck, { format: "markdown" });
check(
  "deck → Markdown keeps titles, bullets and tables",
  md.includes("## Slide 1") && md.includes("## Slide 3") && md.includes("Rounded Rectangle") && md.split("\n").filter((l) => /^\s*- /.test(l)).length > 0 && md.includes("| "),
  `${md.length} chars · ${md.split("\n").filter((l) => /^\s*- /.test(l)).length} bullets · ${md.split("\n").filter((l) => l.startsWith("|")).length} table rows`,
);
const txt = ppt.deckToText(deck, { format: "text", slideHeadings: true });
check("deck → plain text has no Markdown syntax", !/^#{2,} /m.test(txt) && !/\*\*/.test(txt) && txt.includes("Why it works"), `${txt.length} chars`);

/* ------------------------------------------------------------- page math */

const landscape = pageFor(jpg!, { pageSize: "letter-landscape", orientation: "auto", marginPt: 0, fit: "contain", format: "jpeg", quality: 0.9, maxSide: null });
check("pageFor keeps a wide image landscape", landscape.w > landscape.h, `${landscape.w.toFixed(0)}×${landscape.h.toFixed(0)} pt`);

console.log(failures ? `\n${failures} check(s) failed` : "\nall tier-A checks passed");
process.exitCode = failures ? 1 : 0;
