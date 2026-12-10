import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Download,
  FileText,
  Images,
  Info,
  Loader2,
  Presentation,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  TriangleAlert,
} from "lucide-react";
import { formatBytes } from "../lib/pdf";
import {
  PAGE_SIZES,
  deckToImages,
  deckToPdf,
  deckToText,
  friendlyPptError,
  loadPresentation,
  prepareImages,
  renderSlideThumb,
  textExtension,
  zipDeckImages,
  type DeckImageOptions,
  type ImageMap,
  type PptDeck,
  type PptFormat,
  type PdfOptions,
} from "../lib/ppt";
import { canEncode, type RasterFormat } from "../lib/raster";

const EASE = [0.22, 1, 0.36, 1] as const;

type Phase = "picking" | "loading" | "ready" | "converting" | "done" | "error";

const RESOLUTIONS: { pxPerPt: number; label: string; dpi: number; hint: string }[] = [
  { pxPerPt: 1, label: "1×", dpi: 72, hint: "SCREEN" },
  { pxPerPt: 1.5, label: "1.5×", dpi: 108, hint: "DRAFT" },
  { pxPerPt: 2, label: "2×", dpi: 144, hint: "SHARP" },
  { pxPerPt: 3, label: "3×", dpi: 216, hint: "PRINT" },
];

const ENCODINGS: Record<PptFormat, { label: string; tag: string; blurb: string }> = {
  jpeg: { label: "JPEG", tag: "SMALL PDF", blurb: "Photographic slides compress well — the smallest PDF by far." },
  png: { label: "PNG", tag: "CRISP PDF", blurb: "Lossless pages: sharp text and flat colour, bigger file." },
};

const PAGE_ORDER: PdfOptions["pageSize"][] = ["match", "a4-landscape", "letter-landscape", "a4", "letter"];

type Output = "pdf" | "images" | "text";

const OUTPUTS: Record<Output, { label: string; tag: string; blurb: string }> = {
  pdf: { label: "PDF", tag: "DOC", blurb: "One PDF page per slide, at the deck's own size." },
  images: { label: "IMAGES", tag: "ZIP", blurb: "A JPG / PNG / WebP file per slide — for galleries and web." },
  text: { label: "TEXT", tag: "MD", blurb: "Titles, bullets and tables as Markdown or plain text." },
};

function baseName(name: string) {
  const base = name.replace(/\.(pptx|ppt)$/i, "").trim() || "presentation";
  return base.replace(/[^\w\- ]+/g, "").replace(/\s+/g, "-").slice(0, 60);
}

interface SlidesToolProps {
  file: File | null;
  onPick: (file: File | null) => void;
  onClose?: () => void;
}

export default function SlidesTool({ file, onPick, onClose }: SlidesToolProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);

  const [phase, setPhase] = useState<Phase>(file ? "loading" : "picking");
  const [error, setError] = useState<string | null>(null);
  const [deck, setDeck] = useState<PptDeck | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [rendering, setRendering] = useState<number | null>(null);

  const [output, setOutput] = useState<Output>("pdf");
  const [imageFormat, setImageFormat] = useState<RasterFormat>("jpeg");
  const [textFormat, setTextFormat] = useState<"markdown" | "text">("markdown");
  const [pxPerPt, setPxPerPt] = useState(2);
  const [format, setFormat] = useState<PptFormat>("jpeg");
  const [quality, setQuality] = useState(0.86);
  const [pageSize, setPageSize] = useState<PdfOptions["pageSize"]>("match");
  const [marginPt, setMarginPt] = useState(24);

  const [result, setResult] = useState<{ blob: Blob; pages: number; kind: Output } | null>(null);
  const webpOk = useMemo(() => canEncode("webp"), []);
  const [progress, setProgress] = useState({ done: 0, total: 0 });

  const imagesRef = useRef<ImageMap | null>(null);
  const thumbsRef = useRef(new Map<number, Promise<string>>());

  /* ------------------------------------------------------------- intake */

  const open = useCallback(async (f: File) => {
    setPhase("loading");
    setError(null);
    setResult(null);
    setDeck(null);
    try {
      const bytes = await f.arrayBuffer();
      const d = await loadPresentation(bytes, f.name);
      imagesRef.current = await prepareImages(d);
      thumbsRef.current = new Map();
      setDeck(d);
      setSelected(new Set(Array.from({ length: d.slides.length }, (_, i) => i)));
      setPhase("ready");
    } catch (err) {
      setError(friendlyPptError(err));
      setPhase("error");
    }
  }, []);

  useEffect(() => {
    if (file) void open(file);
    else setPhase("picking");
  }, [file, open]);

  const reset = useCallback(() => {
    imagesRef.current = null;
    thumbsRef.current = new Map();
    setDeck(null);
    setResult(null);
    setError(null);
    setSelected(new Set());
    onPick(null);
  }, [onPick]);

  const pick = (files: FileList | null) => {
    if (files && files.length) onPick(files[0]);
  };

  const getThumb = useCallback(
    async (index: number) => {
      const hit = thumbsRef.current.get(index);
      if (hit) return hit;
      const d = deck;
      const images = imagesRef.current;
      if (!d || !images || !d.slides[index]) throw new Error("no slide");
      const p = renderSlideThumb(d, d.slides[index], images, 480);
      thumbsRef.current.set(index, p);
      p.catch(() => thumbsRef.current.delete(index));
      return p;
    },
    [deck],
  );

  /* ------------------------------------------------------------ convert */

  const convert = useCallback(async () => {
    if (!deck || !imagesRef.current || phase === "converting") return;
    const slides = deck.slides.filter((_, i) => selected.has(i));
    if (!slides.length) return;
    setPhase("converting");
    setProgress({ done: 0, total: slides.length });
    try {
      if (output === "pdf") {
        const out = await deckToPdf(
          deck,
          slides,
          imagesRef.current,
          { pxPerPt, format, quality, pageSize, marginPt: pageSize === "match" ? 0 : marginPt },
          { title: file ? baseName(file.name) : undefined },
          (done, total) => {
            setProgress({ done, total });
            setRendering(slides[done - 1]?.index ?? null);
          },
        );
        setResult({ blob: out.blob, pages: out.pages, kind: "pdf" });
      } else if (output === "images") {
        const opts: DeckImageOptions = {
          pxPerPt,
          format: imageFormat === "webp" && !webpOk ? "jpeg" : imageFormat,
          quality,
        };
        const files = await deckToImages(
          deck,
          slides,
          imagesRef.current,
          opts,
          (done, total) => {
            setProgress({ done, total });
            setRendering(slides[done - 1]?.index ?? null);
          },
        );
        const blob = await zipDeckImages(files, (pct) => setProgress({ done: Math.round(pct), total: 100 }));
        setResult({ blob, pages: files.length, kind: "images" });
      } else {
        const text = deckToText(deck, { format: textFormat, includeTables: true });
        const blob = new Blob([text], {
          type: textFormat === "markdown" ? "text/markdown" : "text/plain",
        });
        setResult({ blob, pages: deck.slides.length, kind: "text" });
      }
      setPhase("done");
    } catch (err) {
      setError(friendlyPptError(err));
      setPhase("error");
    } finally {
      setRendering(null);
    }
  }, [deck, selected, phase, output, imageFormat, textFormat, webpOk, pxPerPt, format, quality, pageSize, marginPt, file]);

  const download = useCallback(() => {
    if (!result) return;
    const stem = file ? baseName(file.name) : "presentation";
    const suffix =
      result.kind === "pdf" ? ".pdf" : result.kind === "images" ? `-${imageFormat}.zip` : `.${textExtension(textFormat)}`;
    const url = URL.createObjectURL(result.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${stem}${suffix}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }, [result, file, imageFormat, textFormat]);

  const dims = useMemo(() => {
    if (!deck) return null;
    const page =
      pageSize === "match"
        ? { w: deck.wPt, h: deck.hPt }
        : flipFor(deck, PAGE_SIZES[pageSize]);
    return {
      page,
      px: `${Math.round(deck.wPt * pxPerPt)} × ${Math.round(deck.hPt * pxPerPt)} px`,
      inch: `${(page.w / 72).toFixed(1)} × ${(page.h / 72).toFixed(1)} in`,
    };
  }, [deck, pageSize, pxPerPt]);

  /* ---------------------------------------------------------- pickers */

  const dropzone = (big: boolean) => (
    <div
      role="button"
      tabIndex={0}
      aria-label="Upload a PowerPoint presentation"
      onClick={() => inputRef.current?.click()}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && inputRef.current?.click()}
      onDragEnter={(e) => {
        e.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={(e) => e.preventDefault()}
      onDragLeave={(e) => {
        e.preventDefault();
        dragDepth.current -= 1;
        if (dragDepth.current <= 0) {
          dragDepth.current = 0;
          setDragging(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        pick(e.dataTransfer.files);
      }}
      className={`group flex cursor-pointer flex-col items-center justify-center gap-4 rounded-[22px] border-2 border-dashed p-8 text-center transition-all duration-300 ${
        big ? "min-h-[300px]" : "min-h-[200px]"
      } ${
        dragging
          ? "border-accent bg-accent/[0.06]"
          : "border-ink/20 bg-cream hover:border-ink/45 hover:bg-ink/[0.02]"
      }`}
    >
      <motion.div
        animate={dragging ? { scale: 1.12, rotate: -4 } : { scale: 1 }}
        transition={{ type: "spring", stiffness: 300, damping: 18 }}
        className={`grid size-14 place-items-center rounded-2xl transition-colors ${
          dragging ? "bg-accent text-cream" : "bg-ink text-paper"
        }`}
      >
        <Presentation size={24} />
      </motion.div>
      <div>
        <p className="text-lg font-semibold tracking-tight">
          {dragging ? "Release to press it" : "Drop a presentation here"}
        </p>
        <p className="mt-1 text-sm text-stone">
          or{" "}
          <span className="font-semibold text-accent underline underline-offset-4">
            browse your files
          </span>
        </p>
      </div>
      <p className="max-w-sm text-[13px] leading-relaxed text-ink2">
        .pptx (PowerPoint 2007+) and legacy .ppt (97–2003) are both read in this tab —
        masters, layouts, theme colours, text, tables and pictures included.
      </p>
    </div>
  );

  const shared = (
    <input
      ref={inputRef}
      type="file"
      className="hidden"
      accept=".pptx,.ppt,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-powerpoint"
      onChange={(e) => {
        pick(e.target.files);
        e.target.value = "";
      }}
    />
  );

  /* ------------------------------------------------------------ landing */

  if (!deck) {
    return (
      <section className="mx-auto max-w-3xl px-4 pb-24 pt-28 sm:px-6 sm:pt-32">
        {shared}
        <div className="mb-8 flex items-start gap-4">
          <div className="grid size-11 shrink-0 place-items-center rounded-2xl bg-ink text-paper">
            <Presentation size={19} />
          </div>
          <div>
            <h1 className="font-sans text-3xl font-bold tracking-[-0.02em] sm:text-4xl">
              PowerPoint{" "}
              <span className="font-display font-medium italic text-accent">to</span> PDF
            </h1>
            <p className="mt-1 font-mono text-[10.5px] tracking-[0.22em] text-stone">
              .PPTX · .PPT · ONE PDF PAGE PER SLIDE
            </p>
          </div>
          {onClose && (
            <button
              onClick={onClose}
              className="ml-auto hidden items-center gap-2 rounded-full border border-line bg-cream px-3.5 py-2 font-mono text-[10px] tracking-[0.16em] text-ink2 transition-colors hover:border-ink/40 hover:text-ink sm:flex"
            >
              <ArrowLeft size={13} /> PDF PRESS
            </button>
          )}
        </div>

        {error && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            className="mb-5 flex items-start gap-3 rounded-2xl border border-ember/30 bg-ember/[0.08] px-4 py-3 text-sm text-ember"
          >
            <TriangleAlert size={17} className="mt-0.5 shrink-0" />
            <p className="flex-1 leading-snug">{error}</p>
            <button
              onClick={() => setError(null)}
              className="font-mono text-[10px] tracking-[0.16em] underline underline-offset-2"
            >
              DISMISS
            </button>
          </motion.div>
        )}

        {phase === "loading" ? (
          <div className="flex min-h-[300px] flex-col items-center justify-center gap-4 rounded-[22px] border border-line bg-cream">
            <Loader2 size={26} className="animate-spin text-accent" />
            <p className="font-mono text-[11px] tracking-[0.26em] text-ink2">READING PRESENTATION…</p>
            <p className="max-w-xs text-center text-[13px] text-stone">
              Unzipping the package, resolving masters, layouts, themes and fonts — all on
              this device.
            </p>
          </div>
        ) : (
          dropzone(true)
        )}

        <div className="mt-8 grid gap-px overflow-hidden rounded-3xl border border-line bg-line sm:grid-cols-3">
          {[
            { t: "Parsed in the tab", d: "JSZip + a hand-written OOXML reader. No upload, no server, no queue." },
            { t: "True page size", d: "Pages keep the deck's own dimensions, so a 13.3×7.5in slide prints at 13.3×7.5in." },
            { t: "Honest about gaps", d: "Charts, SmartArt and embedded media can't be drawn in a browser — they're reported, never faked." },
          ].map((c) => (
            <div key={c.t} className="bg-cream p-6">
              <p className="text-[14.5px] font-semibold tracking-tight">{c.t}</p>
              <p className="mt-2 text-[13px] leading-relaxed text-ink2">{c.d}</p>
            </div>
          ))}
        </div>

        {onClose && (
          <button
            onClick={onClose}
            className="mt-6 flex items-center gap-2 font-mono text-[10.5px] tracking-[0.18em] text-stone hover:text-ink sm:hidden"
          >
            <ArrowLeft size={13} /> BACK TO PDF → IMAGES
          </button>
        )}
      </section>
    );
  }

  /* ---------------------------------------------------------- workspace */

  const ratio = deck.wPt / deck.hPt;

  return (
    <div className="mx-auto max-w-7xl px-4 pb-56 pt-24 sm:px-6 sm:pt-28" data-tool="slides">
      {shared}

      <motion.div
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.6, ease: EASE }}
        className="mb-7 flex flex-wrap items-center gap-4"
      >
        <button
          onClick={reset}
          disabled={phase === "converting"}
          className="group flex items-center gap-2 rounded-full border border-line bg-cream px-4 py-2 font-mono text-[10.5px] tracking-[0.18em] text-ink2 transition-all hover:border-ink/40 hover:text-ink disabled:opacity-40"
        >
          <ArrowLeft size={14} className="transition-transform group-hover:-translate-x-0.5" />
          NEW FILE
        </button>

        <div className="flex min-w-0 items-center gap-3">
          <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-ink text-paper">
            <FileText size={17} />
          </div>
          <div className="min-w-0">
            <p className="max-w-[280px] truncate text-sm font-semibold tracking-tight sm:max-w-md">
              {file?.name ?? "presentation"}
            </p>
            <p className="mt-0.5 font-mono text-[10px] tracking-[0.18em] text-stone">
              {deck.slides.length} SLIDES · {deck.source.toUpperCase()} · {dims?.inch}
            </p>
          </div>
        </div>

        <span className="ml-auto hidden items-center gap-1.5 rounded-full border border-line bg-cream px-3 py-1.5 font-mono text-[9.5px] tracking-[0.14em] text-ink2 sm:flex">
          <ShieldCheck size={12} className="text-accent" />
          PROCESSED IN THIS TAB ONLY
        </span>
      </motion.div>

      {(deck.skipped > 0 || deck.warnings.length > 0) && (
        <div className="mb-7 flex items-start gap-3 rounded-2xl border border-line bg-cream px-4 py-3.5 text-[13px] leading-relaxed text-ink2">
          {deck.reconstructed ? (
            <AlertTriangle size={16} className="mt-0.5 shrink-0 text-accent" />
          ) : (
            <Info size={16} className="mt-0.5 shrink-0 text-accent" />
          )}
          <div className="space-y-1">
            {deck.skipped > 0 && (
              <p>
                <span className="font-semibold text-ink">{deck.skipped}</span> object
                {deck.skipped === 1 ? "" : "s"} couldn’t be drawn in a browser (charts,
                SmartArt, embedded media, vector formats) and are missing from the PDF.
              </p>
            )}
            {deck.warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </div>
        </div>
      )}

      <div className="grid items-start gap-6 lg:grid-cols-[340px_1fr] lg:gap-8">
        {/* ------------------------------------------------------------ settings */}
        <motion.aside
          initial={{ opacity: 0, x: -24 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.8, ease: EASE, delay: 0.1 }}
          className="rounded-3xl border border-ink bg-ink p-6 text-paper shadow-[0_30px_60px_-30px_rgba(27,24,19,0.5)] sm:p-7 lg:sticky lg:top-24"
          aria-label="Export settings"
        >
          <div className="mb-7 flex items-center justify-between">
            <span className="flex items-center gap-2.5 font-mono text-[11px] font-medium tracking-[0.28em] text-paper/85">
              <SlidersHorizontal size={14} className="text-accent" />
              EXPORT SETTINGS
            </span>
            <span className="size-1.5 animate-pulse rounded-full bg-accent" />
          </div>

          <SettingsGroup label="OUTPUT">
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(OUTPUTS) as Output[]).map((o) => (
                <SettingButton
                  key={o}
                  active={output === o}
                  disabled={phase === "converting"}
                  onClick={() => {
                    setOutput(o);
                    setResult(null);
                  }}
                  title={OUTPUTS[o].blurb}
                >
                  <span className="block text-[13px] font-bold leading-none">{OUTPUTS[o].label}</span>
                  <span className={`mt-1 block font-mono text-[8.5px] tracking-[0.1em] ${output === o ? "text-ink/70" : "text-paper/60"}`}>
                    {OUTPUTS[o].tag}
                  </span>
                </SettingButton>
              ))}
            </div>
            <p className="mt-3 text-[12.5px] leading-snug text-paper/75">{OUTPUTS[output].blurb}</p>
          </SettingsGroup>

          {output === "text" && (
            <SettingsGroup label="TEXT FORMAT">
              <div className="grid grid-cols-2 gap-2">
                {(["markdown", "text"] as const).map((f) => (
                  <SettingButton
                    key={f}
                    active={textFormat === f}
                    disabled={phase === "converting"}
                    onClick={() => {
                      setTextFormat(f);
                      setResult(null);
                    }}
                    title={f === "markdown" ? "Headings, bullets and tables as Markdown (.md)" : "Plain text with a form feed between slides (.txt)"}
                  >
                    <span className="block font-mono text-[10px] font-semibold tracking-[0.12em]">
                      {f === "markdown" ? "MARKDOWN .MD" : "PLAIN .TXT"}
                    </span>
                  </SettingButton>
                ))}
              </div>
              <p className="mt-3 text-[12.5px] leading-snug text-paper/75">
                Titles, bullet levels and tables survive. So does the order you read the slide in.
              </p>
            </SettingsGroup>
          )}

          <SettingsGroup label={output === "images" ? "IMAGE RESOLUTION" : "RESOLUTION"}>
            <div className="grid grid-cols-4 gap-2">
              {RESOLUTIONS.map((r) => (
                <SettingButton
                  key={r.pxPerPt}
                  active={pxPerPt === r.pxPerPt}
                  disabled={phase === "converting"}
                  onClick={() => {
                    setPxPerPt(r.pxPerPt);
                    setResult(null);
                  }}
                  title={`${r.dpi} dpi · ${r.hint}`}
                >
                  <span className="block text-[15px] font-bold leading-none">{r.label}</span>
                  <span className={`mt-1 block font-mono text-[8.5px] tracking-[0.1em] ${pxPerPt === r.pxPerPt ? "text-ink/70" : "text-paper/60"}`}>
                    {r.dpi} DPI
                  </span>
                </SettingButton>
              ))}
            </div>
          </SettingsGroup>

          {output === "pdf" && (
          <SettingsGroup label="PDF PAGE SIZE">
            <div className="grid grid-cols-2 gap-2">
              {PAGE_ORDER.map((k) => (
                <SettingButton
                  key={k}
                  active={pageSize === k}
                  disabled={phase === "converting"}
                  onClick={() => {
                    setPageSize(k);
                    setResult(null);
                  }}
                  title={PAGE_SIZES[k].hint}
                >
                  <span className="block font-mono text-[10px] font-semibold tracking-[0.12em]">
                    {k === "match" ? "MATCH SLIDE" : PAGE_SIZES[k].label}
                  </span>
                  <span className={`mt-1 block text-[11px] leading-tight ${pageSize === k ? "text-ink/70" : "text-paper/60"}`}>
                    {k === "match" ? `${Math.round(deck.wPt)} × ${Math.round(deck.hPt)} pt` : PAGE_SIZES[k].hint}
                  </span>
                </SettingButton>
              ))}
            </div>
            {pageSize !== "match" && (
              <div className="mt-4">
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-mono text-[9.5px] tracking-[0.22em] text-paper/70">MARGIN</span>
                  <span className="font-mono text-[11px] font-semibold tabular-nums text-accent">
                    {marginPt} pt
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={48}
                  step={2}
                  value={marginPt}
                  disabled={phase === "converting"}
                  onChange={(e) => {
                    setMarginPt(Number(e.target.value));
                    setResult(null);
                  }}
                  className="press-range"
                  aria-label="Page margin in points"
                  style={rangeStyle(marginPt / 48)}
                />
              </div>
            )}
          </SettingsGroup>
          )}

          <SettingsGroup label={output === "images" ? "IMAGE FORMAT" : "PAGE ENCODING"}>
            <div className="grid grid-cols-2 gap-2">
              {(output === "images" ? (["jpeg", "png", "webp"] as RasterFormat[]) : (Object.keys(ENCODINGS) as PptFormat[])).map((f) => (
                <SettingButton
                  key={f}
                  active={(output === "images" ? imageFormat : format) === f}
                  disabled={phase === "converting" || (f === "webp" && !webpOk)}
                  onClick={() => {
                    if (output === "images") setImageFormat(f as RasterFormat);
                    else setFormat(f as PptFormat);
                    setResult(null);
                  }}
                  title={f === "webp" && !webpOk ? "This browser cannot encode WebP" : ENCODINGS[f as PptFormat]?.blurb ?? "Smaller files, transparency kept where available"}
                >
                  <span className="block text-[15px] font-bold leading-none">
                    {ENCODINGS[f as PptFormat]?.label ?? "WEBP"}
                  </span>
                  <span className={`mt-1 block font-mono text-[8.5px] tracking-[0.1em] ${
                    (output === "images" ? imageFormat : format) === f ? "text-ink/70" : "text-paper/60"
                  }`}>
                    {ENCODINGS[f as PptFormat]?.tag ?? "TINY"}
                  </span>
                </SettingButton>
              ))}
            </div>
            <p className="mt-3 text-[12.5px] leading-snug text-paper/75">
              {output === "images" && imageFormat === "webp"
                ? "WebP pages — the smallest files, ideal for the web."
                : ENCODINGS[format].blurb}
            </p>
            {(output === "images" ? imageFormat !== "png" : format === "jpeg") && (
              <div className="mt-4">
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-mono text-[9.5px] tracking-[0.22em] text-paper/70">QUALITY</span>
                  <span className="font-mono text-[11px] font-semibold tabular-nums text-accent">
                    {Math.round(quality * 100)}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0.4}
                  max={0.98}
                  step={0.02}
                  value={quality}
                  disabled={phase === "converting"}
                  onChange={(e) => {
                    setQuality(Number(e.target.value));
                    setResult(null);
                  }}
                  className="press-range"
                  aria-label="JPEG quality"
                  style={rangeStyle((quality - 0.4) / 0.58)}
                />
              </div>
            )}
          </SettingsGroup>

          <div className="mt-6 border-t border-white/15 pt-5 font-mono text-[10px] leading-relaxed tracking-[0.12em] text-paper/60">
            <p>SLIDE {Math.round(deck.wPt)} × {Math.round(deck.hPt)} PT</p>
            <p className="text-paper/85">PAGE {dims ? `${Math.round(dims.page.w)} × ${Math.round(dims.page.h)} PT` : ""}</p>
            <p className="text-paper/85">RASTER {dims?.px}</p>
          </div>
        </motion.aside>

        {/* ----------------------------------------------------------- slides */}
        <div>
          <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="font-display text-2xl font-semibold italic tracking-tight">Slides</h2>
            <div className="flex items-center gap-3 font-mono text-[10px] tracking-[0.2em] text-stone">
              <button
                onClick={() => setSelected(new Set(deck.slides.map((_, i) => i)))}
                disabled={phase === "converting"}
                className="hover:text-ink disabled:opacity-40"
              >
                ALL
              </button>
              <span className="text-line">·</span>
              <button
                onClick={() => setSelected(new Set())}
                disabled={phase === "converting"}
                className="hover:text-ink disabled:opacity-40"
              >
                NONE
              </button>
              <span className="text-line">·</span>
              <span className="text-ink">{selected.size} SELECTED</span>
            </div>
          </div>

          <div className={`grid gap-4 ${ratio > 2.4 ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
            {deck.slides.map((_, i) => (
              <SlideCard
                key={i}
                index={i}
                ratio={ratio}
                selected={selected.has(i)}
                busy={rendering === i}
                disabled={phase === "converting"}
                getThumb={getThumb}
                onToggle={(idx) =>
                  setSelected((prev) => {
                    const next = new Set(prev);
                    if (next.has(idx)) next.delete(idx);
                    else next.add(idx);
                    return next;
                  })
                }
              />
            ))}
          </div>
        </div>
      </div>

      {/* -------------------------------------------------------- bottom bar */}
      <div className="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex justify-center px-3 pb-4 sm:pb-6">
        <motion.div
          initial={{ y: 120, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ type: "spring", stiffness: 260, damping: 28 }}
          className="pointer-events-auto flex w-full max-w-3xl flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-line bg-cream/90 p-3 shadow-[0_24px_70px_-24px_rgba(27,24,19,0.45)] backdrop-blur-xl sm:flex-nowrap"
        >
          <div className="min-w-0 flex-1 pl-1.5">
            {phase === "converting" ? (
              <div>
                <div className="flex items-baseline justify-between font-mono text-[10.5px] tracking-[0.16em] text-ink2">
                  <span>PRESSING SLIDES</span>
                  <span className="tabular-nums text-ink">
                    {progress.done}/{progress.total}
                  </span>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink/10">
                  <motion.div
                    className="h-full rounded-full bg-accent"
                    animate={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }}
                    transition={{ duration: 0.3, ease: "easeOut" }}
                  />
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-3 font-mono text-[10.5px] tracking-[0.14em] text-stone">
                <span>
                  <span className="font-semibold text-ink">{selected.size}</span>/{deck.slides.length} SLIDES
                </span>
                <span className="hidden h-3.5 w-px bg-line sm:block" />
                <span>
                  {output === "text"
                    ? textFormat === "markdown"
                      ? "MARKDOWN"
                      : "PLAIN TEXT"
                    : `${output === "images" ? imageFormat.toUpperCase() : ENCODINGS[format].label} · ${pxPerPt}×${
                        (output === "images" ? imageFormat !== "png" : format === "jpeg") ? ` · Q${Math.round(quality * 100)}` : ""
                      }`}
                </span>
                {result && (
                  <>
                    <span className="hidden h-3.5 w-px bg-line sm:block" />
                    <span className="text-accent">
                      {result.pages} {result.kind === "pdf" ? "PP" : result.kind === "images" ? "FILES" : "SLIDES"} ·{" "}
                      {formatBytes(result.blob.size)}
                    </span>
                  </>
                )}
              </div>
            )}
          </div>

          <AnimatePresence initial={false} mode="popLayout">
            {result ? (
              <motion.div
                key="done"
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.94 }}
                className="flex items-center gap-2"
              >
                <button
                  onClick={reset}
                  className="flex items-center gap-2 rounded-xl border border-line px-3.5 py-2.5 font-mono text-[10.5px] tracking-[0.16em] text-ink2 hover:border-ink/40 hover:text-ink"
                >
                  <RotateCcw size={13} /> AGAIN
                </button>
                <button
                  onClick={download}
                  className="flex items-center gap-2 rounded-xl bg-accent px-5 py-2.5 font-mono text-[11px] font-semibold tracking-[0.16em] text-cream shadow-[0_14px_30px_-14px_rgba(255,74,28,0.8)] transition-transform hover:-translate-y-0.5"
                >
                  <Download size={14} />
                  {result?.kind === "images" ? "DOWNLOAD ZIP" : result?.kind === "text" ? `DOWNLOAD ${textFormat === "markdown" ? "MD" : "TXT"}` : "DOWNLOAD PDF"}
                </button>
              </motion.div>
            ) : (
              <motion.button
                key="go"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                onClick={convert}
                disabled={phase === "converting" || selected.size === 0}
                className="flex items-center gap-2 rounded-xl bg-ink px-5 py-2.5 font-mono text-[11px] font-semibold tracking-[0.16em] text-paper transition-transform hover:-translate-y-0.5 disabled:opacity-40"
              >
                {phase === "converting" ? (
                  <Loader2 size={14} className="animate-spin" />
                ) : (
                  <Images size={14} className="text-accent" />
                )}
                {phase === "converting"
                  ? "WORKING…"
                  : output === "images"
                    ? "EXPORT SLIDES AS IMAGES"
                    : output === "text"
                      ? "EXPORT SLIDE TEXT"
                      : "CONVERT TO PDF"}
              </motion.button>
            )}
          </AnimatePresence>
        </motion.div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------- bits */

function flipFor(deck: PptDeck, preset: { w: number; h: number }) {
  if (deck.wPt >= deck.hPt && preset.w < preset.h) return { w: preset.h, h: preset.w };
  if (deck.wPt < deck.hPt && preset.w > preset.h) return { w: preset.h, h: preset.w };
  return preset;
}

function rangeStyle(pct: number) {
  const p = `${Math.round(Math.max(0, Math.min(1, pct)) * 100)}%`;
  return {
    "--range-track": `linear-gradient(90deg, #FF4A1C ${p}, rgba(252,250,244,0.18) ${p})`,
  } as React.CSSProperties;
}

function SettingsGroup({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="mb-6 last:mb-0">
      <p className="mb-3 font-mono text-[10px] font-medium tracking-[0.25em] text-paper/70">{label}</p>
      {children}
    </div>
  );
}

function SettingButton({
  active,
  disabled,
  onClick,
  title,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`rounded-xl border px-3 py-2.5 text-left transition-all duration-200 disabled:cursor-not-allowed disabled:opacity-40 ${
        active
          ? "border-accent bg-accent text-ink"
          : "border-white/25 bg-white/[0.05] hover:border-white/45 hover:bg-white/10"
      }`}
    >
      {children}
    </button>
  );
}

function SlideCard({
  index,
  ratio,
  selected,
  busy,
  disabled,
  getThumb,
  onToggle,
}: {
  index: number;
  ratio: number;
  selected: boolean;
  busy: boolean;
  disabled?: boolean;
  getThumb: (i: number) => Promise<string>;
  onToggle: (i: number) => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  const [thumb, setThumb] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          setVisible(true);
          io.disconnect();
        }
      },
      { rootMargin: "600px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || thumb || failed) return;
    let alive = true;
    getThumb(index)
      .then((url) => alive && setThumb(url))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [visible, thumb, failed, index, getThumb]);

  return (
    <button
      ref={ref}
      disabled={disabled}
      onClick={() => onToggle(index)}
      aria-pressed={selected}
      aria-label={`Slide ${index + 1}`}
      style={{ aspectRatio: `${ratio}` }}
      className={`group relative overflow-hidden rounded-2xl border-2 bg-cream text-left transition-all duration-200 ${
        selected
          ? "border-accent shadow-[0_18px_40px_-24px_rgba(27,24,19,0.55)]"
          : "border-line opacity-70 hover:opacity-100"
      }`}
    >
      <div className="checker absolute inset-0 grid place-items-center">
        {thumb ? (
          <img src={thumb} alt="" className="size-full object-contain" />
        ) : failed ? (
          <span className="px-3 text-center font-mono text-[9.5px] tracking-[0.16em] text-stone">
            CANNOT PREVIEW
          </span>
        ) : visible ? (
          <Loader2 size={18} className="animate-spin text-stone" />
        ) : (
          <span className="font-mono text-[10px] tracking-[0.2em] text-stone">{index + 1}</span>
        )}
      </div>

      <span className="absolute left-2 top-2 rounded-md bg-ink/80 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-paper">
        {String(index + 1).padStart(2, "0")}
      </span>

      <span
        className={`absolute right-2 top-2 grid size-6 place-items-center rounded-full border transition-all ${
          selected
            ? "border-accent bg-accent text-cream"
            : "border-line bg-cream/90 text-transparent group-hover:border-ink/40"
        }`}
      >
        <Check size={13} strokeWidth={3} />
      </span>

      {busy && (
        <span className="absolute inset-0 grid place-items-center bg-cream/70">
          <Loader2 size={20} className="animate-spin text-accent" />
        </span>
      )}
    </button>
  );
}
