import path from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const ROOT = path.resolve(import.meta.dirname);

export default defineConfig({
  root: path.join(ROOT, "frontend"),
  base: "/app/",
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.join(ROOT, "frontend/src"),
      "@locales": path.join(ROOT, "locales"),
    },
  },
  server: {
    port: 5173,
    fs: {
      allow: [ROOT],
    },
    proxy: {
      "/api": "http://127.0.0.1:8000",
      "/locales.js": "http://127.0.0.1:8000",
      "/css": "http://127.0.0.1:8000",
      "/img": "http://127.0.0.1:8000",
      "/oauth": "http://127.0.0.1:8000",
      "/r": "http://127.0.0.1:8000",
      "/js/pt-ref.js": "http://127.0.0.1:8000",
    },
  },
  build: {
    outDir: path.join(ROOT, "dist/app"),
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react") || id.includes("node_modules/react-dom") || id.includes("node_modules/react-router")) {
            return "vendor-react";
          }
          if (id.includes("node_modules/lucide-react")) {
            return "vendor-icons";
          }
          return undefined;
        },
      },
    },
  },
});
