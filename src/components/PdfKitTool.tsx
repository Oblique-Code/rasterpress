import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Combine,
  Download,
  FileText,
  Grid3x3,
  Package,
  Plus,
  Scissors,
  Stamp,
  Trash2,
  Zap,
} from "lucide-react";
import { downloadBlob, formatBytes, loadPdf, renderThumbnail, friendlyPdfError, type PDFDocument } from "../lib/pdf";
import {
  compressPdf,
  editPdf,
  mergePdfs,
  parsePageRanges,
  pdfBaseName,
  pdfjsRasterizer,
  readKitPdf,
  splitGroups,
  splitPdf,
  stampPdf,
  zipPdfs,
  type KitPdf,
  type StampPosition,
} from "../lib/pdftools";
import {
  Dropzone,
  ErrorBox,
  GhostButton,
  Group,
  MediaCard,
  Note,
  Option,
  OptionRow,
  PrimaryButton,
  ProgressStrip,
  SettingsPanel,
  Slider,
  StatRow,
  TextField,
} from "./toolUI";

type Op = "merge" | "split" | "pages" | "stamp" | "compress";

const OPS: Array<{ id: Op; label: string; tag: string; blurb: string; icon: React.ReactNode; needs?: "many" }> = [
  { id: "merge", label: "Merge", tag: "N → 1 PDF", blurb: "Combine PDFs into one document, in the order you set.", icon: <Combine size={13} /> },
  { id: "split", label: "Split / Extract", tag: "1 → N PDF", blurb: "Pull page ranges out into their own files.", icon: <Scissors size={13} /> },
  { id: "pages", label: "Rotate & Trim", tag: "PAGES", blurb: "Rotate, delete or re-order individual pages.", icon: <Grid3x3 size={13} /> },
  { id: "stamp", label: "Numbers / Mark", tag: "OVERLAY", blurb: "Add page numbers or a text watermark.", icon: <Stamp size={13} /> },
  { id: "compress", label: "Compress", tag: "RASTERISE", blurb: "Flatten pages to JPEG to shrink scans and slide exports.", icon: <Zap size={13} /> },
];

const POSITIONS: StampPosition[] = ["bottom-center", "bottom-right", "bottom-left", "top-center", "top-right", "top-left"];

const ACCEPT = "application/pdf,.pdf";

export default function PdfKitTool({
  files: incoming,
  onFiles,
  onClose,
}: {
  files: File[];
  onFiles: (files: File[]) => void;
  onClose?: () => void;
}) {
  const [pdfs, setPdfs] = useState<KitPdf[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [result, setResult] = useState<{ kind: "one"; blob: Blob; name: string; note: string } | { kind: "many"; items: { name: string; bytes: Uint8Array }[]; note: string } | null>(null);

  const [op, setOp] = useState<Op>("merge");

  // split / extract
  const [ranges, setRanges] = useState("1-");
  const [splitMode, setSplitMode] = useState<"extract" | "split">("extract");

  // pages
  const [turns, setTurns] = useState<Record<number, number>>({});
  const [keep, setKeep] = useState<Set<number>>(new Set());

  // stamp
  const [stampKind, setStampKind] = useState<"numbers" | "watermark">("numbers");
  const [markText, setMarkText] = useState("DRAFT");
  const [markSize, setMarkSize] = useState(11);
  const [markMargin, setMarkMargin] = useState(24);
  const [markPosition, setMarkPosition] = useState<StampPosition>("bottom-center");
  const [markOpacity, setMarkOpacity] = useState(0.65);
  const [markStart, setMarkStart] = useState(1);
  const [markSkip, setMarkSkip] = useState(0);

  // compress
  const [scale, setScale] = useState(1.5);
  const [quality, setQuality] = useState(0.72);

  const docsRef = useRef(new Map<string, PDFDocument>());
  const inputRef = useRef<HTMLInputElement>(null);
  const loadedFrom = useRef<Set<File>>(new Set());
  const fileById = useRef(new Map<string, File>());
  const report = useRef(onFiles);
  report.current = onFiles;

  const active = pdfs[0] ?? null;

  /* -------------------------------------------------------------- intake */

  const load = useCallback(async (batch: File[]) => {
    const wanted = batch.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
    if (!wanted.length) {
      if (batch.length) setError("Those are not PDFs — drop .pdf files to work on them.");
      return;
    }
    const skipped = batch.length - wanted.length;
    const fresh: KitPdf[] = [];
    for (const file of wanted) {
      try {
        const doc = await readKitPdf(file, `pdf-${file.name}-${file.size}-${fresh.length}`);
        fresh.push(doc);
        fileById.current.set(doc.id, file);
      } catch (err) {
        setError(friendlyPdfError(err));
      }
    }
    if (!fresh.length) return;
    setError(skipped ? `${skipped} non-PDF file(s) were skipped.` : null);
    setResult(null);
    setPdfs((prev) => [...prev, ...fresh]);
  }, []);

  // keep the app shell in step with the stack, however it changed
  useEffect(() => {
    report.current(pdfs.map((p) => fileById.current.get(p.id)).filter((f): f is File => !!f));
  }, [pdfs]);

  useEffect(() => {
    const fresh = incoming.filter((f) => !loadedFrom.current.has(f));
    fresh.forEach((f) => loadedFrom.current.add(f));
    if (fresh.length) void load(fresh);
  }, [incoming, load]);

  // reset the page editor whenever the working document changes
  useEffect(() => {
    if (!active) return;
    setKeep(new Set(Array.from({ length: active.pages }, (_, i) => i + 1)));
    setTurns({});
    setRanges(`1-${active.pages}`);
  }, [active?.id, active?.pages]); // eslint-disable-line react-hooks/exhaustive-deps

  const getThumb = useCallback(
    async (docId: string, page: number) => {
      const pdf = pdfs.find((p) => p.id === docId);
      if (!pdf) throw new Error("gone");
      let doc = docsRef.current.get(docId);
      if (!doc) {
        doc = await loadPdf(pdf.bytes.slice().buffer as ArrayBuffer);
        docsRef.current.set(docId, doc);
      }
      return renderThumbnail(doc, page, 420);
    },
    [pdfs],
  );

  /* ------------------------------------------------------------ actions */

  const run = useCallback(async () => {
    if (!pdfs.length || busy) return;
    setBusy(true);
    setResult(null);
    try {
      if (op === "merge") {
        if (pdfs.length < 2) throw new Error("Merge needs at least two PDFs — add another file.");
        setProgress({ done: 0, total: pdfs.length });
        const bytes = await mergePdfs(pdfs, { order: pdfs.map((p) => p.id) });
        const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/pdf" });
        setResult({ kind: "one", blob, name: "merged.pdf", note: `${pdfs.length} documents · ${formatBytes(bytes.length)}` });
        setProgress({ done: pdfs.length, total: pdfs.length });
      } else if (op === "split") {
        if (!active) return;
        const groups = splitRanges(ranges, active.pages);
        if (!groups.length) throw new Error("No pages matched that range.");
        if (splitMode === "extract") {
          const keepAll = groups.flat();
          const bytes = await editPdf(active, { keep: keepAll });
          const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/pdf" });
          setResult({ kind: "one", blob, name: `${pdfBaseName(active.name)}-extract.pdf`, note: `${keepAll.length} pages extracted` });
        } else {
          const parts = await splitPdf(active, groups, pdfBaseName(active.name));
          setResult({ kind: "many", items: parts, note: `${parts.length} documents · ${formatBytes(parts.reduce((a, p) => a + p.bytes.length, 0))}` });
        }
      } else if (op === "pages") {
        if (!active) return;
        const list = Array.from(keep).sort((a, b) => a - b);
        if (!list.length) throw new Error("Every page is deselected — keep at least one.");
        const bytes = await editPdf(active, { keep: list, turn: turns });
        const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/pdf" });
        setResult({ kind: "one", blob, name: `${pdfBaseName(active.name)}-edited.pdf`, note: `${list.length} of ${active.pages} pages` });
      } else if (op === "stamp") {
        if (!active) return;
        const bytes = await stampPdf(active, {
          text: stampKind === "numbers" ? "{PAGE} / {TOTAL}" : markText,
          size: markSize,
          marginPt: markMargin,
          position: markPosition,
          color: stampKind === "numbers" ? [0.11, 0.09, 0.07] : [1, 0.29, 0.11],
          opacity: stampKind === "numbers" ? 1 : markOpacity,
          startAt: markStart,
          skipFirst: markSkip,
        });
        const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: "application/pdf" });
        setResult({
          kind: "one",
          blob,
          name: `${pdfBaseName(active.name)}-${stampKind === "numbers" ? "numbered" : "watermarked"}.pdf`,
          note: `${active.pages} pages stamped`,
        });
      } else {
        if (!active) return;
        const doc = docsRef.current.get(active.id) ?? (await loadPdf(active.bytes.slice().buffer as ArrayBuffer));
        docsRef.current.set(active.id, doc);
        const raster = await compressPdf(
          active.bytes,
          { scale, quality, keepPageSize: true },
          pdfjsRasterizer(doc, scale, quality),
          (done, total) => setProgress({ done, total }),
        );
        const blob = new Blob([raster.bytes.slice().buffer as ArrayBuffer], { type: "application/pdf" });
        const pct = Math.round((1 - raster.after / Math.max(1, raster.before)) * 100);
        setResult({
          kind: "one",
          blob,
          name: `${pdfBaseName(active.name)}-compressed.pdf`,
          note: `${formatBytes(raster.before)} → ${formatBytes(raster.after)} · ${pct >= 0 ? `${pct}% SMALLER` : "no gain — text-only PDF"}`,
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "That operation failed.");
    } finally {
      setBusy(false);
    }
  }, [pdfs, busy, op, active, ranges, splitMode, keep, turns, stampKind, markText, markSize, markMargin, markPosition, markOpacity, markStart, markSkip, scale, quality]);

  const save = async () => {
    if (!result) return;
    if (result.kind === "one") downloadBlob(result.blob, result.name);
    else downloadBlob(await zipPdfs(result.items), `${pdfBaseName(active?.name ?? "pdf")}-parts.zip`);
  };

  const reset = () => {
    docsRef.current.forEach((d) => {
      try {
        d.destroy();
      } catch {
        /* ignore */
      }
    });
    docsRef.current = new Map();
    loadedFrom.current = new Set();
    fileById.current = new Map();
    setPdfs([]);
    setResult(null);
    setError(null);
    onFiles([]);
  };

  /* ------------------------------------------------------------ landing */

  const totalSize = useMemo(() => pdfs.reduce((a, p) => a + p.size, 0), [pdfs]);

  if (!pdfs.length) {
    return (
      <section className="mx-auto max-w-3xl px-4 pb-24 pt-28 sm:px-6 sm:pt-32" data-tool="pdfkit">
        <div className="flex items-start gap-4">
          <div className="grid size-11 shrink-0 place-items-center rounded-2xl bg-ink text-paper">
            <Grid3x3 size={19} />
          </div>
          <div>
            <h1 className="font-sans text-3xl font-bold tracking-[-0.02em] sm:text-4xl">
              PDF <span className="font-display font-medium italic text-accent">workbench</span>
            </h1>
            <p className="mt-1 font-mono text-[10.5px] tracking-[0.22em] text-stone">
              MERGE · SPLIT · ROTATE · NUMBER · WATERMARK · COMPRESS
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
          <div className="mt-6">
            <ErrorBox message={error} onDismiss={() => setError(null)} />
          </div>
        )}

        <div className="my-9">
          <Dropzone
            onFiles={(f) => void load(f)}
            accept={ACCEPT}
            multiple
            title="Drop one or more PDFs"
            hint="EVERYTHING STAYS IN THIS TAB · NO UPLOAD"
            note="Merge a stack of PDFs into one, pull chapters out, rotate or delete pages, stamp page numbers or a watermark, and shrink a scanned document by flattening its pages."
            icon={<FileText size={24} />}
          />
        </div>

        <div className="grid gap-2 text-[13px] leading-relaxed text-ink2 sm:grid-cols-2">
          {OPS.map((o) => (
            <Note key={o.id}>
              <span className="font-semibold text-ink">{o.label}</span> — {o.blurb}
            </Note>
          ))}
        </div>
      </section>
    );
  }

  /* ---------------------------------------------------------- workspace */

  return (
    <section className="mx-auto max-w-7xl px-4 pb-52 pt-24 sm:px-6 sm:pt-28" data-tool="pdfkit">
      <div className="mb-6 flex flex-wrap items-start gap-4">
        <div className="grid size-11 shrink-0 place-items-center rounded-2xl bg-ink text-paper">
          <Grid3x3 size={19} />
        </div>
        <div>
          <h1 className="font-sans text-2xl font-bold tracking-[-0.02em] sm:text-3xl">
            {OPS.find((o) => o.id === op)?.label}{" "}
            <span className="font-display font-medium italic text-accent">
              {op === "merge" ? "documents" : "your PDF"}
            </span>
          </h1>
          <StatRow
            items={[
              ["FILES", String(pdfs.length)],
              ["PAGES", String(pdfs.reduce((a, p) => a + p.pages, 0))],
              ["SIZE", formatBytes(totalSize)],
            ]}
          />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={() => inputRef.current?.click()}
            className="flex items-center gap-2 rounded-full border border-line bg-cream px-3.5 py-2 font-mono text-[10px] tracking-[0.16em] text-ink2 transition-colors hover:border-ink/40 hover:text-ink"
          >
            <Plus size={13} /> ADD PDF
          </button>
          <button
            onClick={reset}
            disabled={busy}
            className="flex items-center gap-2 rounded-full border border-line bg-cream px-3.5 py-2 font-mono text-[10px] tracking-[0.16em] text-ink2 transition-colors hover:border-ink/40 hover:text-ink disabled:opacity-40"
          >
            <ArrowLeft size={13} /> NEW JOB
          </button>
        </div>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => {
            void load(Array.from(e.target.files ?? []));
            e.target.value = "";
          }}
        />
      </div>

      {/* operation picker */}
      <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {OPS.map((o) => (
          <button
            key={o.id}
            onClick={() => {
              setOp(o.id);
              setResult(null);
            }}
            disabled={busy}
            className={`rounded-2xl border p-3 text-left transition-all duration-200 disabled:opacity-50 ${
              op === o.id ? "border-accent bg-accent/[0.07]" : "border-line bg-cream hover:border-ink/35"
            }`}
          >
            <span className="flex items-center gap-2 text-sm font-semibold tracking-tight">
              <span className={op === o.id ? "text-accent" : "text-stone"}>{o.icon}</span>
              {o.label}
            </span>
            <span className="mt-1 block font-mono text-[9.5px] tracking-[0.16em] text-stone">{o.tag}</span>
          </button>
        ))}
      </div>

      {error && (
        <div className="mb-6">
          <ErrorBox message={error} onDismiss={() => setError(null)} />
        </div>
      )}

      <div className="grid gap-8 lg:grid-cols-[320px_minmax(0,1fr)]">
        <SettingsPanel label="JOB SETTINGS">
          {op === "merge" && (
            <Group label="DOCUMENT ORDER">
              <ul className="space-y-2">
                {pdfs.map((p, i) => (
                  <li key={p.id} className="flex items-center gap-2 rounded-xl border border-white/20 bg-white/[0.05] px-3 py-2">
                    <span className="font-mono text-[10px] tabular-nums text-accent">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate text-[12.5px]">{p.name}</span>
                    <span className="font-mono text-[9.5px] text-paper/60">{p.pages} PP</span>
                    <button
                      title="Move earlier"
                      onClick={() =>
                        setPdfs((prev) => {
                          const next = [...prev];
                          if (i === 0) return next;
                          [next[i - 1], next[i]] = [next[i], next[i - 1]];
                          return next;
                        })
                      }
                      className="text-paper/70 hover:text-paper"
                    >
                      ↑
                    </button>
                    <button
                      title="Move later"
                      onClick={() =>
                        setPdfs((prev) => {
                          const next = [...prev];
                          if (i === next.length - 1) return next;
                          [next[i + 1], next[i]] = [next[i], next[i + 1]];
                          return next;
                        })
                      }
                      className="text-paper/70 hover:text-paper"
                    >
                      ↓
                    </button>
                    <button
                      title="Remove"
                      onClick={() => setPdfs((prev) => prev.filter((x) => x.id !== p.id))}
                      className="text-paper/70 hover:text-accent"
                    >
                      <Trash2 size={12} />
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-3 font-mono text-[9.5px] leading-relaxed tracking-[0.1em] text-paper/55">
                {pdfs.length < 2 ? "ADD A SECOND PDF TO MERGE" : `${pdfs.length} DOCUMENTS WILL BE COPIED IN THIS ORDER`}
              </p>
            </Group>
          )}

          {op === "split" && (
            <>
              <Group label="PAGES">
                <div className="rounded-2xl border border-white/20 bg-white/[0.05] px-3.5 py-3">
                  <input
                    value={ranges}
                    onChange={(e) => setRanges(e.target.value)}
                    placeholder="1-3, 5, 8-"
                    className="w-full bg-transparent font-mono text-[12.5px] text-paper outline-none placeholder:text-paper/40"
                    aria-label="Page ranges"
                  />
                  <p className="mt-2 font-mono text-[9.5px] tracking-[0.12em] text-paper/55">
                    {splitRanges(ranges, active?.pages ?? 0).flat().length} MATCHED OF {active?.pages ?? 0}
                  </p>
                </div>
              </Group>
              <Group label="RESULT">
                <OptionRow cols={2}>
                  <Option active={splitMode === "extract"} onClick={() => setSplitMode("extract")} title="All matched pages in one new PDF">
                    <span className="text-[12.5px] font-semibold">ONE PDF</span>
                  </Option>
                  <Option active={splitMode === "split"} onClick={() => setSplitMode("split")} title="A separate PDF per range, zipped">
                    <span className="text-[12.5px] font-semibold">SEPARATE FILES</span>
                  </Option>
                </OptionRow>
              </Group>
            </>
          )}

          {op === "pages" && active && (
            <Group label="PAGES">
              <p className="font-mono text-[9.5px] leading-relaxed tracking-[0.12em] text-paper/60">
                {keep.size} OF {active.pages} KEPT · {Object.keys(turns).length} ROTATED — USE THE CONTROLS ON EACH PAGE
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                {[90, 180, 270].map((deg) => (
                  <button
                    key={deg}
                    onClick={() => setTurns(Object.fromEntries(Array.from(keep).map((n) => [n, deg])))}
                    className="rounded-lg border border-white/25 bg-white/[0.05] px-2.5 py-1.5 font-mono text-[10px] tracking-[0.12em] text-paper hover:border-white/50"
                  >
                    ALL ↻{deg}°
                  </button>
                ))}
                <button
                  onClick={() => setKeep(new Set(Array.from({ length: active.pages }, (_, i) => i + 1)))}
                  className="rounded-lg border border-white/25 bg-white/[0.05] px-2.5 py-1.5 font-mono text-[10px] tracking-[0.12em] text-paper hover:border-white/50"
                >
                  KEEP ALL
                </button>
              </div>
            </Group>
          )}

          {op === "stamp" && (
            <>
              <Group label="OVERLAY">
                <OptionRow cols={2}>
                  <Option active={stampKind === "numbers"} onClick={() => setStampKind("numbers")} title="1 / 12 style page numbers">
                    <span className="text-[12.5px] font-semibold">PAGE NUMBERS</span>
                  </Option>
                  <Option active={stampKind === "watermark"} onClick={() => setStampKind("watermark")}>
                    <span className="text-[12.5px] font-semibold">WATERMARK</span>
                  </Option>
                </OptionRow>
              </Group>
              {stampKind === "watermark" && (
                <Group label="TEXT">
                  <TextField label="MARK" value={markText} onChange={setMarkText} placeholder="DRAFT" />
                  <div className="mt-3">
                    <Slider label="OPACITY" value={Math.round(markOpacity * 100)} min={5} max={100} step={5} suffix="%" onChange={(v) => setMarkOpacity(v / 100)} />
                  </div>
                </Group>
              )}
              <Group label="PLACEMENT">
                <OptionRow cols={3}>
                  {POSITIONS.map((pos) => (
                    <Option key={pos} active={markPosition === pos} onClick={() => setMarkPosition(pos)} title={pos}>
                      <span className="block truncate font-mono text-[10px] tracking-[0.1em] uppercase">{pos.replace("-", " ")}</span>
                    </Option>
                  ))}
                </OptionRow>
                <div className="mt-3 space-y-3">
                  <Slider label="TEXT SIZE" value={markSize} min={7} max={72} step={1} suffix=" pt" onChange={setMarkSize} />
                  <Slider label="MARGIN" value={markMargin} min={8} max={72} step={2} suffix=" pt" onChange={setMarkMargin} />
                  {stampKind === "numbers" && (
                    <>
                      <Slider label="FIRST PAGE NUMBER" value={markStart} min={0} max={20} step={1} onChange={setMarkStart} />
                      <Slider label="SKIP FIRST PAGES" value={markSkip} min={0} max={10} step={1} onChange={setMarkSkip} />
                    </>
                  )}
                </div>
              </Group>
              <Note>Standard 14 fonts only — marks are drawn in Helvetica, so non-Latin characters are dropped.</Note>
            </>
          )}

          {op === "compress" && (
            <>
              <Group label="RASTER QUALITY">
                <div className="space-y-3">
                  <Slider
                    label="RESOLUTION"
                    value={Math.round(scale * 72)}
                    min={72}
                    max={288}
                    step={12}
                    suffix=" DPI"
                    onChange={(v) => setScale(v / 72)}
                  />
                  <Slider label="JPEG QUALITY" value={Math.round(quality * 100)} min={35} max={95} step={1} suffix="%" onChange={(v) => setQuality(v / 100)} />
                </div>
              </Group>
              <Note tone="warn">Compressing turns every page into a picture: text stops being selectable or searchable.</Note>
              <Note>Works best on scans, faxes and slide exports. A text-only PDF may end up bigger.</Note>
            </>
          )}
        </SettingsPanel>

        <div>
          {op === "merge" ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
              {pdfs.flatMap((p) =>
                Array.from({ length: Math.min(p.pages, 12) }, (_, i) => (
                  <MediaCard
                    key={`${p.id}-${i}`}
                    index={i}
                    label={`${p.name} page ${i + 1}`}
                    selected
                    ratio={0.75}
                    badge={`${p.name.slice(0, 12)}${p.name.length > 12 ? "…" : ""}`}
                    getThumb={() => getThumb(p.id, i + 1)}
                  />
                )),
              )}
            </div>
          ) : active ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
              {Array.from({ length: active.pages }, (_, i) => i + 1).map((n) => (
                <MediaCard
                  key={`${active.id}-${n}`}
                  index={n - 1}
                  label={`Page ${n}`}
                  selected={op === "pages" ? keep.has(n) : splitRanges(ranges, active.pages).flat().includes(n)}
                  ratio={0.75}
                  badge={turns[n] ? `↻${turns[n]}°` : undefined}
                  getThumb={() => getThumb(active.id, n)}
                  onToggle={
                    op === "pages"
                      ? () =>
                          setKeep((prev) => {
                            const next = new Set(prev);
                            if (next.has(n)) next.delete(n);
                            else next.add(n);
                            return next;
                          })
                      : undefined
                  }
                  actions={
                    op === "pages"
                      ? [
                          {
                            label: "Rotate 90°",
                            icon: <RotateIcon />,
                            onClick: () => setTurns((prev) => ({ ...prev, [n]: (((prev[n] ?? 0) + 90) % 360) as number })),
                          },
                        ]
                      : []
                  }
                />
              ))}
            </div>
          ) : null}

          <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-paper/95 backdrop-blur-md">
            <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
              {busy ? (
                <ProgressStrip done={progress.done} total={progress.total || 1} label="WORKING" />
              ) : (
                <div className="font-mono text-[10.5px] tracking-[0.14em] text-stone">
                  {result ? (
                    <span className="text-accent">{result.note.toUpperCase()}</span>
                  ) : (
                    OPS.find((o) => o.id === op)?.blurb
                  )}
                </div>
              )}
              <div className="flex items-center gap-2">
                {result && (
                  <GhostButton onClick={() => void save()}>
                    <Download size={15} className="text-accent" />
                    {result.kind === "many" ? (
                      <>
                        <Package size={15} className="sr-only" /> DOWNLOAD ZIP
                      </>
                    ) : (
                      "DOWNLOAD PDF"
                    )}
                  </GhostButton>
                )}
                <PrimaryButton onClick={() => void run()} busy={busy}>
                  {busy ? "Working…" : `${op === "compress" ? "Compress" : op === "stamp" ? "Apply" : op === "merge" ? "Merge" : op === "split" ? "Split" : "Apply"} (${active?.pages ?? pdfs.length})`}
                </PrimaryButton>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

/* ----------------------------------------------------------------- bits */

function splitRanges(spec: string, total: number): number[][] {
  if (!total) return [];
  const trimmed = spec.trim();
  if (!trimmed || /^\d+\s*-\s*$/.test(trimmed) || trimmed === "all") return [[...Array.from({ length: total }, (_, i) => i + 1)]];
  if (trimmed.includes(",")) return splitGroups(trimmed, total);
  const flat = parsePageRanges(trimmed, total);
  // group consecutive numbers so "2,3,4" becomes one document
  const groups: number[][] = [];
  for (const n of flat) {
    const last = groups[groups.length - 1];
    if (last && last[last.length - 1] === n - 1) last.push(n);
    else groups.push([n]);
  }
  return groups;
}

function RotateIcon() {
  return <span className="text-[11px] leading-none">↻</span>;
}
