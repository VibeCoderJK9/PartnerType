/* The DOM-sink audit backs the rule that people-typed text is never parsed as
   HTML. Running it with the unit tests keeps the allowlist from drifting: a
   new innerHTML, dangerouslySetInnerHTML, inline event handler or unsafe URL
   fails here until it is rewritten safely or reviewed into the allowlist. */
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { auditRepository, scanRepository } from "../../scripts/security-sink-audit.mjs";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..", "..");

describe("security sink audit", () => {
  it("passes final mode with zero findings across the entire frontend", async () => {
    const allowlist = JSON.parse(readFileSync(path.join(PROJECT_ROOT, "security-sink-allowlist.json"), "utf8"));
    const result = await auditRepository({ root: PROJECT_ROOT, mode: "final", allowlist });
    expect(result.errors).toEqual([]);
    expect(result.findings).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("flags React/TypeScript XSS sinks while permitting safe JSX event props", async () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "pt-sink-audit-"));
    try {
      mkdirSync(path.join(tmp, "frontend", "src"), { recursive: true });
      writeFileSync(
        path.join(tmp, "frontend", "src", "Safe.tsx"),
        `export function Safe({ onSave }: { onSave: () => void }) {\n  return <button onClick={onSave}>Save</button>;\n}\n`,
      );
      writeFileSync(
        path.join(tmp, "frontend", "src", "Unsafe.tsx"),
        [
          "export function Unsafe({ html, el }: { html: string; el: HTMLElement }) {",
          "  el.innerHTML = html;",
          "  const x = eval('1+1');",
          "  return (",
          "    <div dangerouslySetInnerHTML={{ __html: html }}>",
          "      <a href=\"javascript:alert(1)\">bad</a>",
          "    </div>",
          "  );",
          "}",
        ].join("\n"),
      );
      writeFileSync(
        path.join(tmp, "frontend", "src", "Unsafe.test.tsx"),
        "export const ignored = 'dangerouslySetInnerHTML';\n",
      );

      const findings = await scanRepository(tmp);
      const kinds = findings.map((f) => `${f.path}:${f.kind}`);
      expect(kinds).toContain("frontend/src/Unsafe.tsx:react-dangerous-html");
      expect(kinds).toContain("frontend/src/Unsafe.tsx:dom-html-sink");
      expect(kinds).toContain("frontend/src/Unsafe.tsx:dynamic-code-exec");
      expect(kinds).toContain("frontend/src/Unsafe.tsx:unsafe-navigation-scheme");
      expect(kinds.some((k) => k.startsWith("frontend/src/Safe.tsx"))).toBe(false);
      expect(kinds.some((k) => k.startsWith("frontend/src/Unsafe.test.tsx"))).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
