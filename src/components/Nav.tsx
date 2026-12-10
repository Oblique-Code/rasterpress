import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  FileImage,
  Grid3x3,
  Images,
  Menu,
  Presentation,
  ShieldCheck,
  X,
  type LucideIcon,
} from "lucide-react";
import { TOOLS, TOOL_ORDER, type Tool } from "../lib/tools";

export type { Tool };

const EASE = [0.22, 1, 0.36, 1] as const;

const ICONS: Record<Tool, LucideIcon> = {
  pdf: FileImage,
  slides: Presentation,
  images: Images,
  pdfkit: Grid3x3,
};

interface NavProps {
  tool: Tool;
  onTool: (t: Tool) => void;
  /** true while a document is open in the workspace */
  busy: boolean;
  onExit: () => void;
}

interface Item {
  id: string;
  label: string;
  href?: string;
  tool?: Tool;
  hint?: string;
}

const TOOL_ITEMS: Item[] = TOOL_ORDER.map((id) => ({
  id,
  tool: id,
  label: TOOLS[id].tab,
  hint: TOOLS[id].blurb,
  href: "#convert",
}));

const ANCHORS: Item[] = [
  { id: "how", label: "How it works", href: "#how" },
  { id: "faq", label: "FAQ", href: "#faq" },
];

export default function Nav({ tool, onTool, busy, onExit }: NavProps) {
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const scrollTo = (href?: string) => {
    const el = href ? document.querySelector(href) : null;
    if (el && typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
      return true;
    }
    return false;
  };

  /** `leave` drops the open document so the picker/landing shows again */
  const goto = (item: Item, leave = false) => {
    setOpen(false);
    const run = () => {
      if (item.tool) onTool(item.tool);
      if (!scrollTo(item.href)) window.scrollTo({ top: 0, behavior: "smooth" });
    };

    // an anchor that only exists on the landing page needs the workspace gone first
    const missing = item.href ? !document.querySelector(item.href) : false;
    if (leave || missing) {
      if (!item.tool) onTool("pdf");
      if (busy) onExit();
      window.setTimeout(run, 90);
      return;
    }
    // plain tool switches keep the other document loaded
    run();
  };

  const activeMeta = TOOLS[tool];
  const StartIcon = ICONS[tool];

  return (
    <header
      className={`fixed inset-x-0 top-0 z-50 border-b transition-colors duration-300 ${
        scrolled ? "border-line bg-paper/90 backdrop-blur-md" : "border-transparent bg-paper/60 backdrop-blur-sm"
      }`}
    >
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
        <button
          onClick={() => goto({ id: "top", label: "" }, true)}
          className="group flex shrink-0 items-center gap-3"
        >
          <div className="grid size-9 rotate-[-4deg] place-items-center rounded-lg bg-ink font-mono text-sm font-bold tracking-tighter text-paper transition-transform duration-300 group-hover:rotate-3 group-hover:bg-accent">
            RP
          </div>
          <div className="text-left leading-none">
            <div className="font-display text-lg font-semibold tracking-tight">Rasterpress</div>
            <div className="mt-0.5 font-mono text-[9.5px] tracking-[0.28em] text-stone">
              PRESS&nbsp;ANY&nbsp;PAGE
            </div>
          </div>
        </button>

        {/* ---------------- desktop tools ---------------- */}
        <nav className="hidden items-center gap-1 xl:flex" aria-label="Converters">
          {TOOL_ITEMS.map((item) => {
            const Icon = ICONS[item.tool as Tool];
            const active = item.tool === tool;
            return (
              <button
                key={item.id}
                onClick={() => goto(item)}
                title={item.hint}
                className={`relative flex items-center gap-2 rounded-full px-3.5 py-2 text-[13px] font-medium tracking-tight transition-colors ${
                  active ? "text-ink" : "text-ink2 hover:text-ink"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="nav-active"
                    transition={{ duration: 0.4, ease: EASE }}
                    className="absolute inset-0 rounded-full border border-line bg-cream"
                  />
                )}
                <Icon size={14} className={active ? "text-accent relative" : "relative text-stone"} />
                <span className="relative">{item.label}</span>
              </button>
            );
          })}
        </nav>

        {/* ---------------- md: one trigger + anchors ---------------- */}
        <div className="hidden items-center gap-1 lg:flex xl:hidden" aria-label="Converters">
          <button
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="flex items-center gap-2 rounded-full border border-line bg-cream px-3.5 py-2 text-[13px] font-medium tracking-tight text-ink"
          >
            <Grid3x3 size={14} className="text-accent" />
            {activeMeta.tab}
            <span className="font-mono text-[10px] text-stone">▾</span>
          </button>
          {ANCHORS.map((item) => (
            <button
              key={item.id}
              onClick={() => goto(item)}
              className="rounded-full px-3 py-2 text-[13px] font-medium tracking-tight text-ink2 transition-colors hover:text-ink"
            >
              {item.label}
            </button>
          ))}
        </div>

        <div className="hidden items-center gap-3 lg:flex">
          <div className="h-4 w-px bg-line" />
          <button
            onClick={() => goto({ id: "start", label: "", tool, href: "#convert" }, true)}
            className="flex items-center gap-2 rounded-full bg-ink px-4 py-2 font-mono text-[10.5px] font-semibold tracking-[0.16em] text-paper transition-transform hover:-translate-y-0.5"
          >
            <StartIcon size={13} className="text-accent" />
            START A PRESS
          </button>
          <span className="flex items-center gap-1.5 rounded-full border border-line bg-cream px-3 py-1.5 font-mono text-[9.5px] tracking-[0.14em] text-ink2">
            <ShieldCheck size={13} className="text-accent" />
            CLIENT-SIDE ONLY
          </span>
        </div>

        {/* ---------------- mobile ---------------- */}
        <button
          onClick={() => setOpen((v) => !v)}
          aria-label={open ? "Close menu" : "Open menu"}
          aria-expanded={open}
          className="grid size-10 place-items-center rounded-xl border border-line bg-cream text-ink lg:hidden"
        >
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={open ? "x" : "menu"}
              initial={{ opacity: 0, rotate: -30 }}
              animate={{ opacity: 1, rotate: 0 }}
              exit={{ opacity: 0, rotate: 30 }}
              transition={{ duration: 0.18 }}
              className="grid place-items-center"
            >
              {open ? <X size={18} /> : <Menu size={18} />}
            </motion.span>
          </AnimatePresence>
        </button>
      </div>

      <AnimatePresence>
        {open && (
          <motion.nav
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.32, ease: EASE }}
            className="overflow-hidden border-t border-line bg-cream lg:hidden"
            aria-label="Mobile"
          >
            <div className="mx-auto flex max-w-7xl flex-col gap-1 px-4 py-3 sm:px-6">
              <p className="px-3.5 pb-1 font-mono text-[9.5px] tracking-[0.22em] text-stone">CONVERTERS</p>
              {TOOL_ITEMS.map((item) => {
                const Icon = ICONS[item.tool as Tool];
                const active = item.tool === tool;
                return (
                  <button
                    key={item.id}
                    onClick={() => goto(item)}
                    className={`flex items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-left transition-colors ${
                      active ? "bg-ink text-paper" : "text-ink2 hover:bg-paper"
                    }`}
                  >
                    <span>
                      <span className="block text-[15px] font-medium tracking-tight">{item.label}</span>
                      <span className={`mt-0.5 block text-[12px] ${active ? "text-paper/70" : "text-stone"}`}>
                        {item.hint}
                      </span>
                    </span>
                    <Icon size={16} className={active ? "text-accent" : "text-stone"} />
                  </button>
                );
              })}
              <span className="my-1 h-px bg-line" />
              {ANCHORS.map((item) => (
                <button
                  key={item.id}
                  onClick={() => goto(item)}
                  className="rounded-xl px-3.5 py-2.5 text-left text-[15px] font-medium tracking-tight text-ink2 transition-colors hover:bg-paper"
                >
                  {item.label}
                </button>
              ))}
              <p className="mt-2 flex items-center gap-2 px-3.5 font-mono text-[9.5px] tracking-[0.16em] text-stone">
                <ShieldCheck size={12} className="text-accent" />
                NOTHING IS EVER UPLOADED
              </p>
            </div>
          </motion.nav>
        )}
      </AnimatePresence>
    </header>
  );
}
