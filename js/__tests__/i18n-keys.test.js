import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/*
 * Every translation key referenced via t("...") in the React frontend must
 * resolve in both dictionaries, and both dictionaries must stay in lockstep.
 */

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..", "..");

function dictionaryKeys(language) {
  const file = path.join(PROJECT_ROOT, "locales", `${language}.json`);
  return new Set(Object.keys(JSON.parse(readFileSync(file, "utf8")).messages));
}

function frontendSourceFiles(dir = path.join(PROJECT_ROOT, "frontend", "src")) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...frontendSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      out.push(path.relative(PROJECT_ROOT, full));
    }
  }
  return out.sort();
}

function keysUsedInSource(relativePath) {
  const source = readFileSync(path.join(PROJECT_ROOT, relativePath), "utf8");
  return [...source.matchAll(/\bt\(\s*["']([a-zA-Z0-9_.-]+)["']/g)].map((m) => m[1]);
}

describe("Translations — every key used in the React frontend exists in the dictionary", () => {
  it("resolves every t() key used in frontend/src against PL and EN dictionaries", () => {
    const pl = dictionaryKeys("pl");
    const en = dictionaryKeys("en");
    const missing = [];
    for (const file of frontendSourceFiles()) {
      for (const key of keysUsedInSource(file)) {
        if (!pl.has(key) || !en.has(key)) missing.push(`${file}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("keeps the PL and EN dictionaries in step", () => {
    const pl = dictionaryKeys("pl");
    const en = dictionaryKeys("en");
    const onlyPl = [...pl].filter((k) => !en.has(k));
    const onlyEn = [...en].filter((k) => !pl.has(k));
    expect({ onlyPl, onlyEn }).toEqual({ onlyPl: [], onlyEn: [] });
  });
});

describe("Translations — copy lives in the dictionary", () => {
  it("has no inline bilingual text in React screens", () => {
    const offenders = [];
    const pattern = /lang\s*===\s*['"]en['"]\s*\?\s*(['"`])([^'"`]*)\1\s*:\s*(['"`])([^'"`]*)\3/g;
    for (const file of frontendSourceFiles()) {
      const source = readFileSync(path.join(PROJECT_ROOT, file), "utf8");
      for (const match of source.matchAll(pattern)) {
        const [english, polish] = [match[2], match[4]];
        if (/^[a-z]{2}-[A-Z]{2}$/.test(english) && /^[a-z]{2}-[A-Z]{2}$/.test(polish)) continue;
        offenders.push(`${file}: ${match[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("ships English default lang attribute on frontend/index.html", () => {
    const html = readFileSync(path.join(PROJECT_ROOT, "frontend", "index.html"), "utf8");
    expect(html).toMatch(/<html lang="en">/);
  });
});
