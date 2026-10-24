import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * "How it works" on the last first-launch card (design C1). A secondary text
 * link under the CTA that finishes onboarding exactly as the CTA does (the
 * device seen-flag written) and then opens /how-it-works. Behind the
 * `how-it-works-v1` UI flag, like every other way in.
 */
const state = vi.hoisted(() => ({
  flag: "off" as "off" | "on",
  replace: vi.fn(),
}));

vi.mock("expo-image", () => ({ Image: () => null }));

vi.mock("expo-router", () => ({
  useRouter: () => ({ back: vi.fn(), canGoBack: () => false, push: vi.fn(), replace: state.replace }),
}));

vi.mock("@mobile/analytics/uiFlags", () => ({
  getUiFlag: (_key: string, fallback: unknown) => fallback,
  useUiFlag: (key: string, fallback: unknown) => (key === "how-it-works-v1" ? state.flag : fallback),
}));

// The cards' WebP requires cannot load in the render suite (as onboarding-screen.render.test).
vi.mock("@mobile/onboarding/onboardingCards", async () => {
  const { ONBOARDING_CARD_COPY } = await import("@mobile/onboarding/onboardingCopy");
  return {
    ONBOARDING_CARDS: ONBOARDING_CARD_COPY.map((card) => ({
      ...card,
      art: card.id === "brands" ? "cluster" : card.id === "payouts" ? "stack" : "golink",
      logos: [],
    })),
  };
});

import OnboardingRoute from "../../app/onboarding";
import {
  ONBOARDING_SEEN_STORAGE_KEY,
  setOnboardingSeenStoreForTests,
} from "@mobile/onboarding/onboardingSeen";
import { OnboardingScreen } from "@mobile/onboarding/OnboardingScreen";

function walkToLastCard() {
  const cta = screen.getByTestId("onboarding-cta");
  fireEvent.click(cta); // -> payouts
  fireEvent.click(cta); // -> golink
  expect(cta.textContent).toContain("Start earning");
}

let stored: Map<string, string>;

beforeEach(() => {
  state.flag = "off";
  state.replace.mockReset();
  stored = new Map();
  setOnboardingSeenStoreForTests({
    getItem: (key) => stored.get(key) ?? null,
    setItem: (key, value) => {
      stored.set(key, value);
    },
  });
});

afterEach(() => {
  setOnboardingSeenStoreForTests(null);
});

describe("How GoGoCash works · onboarding entry", () => {
  it("screen > given the flag on > then the link shows only on the last card, under the CTA", () => {
    render(<OnboardingScreen onFinish={vi.fn()} onHowItWorks={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "How it works" })).toBeNull();
    walkToLastCard();
    const link = screen.getByRole("button", { name: "How it works" });
    const cta = screen.getByTestId("onboarding-cta");
    expect(cta.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("screen > given no handler > then the last card has no link", () => {
    render(<OnboardingScreen onFinish={vi.fn()} />);
    walkToLastCard();
    expect(screen.queryByRole("button", { name: "How it works" })).toBeNull();
  });

  it("route > given the flag on > then the link writes the seen flag, then opens How GoGoCash works", async () => {
    state.flag = "on";
    render(<OnboardingRoute />);
    walkToLastCard();
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "How it works" }));
    await waitFor(() => expect(state.replace).toHaveBeenCalledWith("/how-it-works"));
    expect(stored.get(ONBOARDING_SEEN_STORAGE_KEY)).toBe("1");
    expect(state.replace).toHaveBeenCalledTimes(1);
  });

  it("route > given the flag off > then the last card has only the CTA, which still finishes to Home", async () => {
    render(<OnboardingRoute />);
    walkToLastCard();
    expect(screen.queryByRole("button", { name: "How it works" })).toBeNull();
    fireEvent.click(screen.getByTestId("onboarding-cta"));
    await waitFor(() => expect(state.replace).toHaveBeenCalledWith("/"));
    expect(stored.get(ONBOARDING_SEEN_STORAGE_KEY)).toBe("1");
  });
});
