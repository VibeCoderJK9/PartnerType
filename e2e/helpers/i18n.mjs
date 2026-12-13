import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LOCALES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../locales');

const catalogs = new Map();

function loadCatalog(lang) {
  if (!catalogs.has(lang)) {
    const filePath = path.join(LOCALES_DIR, `${lang}.json`);
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    catalogs.set(lang, parsed.messages || {});
  }
  return catalogs.get(lang);
}

/**
 * Translate a locale key using the application's own locale JSON files.
 * Mirrors App.t interpolation (`{name}` placeholders) with English fallback.
 */
export function t(lang, key, vars = {}) {
  const catalog = loadCatalog(lang);
  const fallback = loadCatalog('en');
  let template = Object.hasOwn(catalog, key) ? catalog[key] : fallback[key];
  if (typeof template !== 'string') {
    throw new Error(`Missing string translation for key "${key}" in locale "${lang}"`);
  }
  for (const [name, value] of Object.entries(vars)) {
    template = template.replaceAll(`{${name}}`, String(value));
  }
  return template;
}

/**
 * Resolve the active language ('pl' or 'en') from Playwright testInfo.project.name.
 */
export function projectLang(testInfo) {
  return testInfo.project.name === 'en' ? 'en' : 'pl';
}
