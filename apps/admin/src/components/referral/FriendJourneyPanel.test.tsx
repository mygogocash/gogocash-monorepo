// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import FriendJourneyPanel from "@/components/referral/FriendJourneyPanel";
import type { ReferralJourney } from "@/types/adminModules";

/**
 * How one invited friend got here (A2).
 *
 * The receipt beside it says what they earned. This says how they arrived.
 */
const ALL_STEPS = [
  "link_opened",
  "inviter_shown",
  "consent_shown",
  "consent_declined",
  "consent_accepted",
  "signup_started",
  "signup_completed",
];

function journey(extra: Partial<ReferralJourney> = {}): ReferralJourney {
  return {
    consentGranted: true,
    convertedAt: "2026-09-10T02:03:00.000Z",
    device: "iphone",
    firstSeenAt: "2026-09-10T02:00:00.000Z",
    lastSeenAt: "2026-09-10T02:03:00.000Z",
    linkShape: "ref",
    referralCode: "K7M2QX",
    stoppedAt: "signup_completed",
    steps: ALL_STEPS.map((step) => ({
      reached: true,
      reachedAt: "2026-09-10T02:00:00.000Z",
      step,
    })),
    ...extra,
  };
}

afterEach(cleanup);

describe("FriendJourneyPanel", () => {
  it("given nothing recorded > then it says so plainly instead of showing an empty frame", () => {
    render(<FriendJourneyPanel journeys={[]} />);

    expect(screen.getByText(/No invite trail was recorded/i)).toBeTruthy();
  });

  it("given a journey > then every step appears in plain words", () => {
    render(<FriendJourneyPanel journeys={[journey()]} />);

    expect(screen.getByText("Opened the link")).toBeTruthy();
    expect(screen.getByText("Created an account")).toBeTruthy();
  });

  it("given a journey > then it names the invite and the device", () => {
    render(<FriendJourneyPanel journeys={[journey()]} />);

    expect(screen.getByText("K7M2QX")).toBeTruthy();
    expect(screen.getByText(/iPhone/)).toBeTruthy();
  });

  /*
   * A step that happened but has no time is the ordinary state for a friend who
   * declined the banner: we know they got there, we did not keep when. Showing
   * a dash is honest; showing a time we do not have is not.
   */
  it("given a reached step with no time > then it shows a dash, not a guess", () => {
    const steps = ALL_STEPS.map((step) => ({
      reached: step === "link_opened",
      reachedAt: null,
      step,
    }));
    render(<FriendJourneyPanel journeys={[journey({ steps })]} />);

    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("given a friend who refused tracking > then the panel says the trail is untimed", () => {
    render(
      <FriendJourneyPanel journeys={[journey({ consentGranted: false })]} />,
    );

    expect(screen.getByText(/did not agree to be followed/i)).toBeTruthy();
  });

  it("given two landings > then both are shown", () => {
    render(
      <FriendJourneyPanel
        journeys={[journey(), journey({ referralCode: "AAAAAA" })]}
      />,
    );

    expect(screen.getByText("K7M2QX")).toBeTruthy();
    expect(screen.getByText("AAAAAA")).toBeTruthy();
  });
});
