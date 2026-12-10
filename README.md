# Rasterpress

**Four free, unlimited converters that run entirely in your browser — PDF → images, PowerPoint → PDF, images → PDF, and a PDF workbench.**

🌐 **Live:** [rasterpress.vercel.app](https://rasterpress.vercel.app/)

> No uploads. No sign-up. No watermarks. No page limits. **100% private by architecture.**

---

## ✨ The presses

Switch between them in the top navigation, or link straight to one with `?tool=slides`, `?tool=images`, `?tool=pdfkit`.

### 1. PDF → Images (`/`)
- 🖼️ JPG, PNG or WebP output, up to **216 DPI** (1× / 1.5× / 2× / 3×)
- 🎚️ Adjustable compression quality, per-page include/exclude
- 📦 One-click ZIP of every page
- ⚡ ~0.2 s per page, powered by PDF.js + Canvas

### 2. Slides → PDF (`?tool=slides`)
- 📊 Reads **.pptx** (OOXML) *and* legacy **.ppt** (OLE2 / MS-PPT record stream) in the tab
- 📐 One PDF page per slide **at the deck's own physical size** — or fit A4 / Letter with margins
- 🧾 Also exports slides as **JPG / PNG / WebP** (ZIP) or as **Markdown / plain text**
- 🧩 Masters, layouts, theme colours, placeholder inheritance, lists & numbering, autofit, tables, pictures, gradients, custom geometry
- 📣 Anything a browser cannot draw (charts, SmartArt, embedded media) is **reported**, never silently dropped

### 3. Images → PDF (`?tool=images`)
- 🖼️ PNG, JPG, WebP, GIF, BMP, TIFF, AVIF and HEIC inputs
- 🔗 Combine into one PDF: re-order, rotate, fit or crop-to-fill, match the artwork or use A4 / Letter / Legal
- 🚫 JPEG & PNG pages are embedded **byte-for-byte** — no re-compression, no quality loss
- 🔁 Same panel re-encodes a batch as smaller JPG / PNG / WebP and zips it

### 4. PDF Workbench (`?tool=pdfkit`)
- 🔀 **Merge** several PDFs into one, in the order you set
- ✂️ **Split / extract** page ranges (`1-3, 5, 8-`) into one file or many
- 🔄 **Rotate, re-order, delete** individual pages
- 🔢 **Page numbers** and **text watermarks** (position, size, opacity, start value)
- 🗜️ **Compress** by flattening pages to JPEG at the DPI you pick — with an honest before/after read-out

### Free and private, all four
- 🆓 Completely free — no premium tier, no daily quota
- ♾️ Unlimited — no file-size cap, no page limit
- 🔒 Client-side only — files never leave the device; there is no backend to receive them
- 📄 Single-file build — the whole app ships as one self-contained `index.html`

---

## 🛠️ Tech Stack

| Layer | Technology |
|---|---|
| UI Framework | React 19 |
| Language | TypeScript |
| Styling | Tailwind CSS v4 |
| Animations | Framer Motion |
| PDF Engine | PDF.js (`pdfjs-dist`) |
| ZIP Packing | JSZip |
| Build Tool | Vite + `vite-plugin-singlefile` |
| Icons | Lucide React |

---

## 🚀 Getting Started

### Prerequisites

- Node.js 18+
- npm

### Install

```bash
npm install
```

### Development

```bash
npm run dev
```

Opens at `http://localhost:5173`.

### Production Build

```bash
npm run build
```

Outputs a single self-contained file at `dist/index.html` — JS, CSS, and the PDF.js worker are all inlined. Just drop it anywhere to serve it; no web server configuration needed.

### Preview Build

```bash
npm run preview
```

Serves the production build locally at `http://localhost:4173`.

---

## 📁 Project Structure

```
rasterpress/
├── index.html              # Entry point + SEO meta + JSON-LD
├── src/
│   ├── main.tsx            # React root
│   ├── App.tsx             # Tool routing, PDF → image workspace
│   ├── index.css           # Design tokens + global styles (Tailwind v4)
│   ├── components/
│   │   ├── Nav.tsx         # Top navigation (tool switcher, anchors, mobile sheet)
│   │   ├── Hero.tsx        # Landing page (drop zone, steps, FAQ, footer)
│   │   ├── SlidesTool.tsx  # PowerPoint → PDF / images / Markdown
│   │   ├── ImagesTool.tsx  # Images → PDF and image re-encoding
│   │   ├── PdfKitTool.tsx  # Merge / split / rotate / stamp / compress
│   │   ├── toolUI.tsx      # Shared settings panel, cards, drop zone, sliders
│   │   ├── Controls.tsx    # PDF → image sidebar
│   │   ├── PageCard.tsx    # Page preview card
│   │   └── BottomBar.tsx   # Sticky convert & download bar
│   ├── lib/
│   │   ├── pdf.ts          # PDF.js loading, rasterising, ZIP helpers
│   │   ├── pages.ts        # Paper presets (A4 / Letter / Legal) in points
│   │   ├── raster.ts       # Canvas host helpers: paint, encode, resize
│   │   ├── imgpdf.ts       # Images → PDF and image conversion
│   │   ├── pdftools.ts     # Merge / split / edit / stamp / compress
│   │   ├── tools.ts        # Tool registry, magic-byte sniffing, ?tool= routing
│   │   └── ppt/            # Presentation engine
│   │       ├── types.ts    # Neutral page/shape/text model (in points)
│   │       ├── pptx.ts     # OOXML (.pptx) reader
│   │       ├── ppt97.ts    # OLE2 + Escher (.ppt) reader
│   │       ├── draw.ts     # Canvas renderer for the model
│   │       ├── export.ts   # Deck → PDF (pdf-lib)
│   │       ├── deckimages.ts  # Deck → JPG / PNG / WebP + ZIP
│   │       ├── decktext.ts    # Deck → Markdown / plain text
│   │       ├── host.ts     # Browser ⇄ node canvas seam
│   │       └── xml.ts      # DOM helpers
│   └── utils/cn.ts
├── scripts/
│   ├── render-ppt.ts       # Headless PNG/PDF render (npm run render:ppt)
│   ├── smoke-dom.ts        # jsdom UI + pipeline smoke test (npm run smoke:ui)
│   ├── tierA-check.ts      # Library checks for the new converters
│   ├── node-env.ts         # @napi-rs/canvas + xmldom harness
│   └── dom-env.ts          # jsdom harness
├── test-fixtures/          # sample.pptx + with_textbox.ppt (the rest is gitignored)
├── public/                 # Self-hosted fonts, icon, OG image
├── vite.config.ts
├── tsconfig.json
└── package.json
```

### Scripts

| command | what it does |
|---|---|
| `npm run dev` | Vite dev server on `0.0.0.0` |
| `npm run build` | Production build (`dist/`) |
| `npm run preview` | Serve the built app |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run smoke:ui` | Mount every tool in jsdom, click through it, convert and re-open the output |
| `npm run check:tools` | Headless checks for images → PDF, the PDF workbench and deck exports |
| `npm run render:ppt -- <file> [--out DIR] [--scale N] [--pdf]` | Render a deck to PNGs (and optionally a PDF) for visual review |

---

## 🔒 Privacy

Rasterpress is **private by architecture**, not just by policy:

- Every parser runs in the tab: PDF.js, JSZip, the OOXML/OLE2 readers and pdf-lib
- The PDF.js worker is bundled — no CDN requests
- No analytics, no tracking, no telemetry
- No server to upload to — the app has no backend
- Files exist only in your browser's memory for the duration of the session

---

## 📄 License

Copyright © 2025 [Oblique Code](https://github.com/Oblique-Code). All rights reserved.

Designed & developed by [nurulanam](https://github.com/nurulanam).
