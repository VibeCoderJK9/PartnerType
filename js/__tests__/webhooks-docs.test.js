import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

const PROJECT_ROOT = path.resolve(import.meta.dirname, "..", "..");
const GUIDE = path.join(PROJECT_ROOT, "docs", "WEBHOOKS.md");

const EXAMPLE_SECRET = "ptwh_example_secret";
const EXAMPLE_TIMESTAMP = 1700000000;
const EXAMPLE_BODY = Buffer.from(
  '{"api_version":1,"created":"2023-11-14T22:13:20Z","data":{"partner_id":7},"id":"evt_00000000000000000000000000000001","type":"partner.activated"}',
  "utf8"
);

function signatureSection() {
  const text = readFileSync(GUIDE, "utf8");
  const match = text.match(/(?:^|\n)## Verifying the signature[ \t]*\n([\s\S]*?)(?=\n## |$)/);
  if (!match) {
    throw new Error("Missing '## Verifying the signature' section in docs/WEBHOOKS.md");
  }
  return match[1];
}

function loadVerifyFromGuide() {
  const section = signatureSection();
  const headerMatch = section.match(/t=1700000000,v1=[0-9a-f]{64}/);
  if (!headerMatch) {
    throw new Error("Missing worked example header under '## Verifying the signature'");
  }
  const codeMatch = section.match(/```js\n([\s\S]*?)\n```/);
  if (!codeMatch) {
    throw new Error("Missing fenced js block under '## Verifying the signature'");
  }
  const require = createRequire(import.meta.url);
  const verify = new Function("require", `${codeMatch[1]}\nreturn verify;`)(require);
  return { verify, header: headerMatch[0] };
}

describe("docs/WEBHOOKS.md Node verification snippet", () => {
  it("accepts the worked example and refuses a changed body or stale timestamp", () => {
    const { verify, header } = loadVerifyFromGuide();

    expect(verify(header, EXAMPLE_BODY, EXAMPLE_SECRET, EXAMPLE_TIMESTAMP)).toBe(true);

    const tampered = Buffer.from(
      EXAMPLE_BODY.toString("utf8").replace('"partner_id":7', '"partner_id":8'),
      "utf8"
    );
    expect(verify(header, tampered, EXAMPLE_SECRET, EXAMPLE_TIMESTAMP)).toBe(false);
    expect(verify(header, EXAMPLE_BODY, EXAMPLE_SECRET, EXAMPLE_TIMESTAMP + 301)).toBe(false);
    expect(verify(header, EXAMPLE_BODY, EXAMPLE_SECRET, EXAMPLE_TIMESTAMP - 301)).toBe(false);

    const sig = header.split("v1=")[1];
    const multi = `t=${EXAMPLE_TIMESTAMP},v1=${"0".repeat(64)},v1=${sig}`;
    expect(verify(multi, EXAMPLE_BODY, EXAMPLE_SECRET, EXAMPLE_TIMESTAMP)).toBe(true);
  });
});
