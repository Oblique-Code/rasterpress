import path from "path";
import { fileURLToPath } from "url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// https://vite.dev/config/
export default defineConfig({
  // the sandbox serves the app through a proxied *.e2b.app host
  server: { host: true, allowedHosts: true },
  preview: { host: true, port: 4173, allowedHosts: true },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
    },
  },
  build: {
    // Raise warning limit slightly — pdfjs core is legitimately large
    chunkSizeWarningLimit: 600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // pdfjs core — largest chunk, split so it can be cached independently
          if (id.includes("pdfjs-dist")) return "vendor-pdfjs";
          // jszip + pdf-lib — only needed by the presentation press
          if (id.includes("jszip")) return "vendor-jszip";
          if (id.includes("pdf-lib")) return "vendor-pdf-lib";
          // framer-motion — animation library, not needed for first paint
          if (id.includes("framer-motion")) return "vendor-framer";
          // react + react-dom
          if (id.includes("node_modules/react")) return "vendor-react";
        },
      },
    },
  },
});

