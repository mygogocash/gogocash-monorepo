import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { GoGoTrackOpeningGuide } from "@mobile/screens/guide/gototrack/GoGoTrackOpeningGuide";
import { GOTOTRACK_OPENING_COPY as COPY } from "@mobile/screens/guide/gototrack/gototrackOpeningCopy";

describe("GoGoTrackOpeningGuide (render)", () => {
  it("opening > then shows the 88 shop mark, title, body and three dots", () => {
    render(
      createElement(GoGoTrackOpeningGuide, {
        view: { state: "opening" },
      }),
    );

    expect(screen.getByTestId("gototrack-opening-shop-mark")).toBeTruthy();
    expect(screen.getByTestId("gototrack-opening-shield")).toBeTruthy();
    expect(screen.getByTestId("gototrack-opening-dots")).toBeTruthy();
    expect(screen.getByText(COPY.openingTitle)).toBeTruthy();
    expect(screen.getByText(COPY.openingBody)).toBeTruthy();
    expect(screen.queryByText(COPY.retry)).toBeNull();
  });

  it("failed > then shows the broken-link mark, title, retry and underlined back link", () => {
    const onRetry = vi.fn();
    const onBackToQuest = vi.fn();

    render(
      createElement(GoGoTrackOpeningGuide, {
        view: {
          state: "failed",
          busy: false,
          onRetry,
          onBackToQuest,
        },
      }),
    );

    expect(screen.getByTestId("gototrack-opening-broken-link")).toBeTruthy();
    expect(screen.getByText(COPY.failedTitle)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: COPY.retry }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    const back = screen.getByRole("link", { name: COPY.backToQuest });
    expect(back).toBeTruthy();
    fireEvent.click(back);
    expect(onBackToQuest).toHaveBeenCalledTimes(1);
  });
});
