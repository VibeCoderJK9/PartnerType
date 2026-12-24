import { defineConfig } from '@playwright/test';

const baseURL = process.env.E2E_BASE_URL || 'http://e2e-app:8000';
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined;

const launchOptions = executablePath ? { executablePath } : {};

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.mjs',
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: {
    timeout: 12_000,
  },
  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
  ],
  use: {
    baseURL,
    headless: true,
    launchOptions,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
    viewport: { width: 1366, height: 900 },
  },
  projects: [
    {
      name: 'pl',
      use: {
        browserName: 'chromium',
        locale: 'pl-PL',
      },
    },
    {
      name: 'en',
      use: {
        browserName: 'chromium',
        locale: 'en-GB',
      },
    },
  ],
});
