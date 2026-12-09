/**
 * Canvas renderer for the neutral slide model.
 *
 * Both the .pptx and the legacy .ppt readers produce a `PptDeck`; this module
 * paints one slide into a 2D context. The context is pre-scaled by `pxPerPt`,
 * so all drawing happens in PostScript points — the same unit the PDF writer
 * uses — which keeps exported pages at their true physical size while the
 * raster inside them can be as dense as the user asks for.
 */

import { canvasHost, type DecodedImage } from "./host";
import {
  BLACK,
  WHITE,
  type Fill,
  type Geom,
  type ImageAsset,
  type PptDeck,
  type PptSlide,
  type RGBA,
  type Shape,
  type TextBody,
  type TextParagraph,
  type TextRun,
  type XForm,
} from "./types";

export type ImageMap = Map<ImageAsset, DecodedImage>;

/* ------------------------------------------------------------- colours */

export function css(c: RGBA): string {
  return `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${+c.a.toFixed(3)})`;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

const DASH: Record<string, number[]> = {
  solid: [],
  dot: [1, 2],
  sysDot: [0.4, 2],
  dash: [4, 3],
  sysDash: [3, 2],
  lgDash: [8, 4],
  dashDot: [4, 2, 1, 2],
  sysDashDot: [3, 1.5, 0.4, 1.5],
  lgDashDot: [8, 3, 1, 3],
  sysDashDotDot: [3, 1.5, 0.4, 1.5, 0.4, 1.5],
  lgDashDotDot: [8, 3, 1, 3, 1, 3],
  round: [0.1, 2.4],
  square: [1.6, 2.4],
};

/* -------------------------------------------------------- image loading */

/** decode every image referenced by the deck once, up front */
export async function prepareImages(
  deck: PptDeck,
  onProgress?: (done: number, total: number) => void,
): Promise<ImageMap> {
  const host = canvasHost();
  const assets = new Set<ImageAsset>();
  const walk = (shapes: Shape[]) => {
    for (const s of shapes) {
      if (s.kind === "image") assets.add(s.image);
      if (s.kind === "group") walk(s.children);
      if ("fill" in s && s.fill?.kind === "image") assets.add(s.fill.image);
      if (s.kind === "table")
        for (const row of s.cells) for (const c of row) if (c.fill.kind === "image") assets.add(c.fill.image);
    }
  };
  for (const sl of deck.slides) {
    walk(sl.shapes);
    if (sl.bg.kind === "image") assets.add(sl.bg.image);
  }
  const list = [...assets];
  const map: ImageMap = new Map();
  for (let i = 0; i < list.length; i++) {
    const img = await host.decode(list[i]);
    if (img) map.set(list[i], img);
    if (onProgress && (i % 3 === 0 || i === list.length - 1)) onProgress(i + 1, list.length);
  }
  return map;
}

/* ------------------------------------------------------------- slides */

export interface DrawOptions {
  pxPerPt: number;
  images: ImageMap;
  /** 1-based slide number, used to expand {slide} fields */
  slideNo: number;
  paintBg?: boolean;
}

export function drawSlide(deck: PptDeck, slide: PptSlide, ctx: CanvasRenderingContext2D, opts: DrawOptions): void {
  const { pxPerPt, images } = opts;
  ctx.save();
  ctx.setTransform(pxPerPt, 0, 0, pxPerPt, 0, 0);
  ctx.clearRect(0, 0, deck.wPt, deck.hPt);
  if (opts.paintBg !== false) {
    const style = paintStyle(ctx, slide.bg, deck.wPt, deck.hPt, images, 0, 0);
    if (style) {
      ctx.fillStyle = style;
      ctx.fillRect(0, 0, deck.wPt, deck.hPt);
    }
  }
  ctx.textBaseline = "alphabetic";
  ctx.lineJoin = "round";
  for (const shape of slide.shapes) drawShape(ctx, shape, images, opts.slideNo);
  ctx.restore();
}

function drawShape(ctx: CanvasRenderingContext2D, shape: Shape, images: ImageMap, slideNo: number): void {
  const xf = shape.xf;
  if (!Number.isFinite(xf.x) || !Number.isFinite(xf.y) || xf.w <= 0 || xf.h <= 0) {
    if (!(xf.w > 0 || xf.h > 0)) return;
  }
  ctx.save();
  ctx.translate(xf.x + xf.w / 2, xf.y + xf.h / 2);
  if (xf.rot) ctx.rotate((xf.rot * Math.PI) / 180);
  if (xf.flipH || xf.flipV) ctx.scale(xf.flipH ? -1 : 1, xf.flipV ? -1 : 1);
  ctx.translate(-xf.w / 2, -xf.h / 2);

  if (shape.shadow) {
    const s = shape.shadow;
    ctx.shadowColor = css(s.color);
    ctx.shadowBlur = s.blurPt;
    ctx.shadowOffsetX = Math.cos((s.dirDeg * Math.PI) / 180) * s.distPt;
    ctx.shadowOffsetY = Math.sin((s.dirDeg * Math.PI) / 180) * s.distPt;
  }

  try {
    if (shape.kind === "image") drawImageShape(ctx, shape, images);
    else if (shape.kind === "table") drawTableShape(ctx, shape, images, slideNo);
    else if (shape.kind === "group") for (const c of shape.children) drawShape(ctx, c, images, slideNo);
    else drawPathShape(ctx, shape, images, slideNo);
  } catch {
    /* one broken shape must never take down a page */
  }
  ctx.restore();
}

function drawPathShape(ctx: CanvasRenderingContext2D, shape: Extract<Shape, { kind: "path" }>, images: ImageMap, slideNo: number) {
  const { xf, geom, fill, line } = shape;
  const isLine = geom.type === "line";

  if (!isLine) {
    tracePath(ctx, geom, xf.w, xf.h);
    const style = paintStyle(ctx, fill, xf.w, xf.h, images, 0, 0);
    if (style) {
      ctx.fillStyle = style;
      ctx.fill();
    }
  }

  if (line?.visible) {
    ctx.save();
    ctx.beginPath();
    if (isLine) traceLine(ctx, xf.w, xf.h);
    else tracePath(ctx, geom, xf.w, xf.h);
    const wPt = Math.max(0.25, line.widthPt);
    ctx.lineWidth = wPt;
    ctx.lineCap = "butt";
    const dash = DASH[line.dash || "solid"];
    if (dash && dash.length) ctx.setLineDash(dash.map((d) => d * Math.max(1, wPt)));
    ctx.strokeStyle = (line.fill && line.fill.kind !== "none" ? paintStyle(ctx, line.fill, xf.w, xf.h, images, 0, 0) : null) ?? css(BLACK);
    ctx.stroke();
    ctx.setLineDash([]);
    if (isLine) {
      const angle = Math.atan2(xf.h, xf.w);
      if (line.head) drawArrowHead(ctx, 0, 0, angle + Math.PI, line.head, wPt, ctx.strokeStyle as string);
      if (line.tail) drawArrowHead(ctx, xf.w, xf.h, angle, line.tail, wPt, ctx.strokeStyle as string);
    }
    ctx.restore();
  }

  if (shape.text && hasText(shape.text)) {
    drawText(ctx, shape.text, xf, slideNo, fillIsDark(fill) ? WHITE : BLACK);
  }
}

function drawImageShape(ctx: CanvasRenderingContext2D, shape: Extract<Shape, { kind: "image" }>, images: ImageMap) {
  const { xf, crop } = shape;
  const img = images.get(shape.image);
  if (!img) {
    ctx.save();
    ctx.setLineDash([4, 3]);
    ctx.strokeStyle = "rgba(0,0,0,0.22)";
    ctx.lineWidth = 1;
    ctx.strokeRect(0, 0, Math.max(1, xf.w), Math.max(1, xf.h));
    ctx.restore();
    return;
  }
  const iw = img.width || 1;
  const ih = img.height || 1;
  const sx = clamp01(crop.l) * iw;
  const sy = clamp01(crop.t) * ih;
  const sw = Math.max(1, iw - (clamp01(crop.l) + clamp01(crop.r)) * iw);
  const sh = Math.max(1, ih - (clamp01(crop.t) + clamp01(crop.b)) * ih);
  ctx.save();
  tracePath(ctx, { type: "rect" }, xf.w, xf.h);
  ctx.clip();
  try {
    ctx.drawImage(img.source, sx, sy, sw, sh, 0, 0, xf.w, xf.h);
  } catch {
    /* undecodable image data — leave the frame empty */
  }
  ctx.restore();
  if (shape.line?.visible) {
    ctx.save();
    tracePath(ctx, { type: "rect" }, xf.w, xf.h);
    ctx.lineWidth = Math.max(0.25, shape.line.widthPt);
    ctx.strokeStyle = shape.line.fill.kind === "solid" ? css(shape.line.fill.color) : css(BLACK);
    ctx.stroke();
    ctx.restore();
  }
}

/* ---------------------------------------------------------- geometry */

function traceLine(ctx: CanvasRenderingContext2D, w: number, h: number) {
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(w, h);
}

function tracePath(ctx: CanvasRenderingContext2D, geom: Geom, w: number, h: number) {
  ctx.beginPath();
  switch (geom.type) {
    case "rect":
      ctx.rect(0, 0, w, h);
      break;
    case "line":
      ctx.moveTo(0, 0);
      ctx.lineTo(w, h);
      break;
    case "ellipse":
      ctx.ellipse(w / 2, h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
      break;
    case "roundRect": {
      const r = Math.min(geom.radius * Math.min(w, h), Math.min(w, h) / 2);
      roundRect(ctx, 0, 0, w, h, Math.max(0, r));
      break;
    }
    case "triangle":
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      break;
    case "diamond":
      ctx.moveTo(w / 2, 0);
      ctx.lineTo(w, h / 2);
      ctx.lineTo(w / 2, h);
      ctx.lineTo(0, h / 2);
      ctx.closePath();
      break;
    case "parallelogram": {
      const inset = Math.min(w * 0.15, h);
      ctx.moveTo(inset, 0);
      ctx.lineTo(w, 0);
      ctx.lineTo(w - inset, h);
      ctx.lineTo(0, h);
      ctx.closePath();
      break;
    }
    case "poly": {
      let first = true;
      for (const [px, py] of geom.pts) {
        const x = px * w;
        const y = py * h;
        if (first) {
          ctx.moveTo(x, y);
          first = false;
        } else ctx.lineTo(x, y);
      }
      if (geom.closed) ctx.closePath();
      break;
    }
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  angle: number,
  kind: string,
  wPt: number,
  color: string,
) {
  if (kind === "none") return;
  const len = Math.max(5, wPt * 3.5);
  const half = Math.max(2.5, wPt * 1.9);
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  ctx.beginPath();
  if (kind === "oval") ctx.ellipse(len / 2, 0, len / 2, half / 2, 0, 0, Math.PI * 2);
  else if (kind === "diamond") {
    ctx.moveTo(0, 0);
    ctx.lineTo(len / 2, -half / 2);
    ctx.lineTo(len, 0);
    ctx.lineTo(len / 2, half / 2);
    ctx.closePath();
  } else if (kind === "stealth") {
    ctx.moveTo(0, 0);
    ctx.lineTo(len, -half / 2);
    ctx.lineTo(len * 0.55, 0);
    ctx.lineTo(len, half / 2);
    ctx.closePath();
  } else {
    ctx.moveTo(0, 0);
    ctx.lineTo(len, -half / 2);
    ctx.lineTo(len, half / 2);
    ctx.closePath();
  }
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

/* -------------------------------------------------------------- fills */

function paintStyle(
  ctx: CanvasRenderingContext2D,
  fill: Fill | undefined,
  w: number,
  h: number,
  images: ImageMap,
  ox: number,
  oy: number,
): string | CanvasGradient | CanvasPattern | null {
  if (!fill || fill.kind === "none") return null;
  if (fill.kind === "solid") return css(fill.color);
  if (fill.kind === "gradient") {
    const stops = fill.stops.length ? fill.stops : [{ pos: 0, color: BLACK }, { pos: 1, color: WHITE }];
    const cx = ox + w / 2;
    const cy = oy + h / 2;
    if (fill.radial) {
      const r = Math.max(Math.abs(w), Math.abs(h)) / 2 || 1;
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
      for (const s of stops) g.addColorStop(clamp01(s.pos), css(s.color));
      return g;
    }
    const a = (fill.angleDeg * Math.PI) / 180;
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2 || 1;
    const g = ctx.createLinearGradient(cx - dx * half, cy - dy * half, cx + dx * half, cy + dy * half);
    for (const s of stops) g.addColorStop(clamp01(s.pos), css(s.color));
    return g;
  }
  if (fill.kind === "image") {
    const img = images.get(fill.image);
    if (!img) return null;
    try {
      const pattern = ctx.createPattern(img.source, "repeat");
      return pattern ?? css(BLACK);
    } catch {
      return null;
    }
  }
  if (fill.kind === "pattern") {
    const pctMatch = /^pct(\d{1,2})$/.exec(fill.prst);
    if (pctMatch) {
      const pct = clamp01(Number(pctMatch[1]) / 100);
      return css({ ...fill.fg, a: fill.fg.a * pct });
    }
    const step = Math.max(4, Math.min(w, h) / 24);
    const g = ctx.createLinearGradient(ox, oy, ox + step, oy + step);
    g.addColorStop(0, css(fill.fg));
    g.addColorStop(0.5, css(fill.fg));
    g.addColorStop(0.5, css(fill.bg));
    g.addColorStop(1, css(fill.bg));
    return g;
  }
  return null;
}

function luminance(c: RGBA) {
  return (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;
}

function fillIsDark(fill: Fill | undefined): boolean {
  if (!fill) return false;
  if (fill.kind === "solid") return luminance(fill.color) < 0.45;
  if (fill.kind === "gradient" && fill.stops.length)
    return fill.stops.every((s) => luminance(s.color) < 0.5);
  return false;
}

/* -------------------------------------------------------------- tables */

function drawTableShape(
  ctx: CanvasRenderingContext2D,
  shape: Extract<Shape, { kind: "table" }>,
  images: ImageMap,
  slideNo: number,
) {
  const { xf } = shape;
  const totalW = shape.colW.reduce((a, b) => a + b, 0) || 1;
  const totalH = shape.rowH.reduce((a, b) => a + b, 0) || 1;
  const sx = xf.w / totalW;
  const sy = xf.h / totalH;
  let y = 0;
  for (let r = 0; r < shape.cells.length; r++) {
    const rowH = (shape.rowH[r] || totalH / shape.cells.length) * sy;
    let x = 0;
    for (let c = 0; c < shape.cells[r].length; c++) {
      const cell = shape.cells[r][c];
      const colW = (shape.colW[c] || totalW / shape.cells[r].length) * sx;
      const header = shape.firstRow && r === 0;
      const style = paintStyle(ctx, cell.fill, colW, rowH, images, x, y);
      if (style) {
        ctx.fillStyle = style;
        ctx.fillRect(x, y, colW, rowH);
      } else if (header) {
        ctx.fillStyle = "rgba(0,0,0,0.07)";
        ctx.fillRect(x, y, colW, rowH);
      } else if (shape.bandRow && r % 2 === 0) {
        ctx.fillStyle = "rgba(0,0,0,0.035)";
        ctx.fillRect(x, y, colW, rowH);
      }
      ctx.strokeStyle = "rgba(0,0,0,0.3)";
      ctx.lineWidth = 0.75;
      ctx.strokeRect(x, y, colW, rowH);
      if (cell.body) {
        ctx.save();
        ctx.translate(x, y);
        drawText(ctx, cell.body, { x: 0, y: 0, w: colW, h: rowH, rot: 0, flipH: false, flipV: false }, slideNo, BLACK);
        ctx.restore();
      }
      x += colW;
    }
    y += rowH;
  }
}

/* ---------------------------------------------------------------- text */

interface TextItem {
  text: string;
  run: TextRun;
  width: number;
  space: boolean;
}

interface TextLine {
  items: TextItem[];
  bullet?: TextItem;
  /** pen offset of the first item, before alignment shifts */
  textX: number;
  bulletX: number;
  /** line box height, including leading */
  height: number;
  /** biggest font size on the line, used to place the baseline */
  maxSize: number;
  /** absolute baseline inside the text box, filled in by layoutText */
  baseline: number;
  width: number;
  align: TextParagraph["align"];
  /** last line of its paragraph (justification must not stretch it) */
  last: boolean;
}

const FALLBACK_RUN: TextRun = {
  text: "",
  sizePt: 18,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  color: BLACK,
  font: "sans-serif",
  spacingPt: 0,
  baseline: 0,
};

function hasText(body: TextBody): boolean {
  return body.paras.some((p) => p.runs.some((r) => r.text.trim().length > 0));
}

function fontOf(run: TextRun, size: number): string {
  return `${run.italic ? "italic " : ""}${run.bold ? "bold " : ""}${Math.max(0.5, size)}px ${run.font || "sans-serif"}`;
}

function measure(ctx: CanvasRenderingContext2D, run: TextRun, str: string, size: number, spacing: number): number {
  if (!str) return 0;
  ctx.font = fontOf(run, size);
  if (!spacing) return ctx.measureText(str).width;
  let w = 0;
  for (const ch of str) w += ctx.measureText(ch).width + spacing;
  return Math.max(0, w - spacing);
}

interface Layout {
  lines: TextLine[];
  height: number;
  scale: number;
}

/**
 * Wrap + vertically anchor a text body. `normAutofit` bodies are shrunk in
 * steps until they fit, mirroring PowerPoint's "shrink text on overflow".
 */
function layoutText(ctx: CanvasRenderingContext2D, body: TextBody, w: number, h: number): Layout {
  const usableW = Math.max(8, w - body.ins.l - body.ins.r);
  const boxH = Math.max(1, h - body.ins.t - body.ins.b);
  const steps = body.normAutofit ? [1, 0.94, 0.88, 0.82, 0.76, 0.7, 0.65, 0.6, 0.55, 0.5, 0.45, 0.4] : [1];
  let result: Layout = { lines: [], height: 0, scale: body.fontScale || 1 };

  for (let i = 0; i < steps.length; i++) {
    const scale = steps[i] * (body.fontScale || 1);
    const lines = buildLines(ctx, body, body.wrap === false ? Infinity : usableW, scale);
    const height = lines.reduce((a, l) => a + l.height, 0);
    result = { lines, height, scale };
    if (height <= boxH + 0.5 || i === steps.length - 1) break;
  }

  const startY =
    body.anchor === "ctr"
      ? body.ins.t + Math.max(0, (boxH - result.height) / 2)
      : body.anchor === "b"
        ? body.ins.t + Math.max(0, boxH - result.height)
        : body.ins.t;

  let cursor = startY;
  for (const l of result.lines) {
    // centre the glyph run inside its line box
    l.baseline = cursor + Math.min(l.height * 0.82, l.maxSize * 0.78 + Math.max(0, (l.height - l.maxSize) / 2));
    cursor += l.height;
  }
  return result;
}

function buildLines(ctx: CanvasRenderingContext2D, body: TextBody, wrapW: number, scale: number): TextLine[] {
  const lines: TextLine[] = [];
  // numbering counters are per outline level and restart above the level that changed
  const counters: number[] = [];

  for (const para of body.paras) {
    if (para.bullet?.kind === "auto") {
      counters[para.level] = (counters[para.level] ?? 0) + 1;
      counters.length = para.level + 1;
    }
    const marL = para.marL * scale;
    const indent = para.indent * scale;
    const bulletX = Math.max(0, marL + indent);
    const firstTextX = marL + Math.max(0, indent);
    const contTextX = marL;
    const runs = para.runs.filter((r) => r.text.length > 0);
    const startIdx = lines.length;
    const bullet = bulletSpec(ctx, para, para.runs[0] ?? FALLBACK_RUN, scale, counters[para.level] ?? 1);

    if (para.spaceBefore && startIdx > 0) lines.push(blankLine(para.spaceBefore * scale, para.align));

    if (!runs.length) {
      const size = (para.defSize ?? 18) * scale;
      if (bullet) lines.push(withBulletLine(bullet, bulletX, size * lineFactor(para.lineSpacing), para.align));
      else lines.push(blankLine(size * lineFactor(para.lineSpacing), para.align));
      continue;
    }

    type Tok = { text: string; run: TextRun; width: number; space: boolean; brk: boolean };
    const toks: Tok[] = [];
    for (const run of runs) {
      const size = run.sizePt * scale;
      const spacing = run.spacingPt * scale;
      for (const chunk of splitWords(run.text)) {
        if (chunk === "\n") {
          toks.push({ text: "", run, width: 0, space: false, brk: true });
          continue;
        }
        toks.push({
          text: chunk,
          run,
          width: measure(ctx, run, chunk, size, spacing),
          space: /^\s+$/.test(chunk),
          brk: false,
        });
      }
    }

    let items: TextItem[] = [];
    let width = 0;
    let maxSize = 0;

    let firstBatch = true;
    const push = () => {
      lines.push({
        items,
        bullet: firstBatch ? bullet : undefined,
        textX: firstBatch ? firstTextX : contTextX,
        bulletX,
        height: Math.max(1, maxSize * lineFactor(para.lineSpacing)),
        maxSize,
        baseline: 0,
        width,
        align: para.align,
        last: false,
      });
      items = [];
      width = 0;
      maxSize = 0;
    };

    for (const t of toks) {
      if (t.brk) {
        push();
        firstBatch = false;
        continue;
      }
      const fits = width + t.width <= wrapW + 0.5;
      if (items.length && !fits && !t.space) {
        push();
        firstBatch = false;
      }
      if (!items.length && t.space) continue; // never lead a line with whitespace
      items.push({ text: t.text, run: t.run, width: t.width, space: t.space });
      width += t.width;
      maxSize = Math.max(maxSize, t.run.sizePt * scale);
    }
    push();
    if (lines.length > startIdx) lines[lines.length - 1].last = true;

    if (para.spaceAfter) lines.push(blankLine(para.spaceAfter * scale, para.align));
  }
  return lines;
}

function withBulletLine(bullet: TextItem, bulletX: number, height: number, align: TextParagraph["align"]): TextLine {
  return {
    items: [],
    bullet,
    textX: bulletX,
    bulletX,
    height: Math.max(1, height),
    maxSize: bullet.run.sizePt,
    baseline: 0,
    width: 0,
    align,
    last: true,
  };
}

function blankLine(height: number, align: TextParagraph["align"]): TextLine {
  return {
    items: [],
    textX: 0,
    bulletX: 0,
    height: Math.max(1, height),
    maxSize: 0,
    baseline: 0,
    width: 0,
    align,
    last: true,
  };
}

function lineFactor(spacing?: number): number {
  return spacing && spacing > 0 ? spacing : 1.2;
}

function splitWords(s: string): string[] {
  const out: string[] = [];
  let buf = "";
  for (const ch of s) {
    if (ch === "\n") {
      if (buf) out.push(buf);
      buf = "";
      out.push("\n");
      continue;
    }
    if (/\s/.test(ch)) {
      // keep whitespace glued to the word that follows it
      if (buf && /\s/.test(buf.slice(-1))) buf += ch;
      else {
        if (buf) out.push(buf);
        buf = ch;
      }
      continue;
    }
    buf += ch;
  }
  if (buf) out.push(buf);
  return out;
}

function bulletSpec(
  ctx: CanvasRenderingContext2D,
  para: TextParagraph,
  firstRun: TextRun,
  scale: number,
  n: number,
): TextItem | undefined {
  const spec = para.bullet;
  if (!spec || spec.kind === "none") return undefined;
  const glyph = spec.kind === "char" ? spec.char || "\u2022" : autoNumber(spec.fmt, n);
  const baseSize = (para.defSize ?? firstRun.sizePt ?? 18) * scale;
  const size = baseSize * (spec.kind === "char" && spec.sizePct ? spec.sizePct : 0.95);
  const run: TextRun = {
    text: glyph,
    sizePt: firstRun.sizePt,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    color: spec.color ?? firstRun.color,
    font: spec.kind === "char" && spec.font ? `'${spec.font.replace(/["']/g, "")}',sans-serif` : firstRun.font,
    spacingPt: 0,
    baseline: 0,
  };
  const width = measure(ctx, run, glyph, size, 0) + Math.max(2.5, size * 0.2);
  return { text: glyph, run, width, space: false };
}

function autoNumber(fmt: string, n: number): string {
  const letters = (v: number, upper: boolean) => {
    let s = "";
    let x = v;
    while (x > 0) {
      const m = (x - 1) % 26;
      s = String.fromCharCode(65 + m) + s;
      x = Math.floor((x - 1) / 26);
    }
    return upper ? s : s.toLowerCase();
  };
  switch (fmt) {
    case "arabicParenR":
      return `${n})`;
    case "arabicParenBoth":
      return `(${n})`;
    case "arabicPlain":
      return `${n}`;
    case "alphaLcPeriod":
      return `${letters(n, false)}.`;
    case "alphaUcPeriod":
      return `${letters(n, true)}.`;
    case "alphaLcParenR":
      return `${letters(n, false)})`;
    case "romanLcPeriod":
      return `${toRoman(n).toLowerCase()}.`;
    case "romanUcPeriod":
      return `${toRoman(n)}.`;
    default:
      return `${n}.`;
  }
}

function toRoman(num: number): string {
  const map: Array<[number, string]> = [
    [1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"],
    [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"],
  ];
  let out = "";
  let n = num;
  for (const [v, s] of map) while (n >= v) { out += s; n -= v; }
  return out || "I";
}

function drawText(
  ctx: CanvasRenderingContext2D,
  body: TextBody,
  xf: XForm,
  slideNo: number,
  autoColor: RGBA,
) {
  const layout = layoutText(ctx, body, xf.w, xf.h);
  if (!layout.lines.length) return;
  const boxW = Math.max(1, xf.w - body.ins.l - body.ins.r);

  for (const line of layout.lines) {
    if (!line.items.length && !line.bullet) continue;
    const natural = line.items.reduce((a, r) => a + r.width, 0);
    let shift = body.ins.l + line.textX;
    if (line.align === "ctr") shift += Math.max(0, (boxW - line.textX - natural) / 2);
    else if (line.align === "r") shift += Math.max(0, boxW - line.textX - natural);

    let extra = 0;
    const gaps = line.items.length - 1;
    if (line.align === "just" && !line.last && gaps > 0) {
      const room = boxW - line.textX - natural;
      if (room > 0) extra = room / gaps;
    }

    if (line.bullet) {
      const b = line.bullet;
      const size = Math.max(1, b.run.sizePt * layout.scale);
      ctx.font = fontOf(b.run, size);
      ctx.fillStyle = css(b.run.color ?? autoColor);
      ctx.fillText(b.text, body.ins.l + line.bulletX, line.baseline);
    }

    let pen = shift;
    for (const item of line.items) {
      const run = item.run;
      const size = Math.max(0.5, run.sizePt * layout.scale);
      const spacing = run.spacingPt * layout.scale;
      ctx.font = fontOf(run, size);
      const color = run.color && run.color.a > 0 ? run.color : autoColor;
      ctx.fillStyle = css(color);
      const y = line.baseline + (run.baseline ? (-size * run.baseline) / 2 : 0);
      const label = run.text === "{slide}" ? String(slideNo) : item.text;
      if (spacing) {
        let cx = pen;
        for (const ch of label) {
          ctx.fillText(ch, cx, y);
          cx += ctx.measureText(ch).width + spacing;
        }
      } else {
        ctx.fillText(label, pen, y);
      }
      if (run.underline) rule(ctx, color, pen, y + size * 0.13, item.width, size);
      if (run.strike) rule(ctx, color, pen, y - size * 0.32, item.width, size);
      pen += item.width + extra;
    }
  }
}

function rule(ctx: CanvasRenderingContext2D, color: RGBA, x: number, y: number, w: number, size: number) {
  ctx.save();
  ctx.strokeStyle = css(color);
  ctx.lineWidth = Math.max(0.5, size / 20);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + Math.max(0, w), y);
  ctx.stroke();
  ctx.restore();
}

/* ----------------------------------------------------------- helpers */

export function makeCanvas(w: number, h: number) {
  const host = canvasHost();
  const canvas = host.create(w, h);
  return { canvas, ctx: canvas.getContext("2d") as unknown as CanvasRenderingContext2D };
}

export { WHITE as PAGE_WHITE };
