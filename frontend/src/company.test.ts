import { describe, expect, it } from "vitest";
import { closing } from "./company";

describe("a company name that closes a sentence", () => {
  it("brings one full stop", () => {
    expect(`Link: ${closing("Alfa sp. z o.o.")}.`).toBe("Link: Alfa sp.\u00a0z\u00a0o.o.");
    expect(`Link: ${closing("Alfa")}.`).toBe("Link: Alfa.");
  });
});
