import { describe, expect, it } from "vitest";

import {
  EVENT_METADATA,
  ONBOARDING_EXIT_ACTIONS,
  projectEventPayload,
  type OnboardingCompletedProps,
} from "../index";

/*
 * Welcome & Get started (v2) ends on one of two pinned actions: Get started
 * (guest Home) or I already have an account (sign-in). `exit_action` is how a
 * funnel tells them apart without a destination URL.
 */
describe("onboarding_completed exit_action contract", () => {
  it("names exactly the two pinned Welcome actions", () => {
    expect(ONBOARDING_EXIT_ACTIONS).toEqual(["get_started", "have_account"]);
  });

  it("types exit_action as the closed enum", () => {
    const getStarted: OnboardingCompletedProps = {
      duration_s: 9,
      steps_skipped: 1,
      exit_action: "get_started",
    };
    const haveAccount: OnboardingCompletedProps = {
      duration_s: 4,
      exit_action: "have_account",
    };
    const invalid: OnboardingCompletedProps = {
      duration_s: 1,
      // @ts-expect-error — only the two pinned actions are valid.
      exit_action: "skip",
    };
    // @ts-expect-error — every completion names how the member left.
    const missing: OnboardingCompletedProps = { duration_s: 1 };
    expect([getStarted, haveAccount, invalid, missing]).toHaveLength(4);
  });

  it("is an active client event, so the Welcome producer is not dropped as planned", () => {
    for (const name of [
      "onboarding_started",
      "onboarding_step_viewed",
      "onboarding_completed",
      "onboarding_abandoned",
    ] as const) {
      expect(EVENT_METADATA[name]).toMatchObject({
        source: "client",
        lifecycle: "active",
        pii: "none",
      });
    }
  });

  it("projects exit_action and drops anything the schema does not name", () => {
    expect(
      projectEventPayload(
        "onboarding_completed",
        {
          duration_s: 12,
          steps_skipped: 0,
          exit_action: "have_account",
          brand_count: 220,
          href: "/login",
        },
        { side: "client" },
      ),
    ).toEqual({
      duration_s: 12,
      steps_skipped: 0,
      exit_action: "have_account",
    });
  });
});
