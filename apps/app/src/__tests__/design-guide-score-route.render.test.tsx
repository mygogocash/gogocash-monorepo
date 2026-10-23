import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * My Rating Score, look B, wired to the real /credit-score page (owner,
 * 2026-10-16): on a phone with the mix on, the drawn page replaces today's;
 * wide screens and the mix off keep today's page. Its links go where today's do.
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() }));
const screenSize = vi.hoisted(() => ({ width: 390 }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: nav.back, canGoBack: () => true, navigate: vi.fn(), push: nav.push, replace: nav.replace }),
  };
});

import { CustomerCreditScoreScreen } from "@mobile/screens/CustomerCreditScoreScreen";

function renderScore() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(createElement(QueryClientProvider, { client: queryClient }, createElement(CustomerCreditScoreScreen)));
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideRatingScore";
  screenSize.width = 390;
  nav.back.mockReset();
  nav.push.mockReset();
  nav.replace.mockReset();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("My Rating Score · look B on the real page", () => {
  it("page > given the mix on a phone > shows the drawn page instead of today's", () => {
    renderScore();
    expect(screen.getByTestId("score-guide-screen")).toBeTruthy();
  });

  it("page > given the mix off > keeps today's page", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    renderScore();
    expect(screen.queryByTestId("score-guide-screen")).toBeNull();
  });

  it("page > given a wide screen > keeps today's page", () => {
    screenSize.width = 1280;
    renderScore();
    expect(screen.queryByTestId("score-guide-screen")).toBeNull();
  });

  it("links > given Back and Invite friends > Back goes back, the invite row opens the invite page", () => {
    renderScore();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("link", { name: "Invite friends" }));
    expect(nav.push).toHaveBeenCalledWith("/referral");
  });

  it("links > given a to-do row's button > it opens today's destination for that row", () => {
    renderScore();
    fireEvent.click(screen.getByRole("link", { name: "Complete profile" }));
    expect(nav.push).toHaveBeenCalledWith("/profile/info");
  });
});
