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
    // Every realm gets the locale files, as /locales.js gives the browser,
    // plus Testing Library matchers and automatic React cleanup.
    setupFiles: [
      "js/__tests__/helpers/setup-locales.js",
      "frontend/src/test/setup.ts",
    ],
    coverage: {
      provider: "v8",
      reporter: [["text", { maxCols: 200 }], "html"],
      include: [
        "js/admin-affiliate-codes.js",
        "js/admin-affiliate-links.js",
        "js/admin-affiliate-settings.js",
        "js/admin-affiliate.js",
        "js/admin-dashboard.js",
        "js/admin-integrations.js",
        "js/admin-webhooks.js",
        "js/admin-leads.js",
        "js/admin-partners.js",
        "js/admin-shell.js",
        "js/api.js",
        "js/app.js",
        "js/auth.js",
        "js/charts.js",
        "js/claude-connect.js",
        "js/lead-fields.js",
        "js/oauth-consent.js",
        "js/partner-affiliate.js",
        "js/partner-earnings.js",
        "js/partner-lead-details.js",
        "js/partner.js",
        "js/pt-ref.js",
        "js/set-password.js",
        "js/utils.js",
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
