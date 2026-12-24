import { readFileSync } from "node:fs";
import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { ThemeProvider } from "./theme/ThemeContext";

// css/theme-boot.css keeps <body> transparent until the app says it is ready.
it("uncovers the page once the app has mounted", () => {
  expect(readFileSync("css/theme-boot.css", "utf8")).toMatch(/body\.ready\s*\{\s*opacity:\s*1/);
  document.body.classList.remove("ready");
  render(<ThemeProvider>x</ThemeProvider>);
  expect(document.body).toHaveClass("ready");
});
