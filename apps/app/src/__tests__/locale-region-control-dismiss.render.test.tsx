import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en", regionCode: "US" }],
}));

import { CustomerLocaleRegionControl } from "@mobile/components/CustomerLocaleRegionControl";
import { webLocaleRegionPanel } from "@mobile/design/webDesignParity";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

function renderControl() {
  return render(
    createElement(
      ThemeProvider,
      null,
      createElement(LocaleProvider, null, createElement(CustomerLocaleRegionControl)),
    ),
  );
}

describe("CustomerLocaleRegionControl dismiss", () => {
  beforeEach(() => {
    globalThis.localStorage?.clear();
  });

  afterEach(() => {
    globalThis.localStorage?.clear();
  });

  it("desktop globe > given the panel is open > then pointerdown outside closes it", async () => {
    renderControl();

    fireEvent.click(screen.getByLabelText("Language and region"));
    expect(screen.getByLabelText(webLocaleRegionPanel.ariaLabel)).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
      );
    });

    expect(screen.queryByLabelText(webLocaleRegionPanel.ariaLabel)).toBeNull();
  });

  it("desktop globe > given the panel is open > then Escape closes it", async () => {
    renderControl();

    fireEvent.click(screen.getByLabelText("Language and region"));
    expect(screen.getByLabelText(webLocaleRegionPanel.ariaLabel)).toBeTruthy();

    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });

    expect(screen.queryByLabelText(webLocaleRegionPanel.ariaLabel)).toBeNull();
  });

  it("desktop globe > given pointerdown inside the panel > then it stays open", async () => {
    renderControl();

    fireEvent.click(screen.getByLabelText("Language and region"));
    const panel = screen.getByLabelText(webLocaleRegionPanel.ariaLabel);

    await act(async () => {
      panel.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true }),
      );
    });

    expect(screen.getByLabelText(webLocaleRegionPanel.ariaLabel)).toBeTruthy();
  });
});
