import { createElement } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * My Rating Score in motion (owner ask, 2026-10-23: "add movement or animation
 * to drive dopamine and excitement"): the meter sweeps up while the score
 * counts, the level and distance lines rise in, the to-do bars fill, and
 * reaching a new level is celebrated once with the success haptic.
 */

/** Flip Reduce Motion per test; the app's own hook reads the OS setting asynchronously. */
const motionState = vi.hoisted(() => ({ reduced: false }));
vi.mock("@mobile/hooks/useReducedMotion", () => ({ useReducedMotion: () => motionState.reduced }));

const haptic = vi.hoisted(() => ({ playHaptic: vi.fn() }));
vi.mock("@mobile/lib/hapticMoment", () => haptic);

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { mapRatingToViewModel } from "@mobile/rating/mapRatingToViewModel";
import { ScoreGuide, type ScoreGuideProps } from "@mobile/screens/guide/score/ScoreGuide";
import { SCORE_TIER_SEEN_KEY_PREFIX, setScoreTierSeenStoreForTests } from "@mobile/screens/guide/score/scoreLevelUp";

function memoryStore(seed: Record<string, string> = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

function props(overrides: Partial<ScoreGuideProps> = {}): ScoreGuideProps {
  return {
    onBack: vi.fn(),
    onGo: vi.fn(),
    onInvite: vi.fn(),
    onRetry: vi.fn(),
    status: "ready",
    view: mapRatingToViewModel(null),
    ...overrides,
  };
}

/** The fallback view (160, Bronze) moved up to Silver. */
const silver = () => ({ ...mapRatingToViewModel(null), nextTier: "Gold", pointsToNext: 251, score: 250, tier: "Silver" });

beforeEach(() => {
  motionState.reduced = false;
  haptic.playHaptic.mockClear();
});

afterEach(() => setScoreTierSeenStoreForTests(null));

describe("My Rating Score · motion", () => {
  it("score > given Reduce Motion > then the final score shows at once and nothing celebrates", () => {
    motionState.reduced = true;
    render(createElement(ScoreGuide, props()));
    const frame = screen.getByTestId("score-guide-frame");
    expect(within(frame).getByTestId("score-gauge-score").textContent).toBe("160");
    expect(screen.queryByTestId("score-guide-confetti")).toBeNull();
  });

  it("score > given a fresh visit > then it counts up from 0 and lands on the member's score", async () => {
    render(createElement(ScoreGuide, props()));
    const score = screen.getByTestId("score-gauge-score");
    expect(score.textContent).toBe("0");
    // Screen readers get the final figure, never the steps.
    expect(score.getAttribute("aria-label")).toBe("160");
    await waitFor(() => expect(score.textContent).toBe("160"), { timeout: 3000 });
  });

  it("to-do bars > given this month's spend row > then its bar is a progress bar", () => {
    render(createElement(ScoreGuide, props()));
    expect(screen.getByTestId("score-guide-bar-Monthly spend ≥ ฿3,000").getAttribute("role")).toBe("progressbar");
  });

  it("level up > given Bronze last seen and Silver now > then the banner, the confetti and one success haptic", async () => {
    const store = memoryStore({ [`${SCORE_TIER_SEEN_KEY_PREFIX}acc-1`]: "Bronze" });
    setScoreTierSeenStoreForTests(store);
    render(createElement(ScoreGuide, props({ accountId: "acc-1", view: silver() })));
    const banner = await screen.findByTestId("score-guide-level-up");
    expect(banner.textContent).toBe("You reached Silver!");
    expect(screen.getByTestId("score-guide-confetti")).toBeTruthy();
    expect(haptic.playHaptic).toHaveBeenCalledTimes(1);
    expect(haptic.playHaptic).toHaveBeenCalledWith("rewardLanded");
    expect(store.data.get(`${SCORE_TIER_SEEN_KEY_PREFIX}acc-1`)).toBe("Silver");
  });

  it("level up > given the same level as last time > then no banner and no haptic", async () => {
    const store = memoryStore({ [`${SCORE_TIER_SEEN_KEY_PREFIX}acc-1`]: "Bronze" });
    setScoreTierSeenStoreForTests(store);
    render(createElement(ScoreGuide, props({ accountId: "acc-1" })));
    // Let the store read settle before asserting silence.
    await waitFor(() => expect(store.data.get(`${SCORE_TIER_SEEN_KEY_PREFIX}acc-1`)).toBe("Bronze"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("score-guide-level-up")).toBeNull();
    expect(haptic.playHaptic).not.toHaveBeenCalled();
  });

  it("level up > given a first visit on this device > then it records the level without a party", async () => {
    const store = memoryStore();
    setScoreTierSeenStoreForTests(store);
    render(createElement(ScoreGuide, props({ accountId: "acc-1", view: silver() })));
    await waitFor(() => expect(store.data.get(`${SCORE_TIER_SEEN_KEY_PREFIX}acc-1`)).toBe("Silver"));
    expect(screen.queryByTestId("score-guide-level-up")).toBeNull();
    expect(haptic.playHaptic).not.toHaveBeenCalled();
  });

  it("level up > given the demo ladder ('idle': no session yet or test data) > then nothing is recorded, so the real rating cannot fake a level-up", async () => {
    const store = memoryStore();
    setScoreTierSeenStoreForTests(store);
    render(createElement(ScoreGuide, props({ accountId: "acc-1", status: "idle" })));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(store.data.size).toBe(0);
    expect(haptic.playHaptic).not.toHaveBeenCalled();
  });

  it("level up > given no account (signed out or fixtures) > then nothing is read, written or celebrated", async () => {
    const store = memoryStore({ [`${SCORE_TIER_SEEN_KEY_PREFIX}`]: "Bronze" });
    setScoreTierSeenStoreForTests(store);
    render(createElement(ScoreGuide, props({ view: silver() })));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByTestId("score-guide-level-up")).toBeNull();
    expect(store.data.size).toBe(1);
  });
});
