import path from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

const ROOT = path.resolve(import.meta.dirname);

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.join(ROOT, "frontend/src"),
      "@locales": path.join(ROOT, "locales"),
    },
  },
  test: {
    environment: "happy-dom",
    include: [
      "js/__tests__/**/*.test.js",
      "frontend/src/**/*.test.{ts,tsx}",
    ],
    setupFiles: [
      "frontend/src/test/setup.ts",
    ],
    coverage: {
      provider: "v8",
      reporter: [["text", { maxCols: 200 }], "html"],
      include: [
        "js/pt-ref.js",
        "frontend/src/**/*.{ts,tsx}",
      ],
      exclude: [
        "frontend/src/**/*.test.{ts,tsx}",
        "frontend/src/test/**",
        "frontend/src/main.tsx",
        "frontend/src/vite-env.d.ts",
      ],
      thresholds: {
        lines: 70,
        statements: 70,
        functions: 65,
        branches: 60,
      },
    },
  },
});
