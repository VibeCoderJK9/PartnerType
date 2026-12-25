import { describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { I18nProvider, useI18n } from "../i18n";
import { serverDate } from "./model";

describe("Server times", () => {
  it.each(["2026-12-23T12:25:33", "2026-12-23 12:25:33", "2026-12-23T12:25:33Z", "2026-12-23T13:25:33+01:00"])(
    "reads %s as UTC",
    (value) => expect(serverDate(value)?.toISOString()).toBe("2026-12-23T12:25:33.000Z"),
  );

  it("keeps a plain day and an empty value", () => {
    expect(serverDate("2026-12-23")?.toISOString()).toBe("2026-12-23T00:00:00.000Z");
    expect(serverDate("")).toBeNull();
  });
});

describe("Shown dates", () => {
  it("counts the day in the reader's own time zone", () => {
    const wrapper = ({ children }: { children: ReactNode }) => createElement(I18nProvider, { initialLang: "en", children });
    const { result } = renderHook(() => useI18n(), { wrapper });
    const local = (value: string) => new Date(value).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    expect(result.current.formatDate("2026-12-23 12:25:33", { timeStyle: "short" })).toBe(local("2026-12-23T12:25:33Z"));
  });
});
