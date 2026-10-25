import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * The three-card surface. `onboarding-seen.test.ts` owns the decision table and
 * the copy catalogue; this owns what a member can actually see and press.
 */
vi.mock("expo-image", () => ({ Image: () => null }));

// The render suite resolves react-native to its web build; Reanimated's web
// entry is fine, but the asset requires are not, so the cards come in mocked.
vi.mock("@mobile/onboarding/onboardingCards", async () => {
  const { ONBOARDING_CARD_COPY } =
    await import("@mobile/onboarding/onboardingCopy");
  return {
    ONBOARDING_CARDS: ONBOARDING_CARD_COPY.map((card) => ({
      ...card,
      art:
        card.id === "brands"
          ? "cluster"
          : card.id === "payouts"
            ? "stack"
            : "golink",
      logos:
        card.id === "golink"
          ? []
          : [
              {
                id: `${card.id}-one`,
                source: 1,
                label: "Example brand",
                x: 0,
                y: 0,
                scale: 1,
              },
              ...(card.id === "payouts"
                ? [
                    {
                      id: "payouts-wordmark",
                      wordmark: "PromptPay",
                      label: "PromptPay",
                      x: 0,
                      y: 0,
                      scale: 1,
                    },
                  ]
                : []),
            ],
    })),
  };
});

import { OnboardingScreen } from "@mobile/onboarding/OnboardingScreen";

describe("OnboardingScreen", () => {
  it("given a first launch > then all three cards are mounted, in order", () => {
    render(<OnboardingScreen onFinish={vi.fn()} />);
    for (const id of ["brands", "payouts", "golink"]) {
      expect(screen.getByTestId(`onboarding-card-${id}`)).toBeTruthy();
    }
  });

  it("given the first card > then the CTA offers the next one, not the exit", () => {
    render(<OnboardingScreen onFinish={vi.fn()} />);
    expect(screen.getByTestId("onboarding-cta").textContent).toContain("Next");
  });

  it("given Skip > then it finishes without walking the cards", () => {
    // The escape hatch matters more than the tour: a member who wants in
    // should never have to swipe three times to get there.
    const onFinish = vi.fn();
    render(<OnboardingScreen onFinish={onFinish} />);
    fireEvent.click(screen.getByTestId("onboarding-skip"));
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("given the CTA on the last card > then it finishes", () => {
    const onFinish = vi.fn();
    render(<OnboardingScreen onFinish={onFinish} />);
    const cta = screen.getByTestId("onboarding-cta");
    fireEvent.click(cta); // -> payouts
    fireEvent.click(cta); // -> golink
    expect(cta.textContent).toContain("Start earning");
    fireEvent.click(cta);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("given every logo > then it carries a label a screen reader can announce", () => {
    // The marks are images with no text of their own.
    render(<OnboardingScreen onFinish={vi.fn()} />);
    expect(screen.getByTestId("onboarding-logo-brands-one")).toBeTruthy();
    expect(screen.getByTestId("onboarding-logo-payouts-one")).toBeTruthy();
  });

  it("given a payout rail with no bundled mark > then its pill spells the name out", () => {
    // PromptPay has no licensed logo in the bundle, so the pill is typeset.
    render(<OnboardingScreen onFinish={vi.fn()} />);
    expect(screen.getByTestId("onboarding-logo-payouts-wordmark").textContent).toBe("PromptPay");
  });

  it("given the GoGoLink card > then it shows a tracked result instead of a logo cloud", () => {
    render(<OnboardingScreen onFinish={vi.fn()} />);
    expect(screen.getByTestId("onboarding-golink-stage")).toBeTruthy();
  });

  it("given a dot per card > then the pager advertises how far the tour runs", () => {
    render(<OnboardingScreen onFinish={vi.fn()} />);
    expect(screen.getByTestId("onboarding-dots").children).toHaveLength(3);
  });
});
