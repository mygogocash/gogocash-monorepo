import { createElement } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { Animated, Text } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";

// happy-dom reports no layout, so the window is a 390 x 844 phone here.
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: 390 }),
  };
});

vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: vi.fn(() => false),
}));

import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { webGoLinkFeature } from "@mobile/design/webDesignParity";
import { useReducedMotion } from "@mobile/hooks/useReducedMotion";
import { GoLinkSheetV2 } from "@mobile/screens/v2/golink/GoLinkSheetV2";
import type { GoLinkSheetV2ViewModel } from "@mobile/screens/v2/golink/goLinkSheetV2ViewModel";
import { goLinkV2Palette } from "@mobile/screens/v2/golink/goLinkV2Parts";
import { darkColors, lightColors } from "@mobile/theme/colorPalettes";

/*
 * v2 GoGoLink entry sheet (Gojek pattern). The sheet is presentation only:
 * these tests hand it a fake view model and assert the accessible surface
 * (roles, names, text), the preserved labels and test IDs, and that every
 * press only reports back through the handler it was given.
 */

const VISIT_NOTE =
  "This link tracks cashback for this visit only. Start from GoGoCash again every time you shop.";

function makeVm(overrides: Partial<GoLinkSheetV2ViewModel> = {}): GoLinkSheetV2ViewModel {
  return {
    pastedText: "",
    errorKey: "",
    onPasteAndGo: vi.fn(),
    onOpenGuide: vi.fn(),
    onClose: vi.fn(),
    isClosing: false,
    backdropOpacity: new Animated.Value(1),
    sheetTranslateY: new Animated.Value(0),
    overlays: null,
    ...overrides,
  };
}

function renderSheet(overrides: Partial<GoLinkSheetV2ViewModel> = {}) {
  const vm = makeVm(overrides);
  render(createElement(GoLinkSheetV2, { vm }));
  return vm;
}

/** WCAG relative-luminance contrast for #RRGGBB pairs. */
function contrast(foreground: string, background: string): number {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((index) => {
      const channel = Number.parseInt(hex.slice(index, index + 2), 16) / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

beforeEach(() => {
  resetSessionEntrances();
  vi.mocked(useReducedMotion).mockReturnValue(false);
});

describe("GoLinkSheetV2", () => {
  it("shows the title, the explanation and the three numbered steps", () => {
    renderSheet();

    expect(screen.getByRole("heading", { name: "GoGoLink" })).toBeTruthy();
    expect(screen.getByTestId("golink-v2-title").textContent).toBe("GoGoLink");
    expect(screen.getByText("Paste a shop or product link to track cashback")).toBeTruthy();
    expect(screen.getByTestId("golink-v2-hero")).toBeTruthy();

    const steps = screen.getByTestId("golink-v2-steps");
    expect(within(steps).getByLabelText("1. Copy link")).toBe(screen.getByTestId("golink-v2-step-1"));
    expect(within(steps).getByLabelText("2. Paste here")).toBe(screen.getByTestId("golink-v2-step-2"));
    expect(within(steps).getByLabelText("3. Shop & earn")).toBe(screen.getByTestId("golink-v2-step-3"));
  });

  it("shows the placeholder in a read-only paste target, never a text box", () => {
    renderSheet();

    expect(screen.getByTestId("golink-v2-paste-value").textContent).toBe(
      webGoLinkFeature.inputPlaceholder,
    );
    expect(screen.queryByRole("textbox")).toBeNull();
    const field = screen.getByRole("button", { name: webGoLinkFeature.inputLabel });
    expect(field).toBe(screen.getByTestId("golink-v2-paste-field"));
    expect(screen.queryByTestId("golink-v2-error")).toBeNull();
  });

  it("runs the screen's Paste and Go once from the field and once from the pill", () => {
    const vm = renderSheet();

    fireEvent.click(screen.getByTestId("golink-v2-paste-field"));
    expect(vm.onPasteAndGo).toHaveBeenCalledTimes(1);

    const pill = screen.getByRole("button", { name: webGoLinkFeature.ctaLabel });
    expect(pill).toBe(screen.getByTestId("golink-v2-paste-and-go"));
    fireEvent.click(pill);
    expect(vm.onPasteAndGo).toHaveBeenCalledTimes(2);
    expect(vm.onOpenGuide).not.toHaveBeenCalled();
    expect(vm.onClose).not.toHaveBeenCalled();
  });

  it("opens the screen's guide from the info button", () => {
    const vm = renderSheet();

    const info = screen.getByRole("button", { name: "GoGoLink information" });
    expect(info).toBe(screen.getByTestId("golink-v2-info"));
    fireEvent.click(info);
    expect(vm.onOpenGuide).toHaveBeenCalledTimes(1);
    expect(vm.onPasteAndGo).not.toHaveBeenCalled();
  });

  it("closes through the screen from the floating close and from the backdrop", () => {
    const vm = renderSheet();

    const close = screen.getByRole("button", { name: "Close GoGoLink" });
    expect(close).toBe(screen.getByTestId("golink-v2-close"));
    fireEvent.click(close);
    expect(vm.onClose).toHaveBeenCalledTimes(1);

    const backdrop = screen.getByRole("button", { name: "Close GoGoLink backdrop" });
    expect(backdrop).toBe(screen.getByTestId("golink-v2-backdrop"));
    fireEvent.click(backdrop);
    expect(vm.onClose).toHaveBeenCalledTimes(2);
  });

  it("shows the screen's chosen error as an alert under the field", () => {
    renderSheet({ errorKey: webGoLinkFeature.clipboardBlockedError });

    const error = screen.getByTestId("golink-v2-error");
    expect(error.textContent).toBe(webGoLinkFeature.clipboardBlockedError);
    expect(screen.getByRole("alert").textContent).toBe(webGoLinkFeature.clipboardBlockedError);
  });

  it("shows the pasted link in the field", () => {
    const link = "https://shopee.co.th/product/123/456";
    renderSheet({ pastedText: link, errorKey: webGoLinkFeature.invalidUrlError });

    expect(screen.getByTestId("golink-v2-paste-value").textContent).toBe(link);
    expect(screen.getByTestId("golink-v2-error").textContent).toBe(
      webGoLinkFeature.invalidUrlError,
    );
  });

  it("renders the screen's overlays over the sheet", () => {
    renderSheet({
      overlays: createElement(Text, { testID: "fake-overlay" }, "Link preview"),
    });

    const sheet = screen.getByTestId("golink-v2-sheet");
    expect(within(sheet).getByTestId("fake-overlay").textContent).toBe("Link preview");
  });

  it("takes touches while open", () => {
    renderSheet();
    expect(getComputedStyle(screen.getByTestId("golink-v2-sheet")).pointerEvents).toBe("auto");
  });

  it("ignores touches while the screen's exit animation runs", () => {
    renderSheet({ isClosing: true });
    expect(getComputedStyle(screen.getByTestId("golink-v2-sheet")).pointerEvents).toBe("none");
  });

  it("shows the #1873 per-visit note", () => {
    renderSheet();
    expect(screen.getByTestId("golink-v2-visit-note").textContent).toBe(VISIT_NOTE);
  });

  it("renders the same surface with Reduce Motion on", () => {
    vi.mocked(useReducedMotion).mockReturnValue(true);
    const vm = renderSheet();

    expect(screen.getByLabelText("1. Copy link")).toBeTruthy();
    fireEvent.click(screen.getByTestId("golink-v2-paste-and-go"));
    expect(vm.onPasteAndGo).toHaveBeenCalledTimes(1);
  });
});

describe("goLinkV2Palette", () => {
  it("gives the Paste and Go pill an AA label in both themes (legacy mint was 2.08:1)", () => {
    const light = goLinkV2Palette(lightColors);
    const dark = goLinkV2Palette(darkColors);

    expect(light.ctaFill).toBe(lightColors.accentSoft);
    expect(light.ctaInk).toBe(lightColors.onPrimary);
    expect(dark.ctaFill).toBe(darkColors.primaryDark);
    expect(dark.ctaInk).toBe(darkColors.onPrimaryDark);
    expect(contrast(light.ctaInk, light.ctaFill)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(dark.ctaInk, dark.ctaFill)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps meta and error text at AA on the sheet and on their fills", () => {
    for (const colors of [lightColors, darkColors]) {
      const palette = goLinkV2Palette(colors);
      expect(contrast(palette.meta, palette.sheet)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.meta, palette.tone.tint)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.ink, palette.tone.tint)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.danger.fg, palette.sheet)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.chipInk, palette.chipFill)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(palette.tone.onSolid, palette.tone.solid)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
