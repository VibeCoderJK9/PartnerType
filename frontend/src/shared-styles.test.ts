import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });

// css/main.css draws .btn-row as a 28px icon button; as a container it
// collapses whatever it holds.
it("no screen uses the icon button class as a container", () => {
  const users = files("frontend/src").filter(
    (path) => path.endsWith(".tsx") && /<(div|p|section)[^>]*\bbtn-row\b/.test(readFileSync(path, "utf8")),
  );
  expect(users).toEqual([]);
});

const styles = [...files("css"), ...files("frontend/src/styles")].filter((path) => path.endsWith(".css"));
const sheet = (path: string) => readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

it("no text is smaller than 12 pixels", () => {
  const all = styles.map(sheet).join("\n");
  const root = Number(/html\s*\{[^}]*font-size:\s*(\d+)px/.exec(all)?.[1]);
  const small = styles.flatMap((path) =>
    [...sheet(path).matchAll(/(?:font-size|--font-small):\s*([\d.]+)(rem|px)/g)]
      .filter(([, size, unit]) => Number(size) * (unit === "rem" ? root : 1) < 12)
      .map(([rule]) => `${path}: ${rule}`));
  expect(small).toEqual([]);
});

it.each(["light", "dark"])("grey text is readable on every background (%s)", (theme) => {
  const css = sheet("css/theme-v1.1.2.css");
  const block = theme === "dark"
    ? /\[data-theme="dark"\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? ""
    : /:root[^{]*\{([^}]*)\}/.exec(css)?.[1] ?? "";
  const colour = (name: string) => new RegExp(`--${name}:\\s*#([0-9a-f]{6})`, "i").exec(block)?.[1] ?? "";
  const light = (hex: string) => {
    const [r = 0, g = 0, b = 0] = [0, 2, 4].map((at) => {
      const part = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
      return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const weak = ["text-secondary", "text-tertiary"].flatMap((text) =>
    ["bg-primary", "bg-secondary", "bg-tertiary", "bg-elevated", "bg-hover"].flatMap((back) => {
      const [low = 0, high = 0] = [light(colour(text)), light(colour(back))].sort((a, b) => a - b);
      const ratio = (high + 0.05) / (low + 0.05);
      return ratio >= 4.5 ? [] : [`${text} on ${back}: ${ratio.toFixed(2)}`];
    }));
  expect(weak).toEqual([]);
});

it("the line under a field is short, and longer explanations wait behind the question mark", () => {
  const texts = ["pl", "en"].map((lang) =>
    (JSON.parse(readFileSync(`locales/${lang}.json`, "utf8")) as { messages: Record<string, string> }).messages);
  const keys = files("frontend/src").filter((path) => path.endsWith(".tsx") && !path.includes(".test."))
    .flatMap((path) => [...readFileSync(path, "utf8").matchAll(/(?:hint=\{t\(|form-hint[^>]*>\{t\()"([a-z0-9_]+)"/g)].map(([, key = ""]) => key));
  expect(keys.length).toBeGreaterThan(20);
  expect(keys.filter((key) => texts.some((messages) => (messages[key] ?? "").length > 90))).toEqual([]);
});
