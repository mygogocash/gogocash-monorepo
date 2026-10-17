import { createElement, useEffect } from "react";
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A deterministic entrance: the pop-up appears at once (reduced motion), so the test reads its place.
vi.mock("@mobile/hooks/useReducedMotion", () => ({ useReducedMotion: () => true }));

const { ToastProvider } = await import("@mobile/components/Toast");
const { useToast } = await import("@mobile/hooks/useToast");
const { GuideSheet } = await import("@mobile/design/guide/GuideSheet");

function ShowOnce({ message }: { message: string }) {
  const { show } = useToast();
  useEffect(() => {
    show(message);
    // show is stable (useCallback in the provider); run once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

describe("pop-up with a guide sheet open (owner: the bar sits just above an open panel, 2026-10-16)", () => {
  it("toast > given a guide sheet is open > then it shows on the sheet, 12 above its top edge, once", () => {
    act(() => {
      render(
        createElement(
          ToastProvider,
          {},
          createElement(GuideSheet, { children: createElement(ShowOnce, { message: "บันทึก QR แล้ว" }), onClose: () => {}, title: "ชวนเพื่อน", visible: true }),
        ),
      );
    });
    const panel = screen.getByTestId("guide-sheet-panel");
    const slot = screen.getByTestId("toast-above-sheet");
    expect(within(slot).getByText("บันทึก QR แล้ว")).toBeTruthy();
    expect(screen.getAllByText("บันทึก QR แล้ว")).toHaveLength(1);
    expect(panel.contains(slot)).toBe(true);
    expect(getComputedStyle(slot).bottom).toBe("100%");
    expect(getComputedStyle(slot).paddingBottom).toBe("12px");
  });

  it("toast > given no sheet is open > then it keeps today's place at the bottom of the screen", () => {
    act(() => {
      render(createElement(ToastProvider, {}, createElement(ShowOnce, { message: "บันทึกข้อมูลแล้ว" })));
    });
    expect(screen.getByText("บันทึกข้อมูลแล้ว")).toBeTruthy();
    expect(screen.queryByTestId("toast-above-sheet")).toBeNull();
  });

  it("toast > given the sheet is closed again > then the next pop-up goes back to the bottom of the screen", () => {
    let view: ReturnType<typeof render> | null = null;
    act(() => {
      view = render(createElement(ToastProvider, {}, createElement(GuideSheet, { children: null, onClose: () => {}, visible: true })));
    });
    act(() => {
      view?.rerender(
        createElement(ToastProvider, {}, createElement(GuideSheet, { children: null, onClose: () => {}, visible: false }), createElement(ShowOnce, { message: "บันทึกร้านแล้ว" })),
      );
    });
    expect(screen.getByText("บันทึกร้านแล้ว")).toBeTruthy();
    expect(screen.queryByTestId("toast-above-sheet")).toBeNull();
  });
});
