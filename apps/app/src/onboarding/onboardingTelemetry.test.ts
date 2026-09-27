import { describe, expect, it } from "vitest";

import {
  ONBOARDING_ABANDON_AFTER_MS,
  createOnboardingSession,
  type OnboardingEmit,
} from "@mobile/onboarding/onboardingTelemetry";

/*
 * The four onboarding_* events (brief §9). They go through the typed bus, so
 * consent still decides whether anything leaves the device: before the member
 * answers the consent prompt, which is the whole first Welcome, they are
 * dropped by design (D8). The session object only decides WHAT to send.
 */
function harness(stepNames: readonly string[] = ["hook", "how_it_works", "golink"]) {
  const sent: { event: string; payload: Record<string, unknown> }[] = [];
  let clock = 1_000_000;
  const emit: OnboardingEmit = (event, payload) => {
    sent.push({ event, payload: payload as Record<string, unknown> });
  };
  const session = createOnboardingSession({
    variant: "welcome_v2",
    entryPoint: "first_launch",
    stepNames,
    emit,
    now: () => clock,
  });
  return {
    sent,
    session,
    advance(ms: number) {
      clock += ms;
    },
  };
}

describe("onboarding session telemetry", () => {
  it("given the Welcome mounts > then onboarding_started names the entry point and variant", () => {
    const { sent, session } = harness();
    session.start();
    session.start();
    expect(sent).toEqual([
      {
        event: "onboarding_started",
        payload: { entry_point: "first_launch", variant: "welcome_v2" },
      },
    ]);
  });

  it("given each slide settles > then onboarding_step_viewed carries its index, name and the total", () => {
    const { sent, session } = harness();
    session.start();
    session.stepViewed(0);
    session.stepViewed(1);
    session.stepViewed(1); // the same slide settling twice is one view
    expect(sent.slice(1)).toEqual([
      {
        event: "onboarding_step_viewed",
        payload: { step_index: 0, step_name: "hook", total_steps: 3 },
      },
      {
        event: "onboarding_step_viewed",
        payload: { step_index: 1, step_name: "how_it_works", total_steps: 3 },
      },
    ]);
  });

  it("given Get started on the first slide > then completed says how long, which way out, and how many slides were never seen", () => {
    const { sent, session, advance } = harness();
    session.start();
    session.stepViewed(0);
    advance(4_400);
    session.complete("get_started");
    expect(sent.at(-1)).toEqual({
      event: "onboarding_completed",
      payload: { duration_s: 4, steps_skipped: 2, exit_action: "get_started" },
    });
  });

  it("given I already have an account after every slide > then nothing was skipped", () => {
    const { sent, session, advance } = harness();
    session.start();
    session.stepViewed(0);
    session.stepViewed(2);
    session.stepViewed(1);
    advance(12_600);
    session.complete("have_account");
    expect(sent.at(-1)).toEqual({
      event: "onboarding_completed",
      payload: { duration_s: 13, steps_skipped: 0, exit_action: "have_account" },
    });
  });

  it("given a double tap on the exit > then completed is sent once", () => {
    const { sent, session } = harness();
    session.start();
    session.complete("get_started");
    session.complete("have_account");
    expect(sent.filter((entry) => entry.event === "onboarding_completed")).toHaveLength(1);
  });

  it("given the app came back after 30 s or more in the background > then abandoned names the last slide", () => {
    const { sent, session, advance } = harness();
    session.start();
    session.stepViewed(1);
    advance(5_000);
    session.backgrounded();
    advance(ONBOARDING_ABANDON_AFTER_MS);
    session.foregrounded();
    expect(sent.at(-1)).toEqual({
      event: "onboarding_abandoned",
      payload: {
        last_step_name: "how_it_works",
        duration_s: 35,
        abandon_reason: "backgrounded",
      },
    });
  });

  it("given a short trip to the background > then nothing is abandoned", () => {
    const { sent, session, advance } = harness();
    session.start();
    session.stepViewed(0);
    session.backgrounded();
    advance(ONBOARDING_ABANDON_AFTER_MS - 1);
    session.foregrounded();
    expect(sent.map((entry) => entry.event)).not.toContain("onboarding_abandoned");
  });

  it("given the screen goes away without an exit (a deep link, a crash-free kill) > then it is abandoned once, and never after completing", () => {
    const left = harness();
    left.session.start();
    left.session.stepViewed(0);
    left.session.left();
    left.session.left();
    expect(
      left.sent.filter((entry) => entry.event === "onboarding_abandoned").map((entry) => entry.payload.abandon_reason),
    ).toEqual(["left_screen"]);

    const done = harness();
    done.session.start();
    done.session.complete("get_started");
    done.session.left();
    expect(done.sent.map((entry) => entry.event)).not.toContain("onboarding_abandoned");
  });

  it("given a member who paused, came back and then finished > then both are recorded, abandoned first", () => {
    const { sent, session, advance } = harness();
    session.start();
    session.stepViewed(0);
    session.backgrounded();
    advance(ONBOARDING_ABANDON_AFTER_MS + 1);
    session.foregrounded();
    session.complete("get_started");
    expect(sent.map((entry) => entry.event)).toEqual([
      "onboarding_started",
      "onboarding_step_viewed",
      "onboarding_abandoned",
      "onboarding_completed",
    ]);
  });

  it("never sends a URL or a free-text field", () => {
    const { sent, session, advance } = harness();
    session.start();
    session.stepViewed(0);
    session.backgrounded();
    advance(ONBOARDING_ABANDON_AFTER_MS);
    session.foregrounded();
    session.complete("get_started");
    for (const { payload } of sent) {
      for (const value of Object.values(payload)) {
        expect(String(value)).not.toMatch(/https?:|\//);
      }
    }
  });
});
