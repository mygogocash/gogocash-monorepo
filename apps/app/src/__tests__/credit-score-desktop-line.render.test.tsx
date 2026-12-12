import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * My Rating Score across the desktop line (1024): slice 1.4, item 22. Below the line,
 * with the guideRatingScore design mix on, /credit-score is the drawn guide; from 1024
 * up it is today's page. The screen returns one or the other, so a crossing unmounts
 * the layout it leaves. The guide's tab is the screen's now, so a fold, an unfold or a
 * rotation keeps it.
 */
const state = vi.hoisted(() => ({ width: 390 }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 844,
      scale: 1,
      width: state.width,
    }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({
      back: vi.fn(),
      canGoBack: () => true,
      navigate: vi.fn(),
      push: vi.fn(),
      replace: vi.fn(),
    }),
  };
});

import { CustomerCreditScoreScreen } from "@mobile/screens/CustomerCreditScoreScreen";

/** Redraws the screen after each width change, as a fold or a rotation does. */
function drawScore(width: number) {
  state.width = width;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = () =>
    createElement(
      QueryClientProvider,
      { client },
      createElement(CustomerCreditScoreScreen),
    );
  const view = render(tree());
  return {
    resizeTo(next: number) {
      state.width = next;
      act(() => view.rerender(tree()));
    },
  };
}

const tab = (name: string) =>
  screen
    .getAllByRole("tab")
    .find((element) => element.textContent === name) as HTMLElement;
const selected = (name: string) => tab(name).getAttribute("aria-selected");

beforeEach(() => {
  state.width = 390;
  vi.stubEnv("EXPO_PUBLIC_DESIGN_MIX", "guideRatingScore");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("My Rating Score across the desktop line (1024)", () => {
  it("guide > What you get picked at 390, then 1280 wide and back > What you get is still the tab", () => {
    const page = drawScore(390);
    fireEvent.click(tab("What you get"));
    expect(selected("What you get")).toBe("true");

    page.resizeTo(1280);
    expect(screen.queryByTestId("score-guide-screen")).toBeNull();
    expect(screen.queryAllByRole("tab")).toHaveLength(0);

    page.resizeTo(390);
    expect(selected("What you get")).toBe("true");
    expect(selected("Earn more points")).toBe("false");
    expect(screen.getByTestId("score-guide-perks-Bronze")).toBeTruthy();
    expect(screen.queryByTestId("score-guide-todo")).toBeNull();
  });

  it("guide > a visit that starts at 1280, then 390 wide > the guide opens on Earn more points, as today", () => {
    const page = drawScore(1280);
    expect(screen.queryByTestId("score-guide-screen")).toBeNull();

    page.resizeTo(390);
    expect(selected("Earn more points")).toBe("true");
    expect(screen.getByTestId("score-guide-todo")).toBeTruthy();
  });
});
