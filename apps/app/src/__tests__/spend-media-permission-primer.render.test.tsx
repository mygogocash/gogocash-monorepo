import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { SpendMediaPermissionPrimer } from "@mobile/components/SpendMediaPermissionPrimer";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

function renderPrimer(props: {
  onCancel: () => void;
  onContinue: () => void;
}) {
  return render(
    createElement(
      ThemeProvider,
      null,
      createElement(
        LocaleProvider,
        null,
        createElement(SpendMediaPermissionPrimer, props),
      ),
    ),
  );
}

describe("SpendMediaPermissionPrimer (#2651)", () => {
  it("shows why-copy and Continue / Not now actions", () => {
    const onCancel = vi.fn();
    const onContinue = vi.fn();
    renderPrimer({ onCancel, onContinue });

    expect(screen.getByText("Allow camera or photos?")).toBeTruthy();
    expect(
      screen.getByText(
        "GoGoSpend needs camera or photo access only to read a payment slip amount.",
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByText("Continue"));
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("Not now"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
