import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  Images,
  Package,
  Plus,
  RotateCw,
  Trash2,
} from "lucide-react";
import { downloadBlob, formatBytes } from "../lib/pdf";
import { PAGE_PRESETS, type PageKey } from "../lib/pages";
import { canEncode, type RasterFormat } from "../lib/raster";
import {
  convertImage,
  imageBaseName,
  imagePreview,
  imagesToPdf,
  pageFor,
  readImageFile,
  zipImages,
  type Converted,
  type ImgSource,
} from "../lib/imgpdf";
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
} from "./toolUI";

type Phase = "picking" | "ready" | "working" | "done";
type Mode = "pdf" | "images";

const PAGE_ORDER: PageKey[] = ["match", "a4", "a4-landscape", "letter", "letter-landscape", "legal"];

const FORMATS: Array<{ id: RasterFormat; label: string; blurb: string }> = [
  { id: "jpeg", label: "JPG", blurb: "Smallest files — photos, scans and screenshots to share." },
  { id: "png", label: "PNG", blurb: "Lossless and keeps transparency. Biggest files." },
  { id: "webp", label: "WEBP", blurb: "Modern compression — typically 25-35% smaller than JPG." },
];

const ACCEPT = "image/*,.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.heic,.heif,.tif,.tiff";

let seq = 0;

export default function ImagesTool({
  files: incoming,
  onFiles,
  onClose,
}: {
  files: File[];
  onFiles: (files: File[]) => void;
  onClose?: () => void;
}) {
  const [sources, setSources] = useState<ImgSource[]>([]);
  const [phase, setPhase] = useState<Phase>("picking");
  const [error, setError] = useState<string | null>(null);

  const [mode, setMode] = useState<Mode>("pdf");
  const [format, setFormat] = useState<RasterFormat>("jpeg");
  const [quality, setQuality] = useState(0.86);
  const [maxSide, setMaxSide] = useState(2600);
  const [pageSize, setPageSize] = useState<PageKey>("match");
  const [orientation, setOrientation] = useState<"auto" | "portrait" | "landscape">("auto");
  const [marginPt, setMarginPt] = useState(24);
  const [fit, setFit] = useState<"contain" | "cover">("contain");

  const [pdf, setPdf] = useState<{ blob: Blob; pages: number; passthrough: number } | null>(null);
  const [out, setOut] = useState<Converted[]>([]);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [zipping, setZipping] = useState(false);

  const webpOk = useMemo(() => canEncode("webp"), []);
  const previews = useRef(new Map<string, Promise<string>>());
  const inputRef = useRef<HTMLInputElement>(null);
  const loadedFrom = useRef<Set<File>>(new Set());
  const fileById = useRef(new Map<string, File>());
  const report = useRef(onFiles);
  report.current = onFiles;

  /* -------------------------------------------------------------- intake */

  const load = useCallback(async (batch: File[]) => {
    const images = batch.filter(
      (f) => /^image\//i.test(f.type) || /\.(png|jpe?g|webp|gif|bmp|avif|heic|heif|tiff?)$/i.test(f.name),
    );
    const skipped = batch.length - images.length;
    if (!images.length) {
      setError(batch.length ? "None of those files are images — drop PNG, JPG, WebP, GIF, BMP, AVIF or HEIC." : "");
      return;
    }
    setError(skipped ? `${skipped} non-image file(s) were skipped.` : null);
    setPhase("ready");

    const read: ImgSource[] = [];
    const broken: string[] = [];
    for (const file of images) {
      try {
        const src = await readImageFile(file, `img-${++seq}`);
        if (src) {
          read.push(src);
          fileById.current.set(src.id, file);
        }
        else broken.push(file.name);
      } catch {
        broken.push(file.name);
      }
    }
    if (broken.length) setError(`Could not decode: ${broken.join(", ")} — this browser cannot read that format.`);
    setSources((prev) => [...prev, ...read]);
  }, []);

  // keep the app shell in step with the batch, however it changed
  useEffect(() => {
    report.current(sources.map((s) => fileById.current.get(s.id)).filter((f): f is File => !!f));
  }, [sources]);

  // files handed over by the app shell (drop / picker / routed by magic bytes)
  useEffect(() => {
    const fresh = incoming.filter((f) => !loadedFrom.current.has(f));
    fresh.forEach((f) => loadedFrom.current.add(f));
    if (fresh.length) void load(fresh);
  }, [incoming, load]);

  const getPreview = useCallback((img: ImgSource) => {
    const key = `${img.id}:${img.turn}`;
    const hit = previews.current.get(key);
    if (hit) return hit;
    const p = imagePreview(img, 520);
    previews.current.set(key, p);
    p.catch(() => previews.current.delete(key));
    return p;
  }, []);

  const turn = (id: string) =>
    setSources((prev) =>
      prev.map((s) => (s.id === id ? { ...s, turn: (((s.turn + 90) % 360) as ImgSource["turn"]) } : s)),
    );

  const remove = (id: string) => setSources((prev) => prev.filter((s) => s.id !== id));

  const move = (id: string, dir: -1 | 1) =>
    setSources((prev) => {
      const i = prev.findIndex((s) => s.id === id);
      const j = i + dir;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  /* ------------------------------------------------------------ convert */

  const run = useCallback(async () => {
    if (!sources.length || phase === "working") return;
    setPhase("working");
    setPdf(null);
    setOut([]);
    setProgress({ done: 0, total: sources.length });
    try {
      if (mode === "pdf") {
        const made = await imagesToPdf(
          sources,
          {
            pageSize,
            orientation,
            marginPt: pageSize === "match" ? 0 : marginPt,
            fit,
            format: format === "webp" ? "jpeg" : (format as "jpeg" | "png"),
            quality,
            maxSide,
          },
          (done, total) => setProgress({ done, total }),
        );
        setPdf({ blob: made.blob, pages: made.pages, passthrough: made.passthrough });
      } else {
        const made: Converted[] = [];
        for (let i = 0; i < sources.length; i++) {
          made.push(await convertImage(sources[i], { format, quality, maxSide }));
          setProgress({ done: i + 1, total: sources.length });
        }
        // de-duplicate names coming from a camera roll
        const used = new Map<string, number>();
        setOut(
          made.map((m) => {
            const n = (used.get(m.name) ?? 0) + 1;
            used.set(m.name, n);
            return n === 1 ? m : { ...m, name: m.name.replace(/(\.[a-z0-9]+)$/i, `-${n}$1`) };
          }),
        );
      }
      setPhase("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong while pressing those images.");
      setPhase("ready");
    }
  }, [sources, phase, mode, pageSize, orientation, marginPt, fit, format, quality, maxSide]);

  const stem = imageBaseName(sources[0]?.name ?? "images");

  const savePdf = () => pdf && downloadBlob(pdf.blob, `${stem}.pdf`);

  const saveZip = async () => {
    if (!out.length || zipping) return;
    setZipping(true);
    try {
      downloadBlob(await zipImages(out.map((o) => ({ name: o.name, bytes: o.bytes }))), `${stem}-${format}.zip`);
    } finally {
      setZipping(false);
    }
  };

  const reset = () => {
    previews.current = new Map();
    loadedFrom.current = new Set();
    fileById.current = new Map();
    setSources([]);
    setPdf(null);
    setOut([]);
    setError(null);
    setPhase("picking");
    onFiles([]);
  };

  /* ------------------------------------------------------------ landing */

  const first = sources[0];
  const pageNote = useMemo(() => {
    if (!first) return null;
    if (mode === "images") return `${maxSide} px long edge`;
    const page = pageFor(first, {
      pageSize,
      orientation,
      marginPt: pageSize === "match" ? 0 : marginPt,
      fit,
      format: "jpeg",
      quality,
      maxSide,
    });
    return `${(page.w / 72).toFixed(1)} × ${(page.h / 72).toFixed(1)} in`;
  }, [first, mode, pageSize, orientation, marginPt, fit, quality, maxSide]);

  if (!sources.length) {
    return (
      <section className="mx-auto max-w-3xl px-4 pb-24 pt-28 sm:px-6 sm:pt-32" data-tool="images">
        <div className="flex items-start gap-4">
          <div className="grid size-11 shrink-0 place-items-center rounded-2xl bg-ink text-paper">
            <Images size={19} />
          </div>
          <div>
            <h1 className="font-sans text-3xl font-bold tracking-[-0.02em] sm:text-4xl">
              Image <span className="font-display font-medium italic text-accent">to</span> PDF
            </h1>
            <p className="mt-1 font-mono text-[10.5px] tracking-[0.22em] text-stone">
              JPG · PNG · WEBP → ONE PDF — OR SMALLER IMAGES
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
            title="Drop your images here"
            hint="PNG · JPG · WEBP · GIF · BMP · AVIF · HEIC · TIFF"
            note="Add as many as you like — they are decoded in this tab and never uploaded. Re-order and rotate them into one PDF, or re-encode the lot as smaller JPG / PNG / WebP files."
            icon={<Images size={24} />}
          />
        </div>

        <div className="grid gap-2 text-[13px] leading-relaxed text-ink2 sm:grid-cols-2">
          <Note>JPEG and PNG pages are embedded byte-for-byte — no re-compression, no lost detail.</Note>
          <Note>One page per image: match the artwork, or fit A4 / US Letter / Legal with margins.</Note>
        </div>
      </section>
    );
  }

  /* ---------------------------------------------------------- workspace */

  const bytesIn = sources.reduce((a, s) => a + s.bytes.length, 0);
  const bytesOut = out.reduce((a, f) => a + f.to, 0);
  const saved = out.length ? Math.round((1 - bytesOut / Math.max(1, bytesIn)) * 100) : 0;

  return (
    <section className="mx-auto max-w-7xl px-4 pb-52 pt-24 sm:px-6 sm:pt-28" data-tool="images">
      <div className="mb-8 flex flex-wrap items-start gap-4">
        <div className="grid size-11 shrink-0 place-items-center rounded-2xl bg-ink text-paper">
          <Images size={19} />
        </div>
        <div>
          <h1 className="font-sans text-2xl font-bold tracking-[-0.02em] sm:text-3xl">
            {mode === "pdf" ? (
              <>
                Images <span className="font-display font-medium italic text-accent">to</span> PDF
              </>
            ) : (
              <>
                Images <span className="font-display font-medium italic text-accent">as</span>{" "}
                {FORMATS.find((f) => f.id === format)?.label}
              </>
            )}
          </h1>
          <StatRow
            items={[
              ["IMAGES", String(sources.length)],
              ["SOURCE", formatBytes(bytesIn)],
              ["PAGE", pageNote ?? "—"],
            ]}
          />
        </div>
        <div className="ml-auto flex items-center gap-2">
          <button
            onClick={() => inputRef.current?.click()}
            className="flex items-center gap-2 rounded-full border border-line bg-cream px-3.5 py-2 font-mono text-[10px] tracking-[0.16em] text-ink2 transition-colors hover:border-ink/40 hover:text-ink"
          >
            <Plus size={13} /> ADD MORE
          </button>
          <button
            onClick={reset}
            disabled={phase === "working"}
            className="flex items-center gap-2 rounded-full border border-line bg-cream px-3.5 py-2 font-mono text-[10px] tracking-[0.16em] text-ink2 transition-colors hover:border-ink/40 hover:text-ink disabled:opacity-40"
          >
            <ArrowLeft size={13} /> NEW BATCH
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

      {error && (
        <div className="mb-6">
          <ErrorBox message={error} onDismiss={() => setError(null)} />
        </div>
      )}

      <div className="grid gap-8 lg:grid-cols-[320px_minmax(0,1fr)]">
        <SettingsPanel label="IMAGE SETTINGS">
          <Group label="OUTPUT">
            <OptionRow cols={2}>
              <Option active={mode === "pdf"} onClick={() => setMode("pdf")} title="One PDF page per image">
                <span className="block text-sm font-semibold">PDF</span>
                <span className="mt-0.5 block font-mono text-[9.5px] tracking-[0.14em] opacity-70">MERGE TO DOC</span>
              </Option>
              <Option active={mode === "images"} onClick={() => setMode("images")} title="Convert the images themselves">
                <span className="block text-sm font-semibold">IMAGES</span>
                <span className="mt-0.5 block font-mono text-[9.5px] tracking-[0.14em] opacity-70">CONVERT / SHRINK</span>
              </Option>
            </OptionRow>
          </Group>

          <Group label="ENCODING">
            <OptionRow cols={3}>
              {FORMATS.map((f) => (
                <Option
                  key={f.id}
                  active={format === f.id}
                  disabled={f.id === "webp" && !webpOk}
                  onClick={() => setFormat(f.id)}
                  title={f.id === "webp" && !webpOk ? "This browser cannot encode WebP" : f.blurb}
                >
                  <span className="block text-[13px] font-semibold">{f.label}</span>
                </Option>
              ))}
            </OptionRow>
            {format !== "png" && (
              <div className="mt-3">
                <Slider
                  label="QUALITY"
                  value={Math.round(quality * 100)}
                  min={40}
                  max={98}
                  step={1}
                  suffix="%"
                  onChange={(v) => setQuality(v / 100)}
                />
              </div>
            )}
            <div className="mt-3">
              <Slider label="LONG EDGE" value={maxSide} min={640} max={4800} step={80} suffix=" px" onChange={setMaxSide} />
              <p className="mt-2 font-mono text-[9.5px] leading-relaxed tracking-[0.1em] text-paper/55">
                LARGER IMAGES ARE DOWNSCALED · 2600 PX ≈ 300 DPI ACROSS A4
              </p>
            </div>
          </Group>

          {mode === "pdf" && (
            <>
              <Group label="PAGE SIZE">
                <OptionRow cols={3}>
                  {PAGE_ORDER.map((key) => (
                    <Option key={key} active={pageSize === key} onClick={() => setPageSize(key)} title={PAGE_PRESETS[key].hint}>
                      <span className="block text-[12.5px] font-semibold">{PAGE_PRESETS[key].label}</span>
                    </Option>
                  ))}
                </OptionRow>
              </Group>

              <Group label="ORIENTATION & FRAMING">
                <OptionRow cols={2}>
                  <Option active={orientation === "auto"} onClick={() => setOrientation("auto")} title="Each page follows its own image">
                    <span className="text-[12.5px] font-semibold">AUTO</span>
                  </Option>
                  <Option active={fit === "contain"} onClick={() => setFit("contain")} title="Whole image visible, letterboxed">
                    <span className="text-[12.5px] font-semibold">FIT</span>
                  </Option>
                  <Option active={orientation === "portrait"} onClick={() => setOrientation("portrait")}>
                    <span className="text-[12.5px] font-semibold">PORTRAIT</span>
                  </Option>
                  <Option active={orientation === "landscape"} onClick={() => setOrientation("landscape")}>
                    <span className="text-[12.5px] font-semibold">LANDSCAPE</span>
                  </Option>
                  <Option active={fit === "cover"} onClick={() => setFit("cover")} title="Fill the page and crop the overflow">
                    <span className="text-[12.5px] font-semibold">FILL / CROP</span>
                  </Option>
                </OptionRow>
              </Group>

              {pageSize !== "match" && (
                <Group label="MARGIN">
                  <Slider label="AROUND EACH PAGE" value={marginPt} min={0} max={72} step={2} suffix=" pt" onChange={setMarginPt} />
                </Group>
              )}
            </>
          )}

          <Note tone={mode === "images" && format === "png" ? "warn" : "info"}>
            {mode === "pdf"
              ? "Unmodified JPEG/PNG pages keep their original bytes — nothing is re-compressed."
              : "Re-encoding always discards some detail. Set quality first, then press."}
          </Note>
        </SettingsPanel>

        <div>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
            {sources.map((s, i) => {
              const swap = s.turn % 180 !== 0;
              const w = (swap ? s.height : s.width) || 4;
              const h = (swap ? s.width : s.height) || 3;
              const made = out[i];
              return (
                <MediaCard
                  key={s.id}
                  index={i}
                  label={s.name}
                  selected
                  ratio={w / h}
                  badge={made ? `${formatBytes(s.bytes.length)} → ${formatBytes(made.to)}` : formatBytes(s.bytes.length)}
                  getThumb={() => getPreview(s)}
                  actions={[
                    { label: "Rotate right", icon: <RotateCw size={13} />, onClick: () => turn(s.id) },
                    { label: "Move earlier", icon: <ChevronLeft size={13} />, onClick: () => move(s.id, -1) },
                    { label: "Move later", icon: <ChevronRight size={13} />, onClick: () => move(s.id, 1) },
                    { label: "Remove", icon: <Trash2 size={13} />, onClick: () => remove(s.id) },
                  ]}
                />
              );
            })}
          </div>

          <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-paper/95 backdrop-blur-md">
            <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
              {phase === "working" ? (
                <ProgressStrip done={progress.done} total={progress.total} label="PRESSING IMAGES" />
              ) : (
                <div className="flex flex-wrap items-center gap-3 font-mono text-[10.5px] tracking-[0.14em] text-stone">
                  <span>
                    <span className="font-semibold text-ink">{sources.length}</span> IMAGES · {formatBytes(bytesIn)}
                  </span>
                  {pdf && (
                    <>
                      <span className="hidden h-3.5 w-px bg-line sm:block" />
                      <span className="text-accent">
                        {pdf.pages} PP · {formatBytes(pdf.blob.size)} · {pdf.passthrough} UNCHANGED
                      </span>
                    </>
                  )}
                  {out.length > 0 && (
                    <>
                      <span className="hidden h-3.5 w-px bg-line sm:block" />
                      <span className={saved >= 0 ? "text-accent" : "text-ember"}>
                        {formatBytes(bytesOut)} · {saved >= 0 ? `${saved}% SMALLER` : `${-saved}% LARGER`}
                      </span>
                    </>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2">
                {pdf && (
                  <GhostButton onClick={savePdf}>
                    <Download size={15} className="text-accent" /> DOWNLOAD PDF
                  </GhostButton>
                )}
                {out.length > 1 && (
                  <GhostButton onClick={() => void saveZip()} disabled={zipping}>
                    <Package size={15} className="text-accent" /> {zipping ? "ZIPPING…" : "ZIP ALL"}
                  </GhostButton>
                )}
                {out.length === 1 && (
                  <GhostButton onClick={() => downloadBlob(out[0].blob, out[0].name)}>
                    <Download size={15} className="text-accent" /> {out[0].name}
                  </GhostButton>
                )}
                <PrimaryButton onClick={() => void run()} busy={phase === "working"}>
                  {phase === "working"
                    ? "Pressing…"
                    : mode === "pdf"
                      ? `Press ${sources.length} to PDF`
                      : `Convert ${sources.length} to ${FORMATS.find((f) => f.id === format)?.label}`}
                </PrimaryButton>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
