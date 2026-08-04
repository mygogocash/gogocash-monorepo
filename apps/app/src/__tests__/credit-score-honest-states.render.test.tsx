import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Same seam the sibling credit-score render test mocks: AccountPageShell reaches
// expo-localization, which touches a native global happy-dom does not provide.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const ratingState = vi.hoisted(() => ({
  current: {
    viewModel: null as unknown,
    status: "ready" as "idle" | "loading" | "error" | "ready",
    error: null as unknown,
    retry: () => undefined,
  },
}));

vi.mock("@mobile/rating/useUserRating", () => ({
  useUserRating: () => ratingState.current,
}));

import { mapRatingToViewModel } from "@mobile/rating/mapRatingToViewModel";
import { CustomerCreditScoreScreen } from "@mobile/screens/CustomerCreditScoreScreen";

/*
 * CustomerCreditScoreScreen destructures only `viewModel` from useUserRating and
 * drops `status`/`error`. `mapRatingToViewModel(null)` returns FALLBACK, which is
 * the webCreditScorePage DESIGN-PARITY DEMO — score 160, tier Bronze, and
 * "Email verified" / "Phone verified" in completeRows.
 *
 * So while the request is in flight, or after it fails, every member is shown a
 * stranger's score and two verification ticks they may never have earned, with
 * nothing on screen saying the data did not load. That is a truthfulness defect,
 * not a loading-polish one — the screen is live (EXPO_PUBLIC_ENABLE_CREDIT_SCORE
 * is default-on; see credit-score-flag.test.ts "#959 Phase 4 — launched").
 *
 * Scope note: `idle` is deliberately NOT covered. It means the query never ran
 * (no session, or accountDataSource !== "backend"), which is the intended
 * design-parity demo mode that customer-credit-score.render.test.tsx relies on.
 */
const DEMO_SCORE = "160";
const DEMO_TIER = "Bronze";
// ScoreRow renders the tick and the label as two children of one <Text>, so the
// node's text is "✅ Email verified". An exact-string query silently misses it
// and the assertion passes without checking anything — use a substring matcher.
const DEMO_EARNED_TICK = /Email verified/;

beforeEach(() => {
  ratingState.current = {
    viewModel: mapRatingToViewModel(null),
    status: "ready",
    error: null,
    retry: () => undefined,
  };
});

describe("credit score > while the rating request is loading", () => {
  beforeEach(() => {
    ratingState.current = { ...ratingState.current, status: "loading" };
  });

  it("does not present the demo score as the member's own", () => {
    render(createElement(CustomerCreditScoreScreen));
    expect(screen.queryByText(DEMO_SCORE)).toBeNull();
  });

  it("does not show verification ticks the member may not have earned", () => {
    render(createElement(CustomerCreditScoreScreen));
    expect(screen.queryByText(DEMO_EARNED_TICK)).toBeNull();
  });

  it("tells the member the score is still loading", () => {
    render(createElement(CustomerCreditScoreScreen));
    expect(screen.getByRole("status")).toBeTruthy();
  });
});

describe("credit score > when the rating request fails", () => {
  beforeEach(() => {
    ratingState.current = {
      ...ratingState.current,
      status: "error",
      error: new Error("network down"),
    };
  });

  it("does not fall back to demo data dressed as the member's score", () => {
    render(createElement(CustomerCreditScoreScreen));
    expect(screen.queryByText(DEMO_SCORE)).toBeNull();
    expect(screen.queryByText(DEMO_TIER)).toBeNull();
  });

  it("says the score could not be loaded", () => {
    render(createElement(CustomerCreditScoreScreen));
    expect(screen.getByText(/could not load/i)).toBeTruthy();
  });

  it("offers a retry the member can actually press", () => {
    const retry = vi.fn();
    ratingState.current = { ...ratingState.current, retry };
    render(createElement(CustomerCreditScoreScreen));

    const button = screen.getByRole("button", { name: /try again/i });
    button.click();

    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe("credit score > when the rating request succeeds", () => {
  it("still renders the real score, so the guard is not just hiding the page", () => {
    // Over-correction guard: an implementation that renders nothing would pass
    // every assertion above and ship a permanently blank screen.
    ratingState.current = {
      ...ratingState.current,
      status: "ready",
      viewModel: mapRatingToViewModel({
        score: 412,
        max_score: 1000,
        tier: "Silver",
        next_tier: "Gold",
        points_to_next: 88,
        breakdown: {
          conversion_count: 3,
          total_spend: 5200,
          referral_count: 1,
          account_age_days: 120,
          final_score: 412,
        },
        verification: {
          email_verified: true,
          phone_verified: false,
          profile_complete: false,
        },
        monthly: { spend: 5200, transactions: 3 },
      } as never),
    };

    render(createElement(CustomerCreditScoreScreen));

    expect(screen.getByText("412")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

/*
 * The "Rating streak" card was pure fiction. It mapped over a literal [1, 2, 3]
 * and hard-coded `month === 2` as "🔥 In progress", so EVERY member saw the same
 * three months with the second one already under way.
 *
 * Nothing backed it: UserRatingResponse has no streak field, and "streak" does
 * not appear anywhere in apps/api/src. `streakSubtitle` is tier-progress copy
 * ("Hold Silver or higher for 3 months in a row"), not a measurement.
 *
 * Deleted rather than restyled. #1426 asks for the page to be redesigned, and
 * the one thing that must not happen is fiction rendered more attractively —
 * so the card goes until real streak tracking exists to feed it.
 */
describe("credit score > the fabricated rating streak", () => {
  const readyWithRealData = () => {
    ratingState.current = {
      ...ratingState.current,
      status: "ready",
      viewModel: mapRatingToViewModel({
        score: 412,
        max_score: 1000,
        tier: "Silver",
        next_tier: "Gold",
        points_to_next: 88,
        breakdown: {
          conversion_count: 3,
          total_spend: 5200,
          referral_count: 1,
          account_age_days: 120,
          final_score: 412,
        },
        verification: {
          email_verified: true,
          phone_verified: false,
          profile_complete: false,
        },
        monthly: { spend: 5200, transactions: 3 },
      } as never),
    };
  };

  it("is not rendered, because no streak is measured anywhere", () => {
    readyWithRealData();
    render(createElement(CustomerCreditScoreScreen));

    expect(screen.queryByText(/Rating streak/i)).toBeNull();
  });

  it("shows no month timeline invented from a literal array", () => {
    readyWithRealData();
    render(createElement(CustomerCreditScoreScreen));

    // queryAllByText, not queryByText: each month appeared twice (dot track and
    // row list), and the single-element query throws on multiplicity instead of
    // reporting the count — a confusing failure for the case being fixed.
    expect(screen.queryAllByText(/Month 1/i)).toHaveLength(0);
    expect(screen.queryAllByText(/Month 2/i)).toHaveLength(0);
    expect(screen.queryAllByText(/Month 3/i)).toHaveLength(0);
  });

  it("never tells a member a month is already in progress", () => {
    // The sharpest part of the defect: month 2 was hard-coded "In progress"
    // regardless of who was looking or what they had done.
    readyWithRealData();
    render(createElement(CustomerCreditScoreScreen));

    expect(screen.queryAllByText(/In progress/i)).toHaveLength(0);
    expect(screen.queryAllByText(/Locked/i)).toHaveLength(0);
  });

  it("keeps the rest of the page, so this is a deletion and not a blank screen", () => {
    readyWithRealData();
    render(createElement(CustomerCreditScoreScreen));

    expect(screen.getByText("412")).toBeTruthy();
    expect(screen.getByText(/Earn more points/i)).toBeTruthy();
  });
});
