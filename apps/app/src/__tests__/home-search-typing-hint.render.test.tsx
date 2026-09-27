import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  featured: [] as string[],
  topBrands: null as unknown,
  reduced: false,
}));

vi.mock("@mobile/account/useFeaturedSearch", () => ({
  useFeaturedSearchTerms: (fallback?: readonly string[]) =>
    state.featured.length > 0 ? state.featured : [...(fallback ?? [])],
}));
vi.mock("@mobile/account/customerAccountResource", () => ({
  useCustomerAccountResource: () => ({ data: state.topBrands, status: "ready", retry: vi.fn() }),
}));
vi.mock("@mobile/hooks/useReducedMotion", () => ({
  useReducedMotion: () => state.reduced,
}));

import {
  HomeSearchTypingHint,
  nextTypingStep,
  topBrandHintTerms,
  TYPING_HINT_TIMING,
} from "@mobile/screens/home/HomeSearchTypingHint";

describe("typing hint model", () => {
  it("types, holds, deletes, then advances", () => {
    expect(nextTypingStep("Klook", "", false)).toMatchObject({ text: "K", deleting: false });
    expect(nextTypingStep("Klook", "Klook", false)).toMatchObject({
      text: "Klook",
      deleting: true,
      delay: TYPING_HINT_TIMING.holdMs,
    });
    expect(nextTypingStep("Klook", "Klo", true)).toMatchObject({ text: "Kl", deleting: true });
    expect(nextTypingStep("Klook", "", true)).toMatchObject({ text: "", advance: true, deleting: false });
  });

  it("falls back to the admin Top Brands names, skipping disabled and duplicates", () => {
    expect(
      topBrandHintTerms({
        dataMobile: [
          { brand: "GoDaddy" },
          { brand: " Klook Travel " },
          { brand: "GoDaddy" },
          { brand: "Hidden", disabled: true },
          { brand: "" },
        ],
      }),
    ).toEqual(["GoDaddy", "Klook Travel"]);
    expect(topBrandHintTerms(null)).toEqual([]);
  });
});

describe("HomeSearchTypingHint", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state.featured = [];
    state.topBrands = null;
    state.reduced = false;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("types a real suggestion and is hidden from screen readers", () => {
    state.featured = ["Shopee"];
    render(<HomeSearchTypingHint style={null} />);
    const hint = screen.getByTestId("home-v2-search-hint");
    expect(hint.textContent).toBe("Find your next shop");
    expect(hint.getAttribute("aria-hidden")).toBe("true");
    // One typed character per tick (each tick schedules the next).
    for (let i = 0; i < 3; i += 1) {
      act(() => {
        vi.advanceTimersByTime(TYPING_HINT_TIMING.typeMs);
      });
    }
    expect(hint.textContent).toBe('Try "Sho"');
  });

  it("stays static under Reduce Motion and with nothing real to suggest", () => {
    state.featured = ["Shopee"];
    state.reduced = true;
    const view = render(<HomeSearchTypingHint style={null} />);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId("home-v2-search-hint").textContent).toBe("Find your next shop");

    state.reduced = false;
    state.featured = [];
    view.rerender(<HomeSearchTypingHint style={null} />);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByTestId("home-v2-search-hint").textContent).toBe("Find your next shop");
  });
});
