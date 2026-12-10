/**
 * Deck → Markdown / plain text.
 *
 * The renderer already knows where every run of text sits, so exporting the
 * words is a matter of walking shapes in reading order and keeping the
 * structure that survives: title, bullets, indent levels, tables.
 */

import type { PptDeck, PptSlide, Shape, TextBody, TextParagraph, TextRun } from "./types";

export interface TextOptions {
  format: "markdown" | "text";
  /** emit a "## Slide N" heading per slide */
  slideHeadings: boolean;
  includeTables: boolean;
  /** skip shapes whose only content duplicates the title */
  dedupeTitles: boolean;
}

export const defaultTextOptions: TextOptions = {
  format: "markdown",
  slideHeadings: true,
  includeTables: true,
  dedupeTitles: true,
};

/* ------------------------------------------------------------------ runs */

function runToMarkdown(run: TextRun): string {
  let text = run.text.replace(/\r/g, "").replace(/\s+$/g, "");
  if (!text.trim()) return run.text === "\n" ? "\n" : text;
  const lead = text.match(/^\s*/)?.[0] ?? "";
  const tail = text.match(/\s*$/)?.[0] ?? "";
  text = text.trim();
  if (run.strike) text = `~~${text}~~`;
  if (run.bold && run.italic) text = `***${text}***`;
  else if (run.bold) text = `**${text}**`;
  else if (run.italic) text = `*${text}*`;
  return `${lead}${text}${tail}`;
}

function runsToText(runs: TextRun[]): string {
  return runs
    .map((r) => r.text.replace(/\r/g, ""))
    .join("")
    .replace(/[ \t]+$/g, "");
}

function paragraphLines(para: TextParagraph, opts: TextOptions): string | null {
  const raw = opts.format === "markdown" ? para.runs.map(runToMarkdown).join("") : runsToText(para.runs);
  const text = raw.replace(/\s+$/, "");
  if (!text.trim()) return null;

  if (opts.format === "text") return `${"  ".repeat(Math.max(0, para.level))}${text}`;

  const indent = "  ".repeat(Math.max(0, para.level));
  const marker = bulletMarker(para);
  return marker ? `${indent}${marker} ${text}` : `${indent}${text}`;
}

function bulletMarker(para: TextParagraph): string | null {
  const bullet = para.bullet;
  if (!bullet || bullet.kind === "none") return para.level > 0 ? "-" : null;
  if (bullet.kind === "auto") {
    const fmt = bullet.fmt.toLowerCase();
    if (/alpha/.test(fmt) || /roman/.test(fmt)) return "1.";
    return "1.";
  }
  const char = bullet.char.trim();
  if (!char || char === "•" || char === "·" || char === "▪" || char === "◆" || char === "○" || char === "●") return "-";
  if (/[0-9]/.test(char)) return `${char.replace(/[).]/g, "")}.`;
  return "-";
}

function bodyLines(body: TextBody, opts: TextOptions): string[] {
  const out: string[] = [];
  let blank = false;
  for (const para of body.paras) {
    const line = paragraphLines(para, opts);
    if (line === null) {
      if (out.length && !blank) {
        out.push("");
        blank = true;
      }
      continue;
    }
    blank = false;
    out.push(line);
  }
  return out;
}

/* ---------------------------------------------------------------- shapes */

function collect(shape: Shape, opts: TextOptions, into: string[], seen: Set<string>): void {
  if (shape.kind === "group") {
    for (const child of shape.children) collect(child, opts, into, seen);
    return;
  }
  if (shape.kind === "table" && opts.includeTables) {
    const rows = shape.cells.map((row) =>
      row.map((cell) => (cell.body ? runsToText(cell.body.paras.flatMap((p) => p.runs)).replace(/\|/g, "\\|").replace(/\s+/g, " ").trim() : "")),
    );
    if (!rows.length) return;
    const width = Math.max(...rows.map((r) => r.length));
    rows.forEach((row, i) => {
      const cells = [...row];
      while (cells.length < width) cells.push("");
      into.push(`| ${cells.join(" | ")} |`);
      if (i === 0) into.push(`| ${cells.map(() => "---").join(" | ")} |`);
    });
    into.push("");
    return;
  }
  if (!shape.text) return;
  for (const line of bodyLines(shape.text, opts)) {
    const key = line.trim();
    if (opts.dedupeTitles && key && seen.has(key)) continue;
    if (key) seen.add(key);
    into.push(line);
  }
  if (into.length && into[into.length - 1] !== "") into.push("");
}

/* ----------------------------------------------------------------- slide */

function slideBlock(deck: PptDeck, slide: PptSlide, opts: TextOptions): string {
  const lines: string[] = [];
  const seen = new Set<string>();

  if (opts.slideHeadings) {
    const heading = `## Slide ${slide.index + 1}${slide.title ? ` — ${slide.title.trim()}` : ""}`;
    lines.push(opts.format === "markdown" ? heading : heading.replace(/^## /, "").toUpperCase());
    if (slide.title) seen.add(slide.title.trim());
    lines.push("");
  }

  // reading order: top to bottom, then left to right
  const ordered = [...slide.shapes].sort((a, b) => {
    const ay = a.xf?.y ?? 0;
    const by = b.xf?.y ?? 0;
    if (Math.abs(ay - by) > 12) return ay - by;
    return (a.xf?.x ?? 0) - (b.xf?.x ?? 0);
  });
  for (const shape of ordered) collect(shape, opts, lines, seen);

  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  void deck;
  return lines.join("\n");
}

export function deckToText(deck: PptDeck, opts: Partial<TextOptions> = {}): string {
  const options: TextOptions = { ...defaultTextOptions, ...opts };
  const blocks = deck.slides.map((slide) => slideBlock(deck, slide, options)).filter((b) => b.trim().length);
  const sep = options.format === "markdown" ? "\n\n---\n\n" : "\n\n\f\n";
  return `${blocks.join(sep)}\n`;
}

/** file extension for an export */
export function textExtension(format: TextOptions["format"]): string {
  return format === "markdown" ? "md" : "txt";
}
