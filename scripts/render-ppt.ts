/**
 * Headless render check for the PPT → PDF engine.
 *
 *   npm run render:ppt -- test-fixtures/deck.pptx --out .ppt-check --pdf
 *
 * Writes one PNG per slide plus (with --pdf) the assembled PDF, and prints the
 * parse report (slide count, shapes, pictures, warnings) so regressions in the
 * readers show up immediately.
 */

import fs from "node:fs";
import path from "node:path";
import { outDir, useNodeCanvasHost } from "./node-env";
import {
  deckToPdf,
  loadPresentation,
  prepareImages,
  renderSlideImage,
} from "../src/lib/ppt/export";

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith("--"));
  if (!file) {
    console.error("usage: tsx scripts/render-ppt.ts <file.pptx|file.ppt> [--out DIR] [--scale N] [--pdf] [--format png|jpeg]");
    process.exit(1);
  }
  const getFlag = (name: string, def?: string) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] ?? def : def;
  };
  const wantPdf = args.includes("--pdf");
  const scale = Number(getFlag("scale", "2"));
  const format = (getFlag("format", "png") as "png" | "jpeg") ?? "png";
  const out = outDir(getFlag("out", ".ppt-check"));

  await useNodeCanvasHost();

  const bytes = new Uint8Array(fs.readFileSync(file));
  const t0 = Date.now();
  const deck = await loadPresentation(bytes, path.basename(file));
  const tParse = Date.now() - t0;

  const images = await prepareImages(deck);
  console.log(
    `${path.basename(file)} · ${deck.source} · ${deck.slides.length} slides · ` +
      `${deck.wPt.toFixed(0)}x${deck.hPt.toFixed(0)}pt · ${images.size} images · ` +
      `skipped ${deck.skipped} · parse ${tParse}ms`,
  );
  for (const s of deck.slides) {
    const counts = s.shapes
      .map((sh) => sh.kind)
      .reduce<Record<string, number>>((acc, k) => ({ ...acc, [k]: (acc[k] ?? 0) + 1 }), {});
    const textLen = s.shapes.reduce(
      (n, sh) => n + ("text" in sh && sh.text ? sh.text.paras.reduce((m, p) => m + p.runs.reduce((q, r) => q + r.text.length, 0), 0) : 0),
      0,
    );
    console.log(
      `  slide ${s.index + 1}: ${s.shapes.length} shapes ${JSON.stringify(counts)} · ${textLen} chars` +
        (s.title ? ` · "${s.title.slice(0, 48)}"` : ""),
    );
  }
  for (const w of deck.warnings) console.log(`  note: ${w}`);

  const base = path.join(out, path.basename(file).replace(/\.[^.]+$/, ""));
  fs.mkdirSync(base, { recursive: true });
  const t1 = Date.now();
  for (const s of deck.slides) {
    const img = await renderSlideImage(deck, s, images, { pxPerPt: scale, format, quality: 0.92 });
    const name = `${base}/slide-${String(s.index + 1).padStart(2, "0")}.${format === "png" ? "png" : "jpg"}`;
    fs.writeFileSync(name, Buffer.from(img.bytes));
  }
  console.log(`  wrote ${deck.slides.length} PNGs in ${Date.now() - t1}ms → ${base}`);

  if (wantPdf) {
    const t2 = Date.now();
    const pdf = await deckToPdf(
      deck,
      deck.slides,
      images,
      { pxPerPt: scale, format: "jpeg", quality: 0.9, pageSize: "match", marginPt: 0 },
      { title: path.basename(file) },
    );
    const pdfPath = `${base}.pdf`;
    fs.writeFileSync(pdfPath, Buffer.from(pdf.bytes));
    console.log(`  wrote ${pdfPath} · ${pdf.pages} pages · ${(pdf.bytes.length / 1024).toFixed(0)} KB · ${Date.now() - t2}ms`);
  }
}

main().catch((err) => {
  console.error("FAILED:", err instanceof Error ? err.stack ?? err.message : err);
  process.exit(1);
});
