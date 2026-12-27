import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { AskProvider } from "./Ask";
import { ToastProvider, useToast, type ToastContextValue } from "./Toast";

let toast: ToastContextValue;

function Probe() {
  toast = useToast();
  return null;
}

function show() {
  return render(
    <I18nProvider>
      <ToastProvider><AskProvider>
        <Probe />
      </AskProvider></ToastProvider>
    </I18nProvider>,
  );
}

describe("ToastProvider timers", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("removes a message after its time", () => {
    show();
    act(() => toast.showToast("success", "Saved", undefined, 1000));
    expect(screen.getByText("Saved")).toBeTruthy();
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByText("Saved")).toBeNull();
  });

  it("leaves no timer running after the screen is gone", () => {
    const view = show();
    const before = vi.getTimerCount();
    act(() => toast.showToast("success", "Saved"));
    act(() => toast.showToast("error", "Failed"));
    expect(vi.getTimerCount()).toBeGreaterThan(before);
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops the timer of a message closed by hand", () => {
    show();
    const before = vi.getTimerCount();
    act(() => toast.showToast("success", "Saved"));
    act(() => toast.dismissToast(toast.toasts[0]!.id));
    expect(vi.getTimerCount()).toBe(before);
  });
});
