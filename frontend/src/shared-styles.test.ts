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
