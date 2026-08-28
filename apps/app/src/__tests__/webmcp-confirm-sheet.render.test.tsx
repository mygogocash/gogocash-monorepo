import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";
import { ActivateConfirmSheet } from "@mobile/webmcp/ActivateConfirmSheet";

const renderSheet = (props: Partial<Parameters<typeof ActivateConfirmSheet>[0]> = {}) => {
  const onCancel = vi.fn();
  const onConfirm = vi.fn();
  render(
    createElement(
      ThemeProvider,
      {},
      createElement(
        LocaleProvider,
        {},
        createElement(ActivateConfirmSheet, {
          brand: "Konvy",
          cashback: "8%",
          maxCap: 150,
          maxCapCurrency: "THB",
          onCancel,
          onConfirm,
          ...props,
        }),
      ),
    ),
  );
  return { onCancel, onConfirm };
};

describe("ActivateConfirmSheet (render)", () => {
  it("given a staged shop > then shows brand, rate, max cap, and waits for the human", () => {
    renderSheet();
    expect(screen.getByText("Confirm cashback tracking")).toBeTruthy();
    expect(screen.getByText("Konvy · 8%")).toBeTruthy();
    expect(screen.getByText("Max cap on this shop: 150 THB")).toBeTruthy();
    expect(screen.getByText("Turn on tracking")).toBeTruthy();
    expect(screen.getByText("Keep browsing")).toBeTruthy();
  });

  it("given the human taps Turn on tracking > then confirm fires and cancel does not", () => {
    const { onCancel, onConfirm } = renderSheet();
    fireEvent.click(screen.getByText("Turn on tracking"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("given the human keeps browsing > then confirm does not fire", () => {
    const { onCancel, onConfirm } = renderSheet();
    fireEvent.click(screen.getByText("Keep browsing"));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
