import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const useUiFlag = vi.fn();

vi.mock("@mobile/analytics/uiFlags", () => ({
  useUiFlag: (...args: unknown[]) => useUiFlag(...args),
}));

import { CustomerGoGoTrackScreen } from "@mobile/screens/CustomerGoGoTrackScreen";
import { ToastProvider } from "@mobile/components/Toast";

function renderOnboarding() {
  return render(
    createElement(
      ToastProvider,
      {},
      createElement(CustomerGoGoTrackScreen, { mode: "onboarding" }),
    ),
  );
}

describe("CustomerGoGoTrackScreen > gototrack-education-v1", () => {
  beforeEach(() => {
    useUiFlag.mockReset();
  });

  it("given control variant > then does not show expanded education card", () => {
    useUiFlag.mockReturnValue("control");
    renderOnboarding();
    expect(useUiFlag).toHaveBeenCalledWith(
      "gototrack-education-v1",
      "control",
      ["control", "test"],
    );
    expect(
      screen.queryByText(
        /Why GoGoTrack needs Usage Access before it can detect supported stores/i,
      ),
    ).toBeNull();
  });

  it("given test variant > then shows expanded why-we-need-this education card", () => {
    useUiFlag.mockReturnValue("test");
    renderOnboarding();
    expect(useUiFlag).toHaveBeenCalledWith(
      "gototrack-education-v1",
      "control",
      ["control", "test"],
    );
    expect(
      screen.getByText(
        /Why GoGoTrack needs Usage Access before it can detect supported stores/i,
      ),
    ).toBeTruthy();
  });
});
