import { describe, expect, it } from "vitest";

import {
  resolveLaunchVariant,
  type LaunchVariantInput,
} from "@mobile/launch/launchVariant";

/*
 * Brief §2.1, one row per test. The rows are checked in order, so each test
 * starts from a first-run device (which would otherwise play the intro) and
 * changes exactly the input its row is about.
 */
function firstRun(
  overrides: Partial<LaunchVariantInput> = {},
): LaunchVariantInput {
  return {
    buildFlagEnabled: true,
    platform: "ios",
    remoteFlag: "on",
    deepLink: false,
    decisionTimedOut: false,
    sessionReady: true,
    isAuthed: false,
    onboardingSeen: false,
    introStarted: false,
    ...overrides,
  };
}

describe("resolveLaunchVariant", () => {
  it("baseline > given a signed-out device that never saw onboarding or the intro > then plays the intro", () => {
    expect(resolveLaunchVariant(firstRun())).toEqual({
      variant: "intro",
      reason: "first_run",
    });
  });

  it("row 1 > given the build flag off > then renders nothing", () => {
    expect(resolveLaunchVariant(firstRun({ buildFlagEnabled: false }))).toEqual(
      {
        variant: "none",
      },
    );
  });

  it("row 1 > given web > then renders nothing, whatever else is true", () => {
    expect(resolveLaunchVariant(firstRun({ platform: "web" }))).toEqual({
      variant: "none",
    });
  });

  it("row 2 > given the remote flag off > then renders nothing", () => {
    expect(resolveLaunchVariant(firstRun({ remoteFlag: "off" }))).toEqual({
      variant: "none",
    });
  });

  it("row 2 > decides on the first render — no read is awaited for a killed launch", () => {
    expect(
      resolveLaunchVariant(
        firstRun({
          remoteFlag: "off",
          sessionReady: false,
          onboardingSeen: null,
          introStarted: null,
        }),
      ),
    ).toEqual({ variant: "none" });
  });

  it("row 2 > while the device read of the last-seen value is pending > then it waits (null): an off must never flash a launch", () => {
    expect(resolveLaunchVariant(firstRun({ remoteFlag: null }))).toBeNull();
    // Not even a deep link or a member decides ahead of the kill switch.
    expect(
      resolveLaunchVariant(firstRun({ remoteFlag: null, deepLink: true })),
    ).toBeNull();
    expect(
      resolveLaunchVariant(firstRun({ remoteFlag: null, isAuthed: true })),
    ).toBeNull();
  });

  it("row 2 > given the read still pending at the 700 ms cap > then it reads as the default on and the other rows decide", () => {
    expect(
      resolveLaunchVariant(
        firstRun({ remoteFlag: null, decisionTimedOut: true }),
      ),
    ).toEqual({ variant: "intro", reason: "first_run" });
    expect(
      resolveLaunchVariant(
        firstRun({ remoteFlag: null, decisionTimedOut: true, isAuthed: true }),
      ),
    ).toEqual({ variant: "minimal", reason: "signed_in" });
  });

  it("row 3 > given a deep link > then the minimal launch, before any read resolves", () => {
    expect(
      resolveLaunchVariant(
        firstRun({
          deepLink: true,
          sessionReady: false,
          onboardingSeen: null,
          introStarted: null,
        }),
      ),
    ).toEqual({ variant: "minimal", reason: "deep_link" });
  });

  it("row 4 > given the session still unread when the 700 ms cap passes > then minimal, slow_decision", () => {
    expect(
      resolveLaunchVariant(
        firstRun({ sessionReady: false, decisionTimedOut: true }),
      ),
    ).toEqual({ variant: "minimal", reason: "slow_decision" });
  });

  it("row 4 > given the device reads still pending at the cap > then minimal, slow_decision", () => {
    expect(
      resolveLaunchVariant(
        firstRun({ onboardingSeen: null, decisionTimedOut: true }),
      ),
    ).toEqual({ variant: "minimal", reason: "slow_decision" });
    expect(
      resolveLaunchVariant(
        firstRun({ introStarted: null, decisionTimedOut: true }),
      ),
    ).toEqual({ variant: "minimal", reason: "slow_decision" });
  });

  it("row 4 > before the cap > then it waits (null) rather than guessing", () => {
    expect(resolveLaunchVariant(firstRun({ sessionReady: false }))).toBeNull();
    expect(resolveLaunchVariant(firstRun({ onboardingSeen: null }))).toBeNull();
    expect(resolveLaunchVariant(firstRun({ introStarted: null }))).toBeNull();
  });

  it("row 5 > given a signed-in member > then minimal, without waiting on the device reads", () => {
    expect(
      resolveLaunchVariant(
        firstRun({ isAuthed: true, onboardingSeen: null, introStarted: null }),
      ),
    ).toEqual({ variant: "minimal", reason: "signed_in" });
  });

  it("row 5 > a session that resolves after the cap does not upgrade to signed_in", () => {
    expect(
      resolveLaunchVariant(
        firstRun({
          isAuthed: true,
          sessionReady: false,
          decisionTimedOut: true,
        }),
      ),
    ).toEqual({ variant: "minimal", reason: "slow_decision" });
  });

  it("row 7 > given a signed-out device that already saw onboarding > then minimal (owner decision 1)", () => {
    expect(resolveLaunchVariant(firstRun({ onboardingSeen: true }))).toEqual({
      variant: "minimal",
      reason: "signed_out_returning",
    });
  });

  it("row 7 > a returning device decides without waiting for the intro key", () => {
    expect(
      resolveLaunchVariant(
        firstRun({ onboardingSeen: true, introStarted: null }),
      ),
    ).toEqual({ variant: "minimal", reason: "signed_out_returning" });
  });

  it("row 6 > given the intro already started on this install (OTA reload, crash) > then minimal, never a replay", () => {
    expect(resolveLaunchVariant(firstRun({ introStarted: true }))).toEqual({
      variant: "minimal",
      reason: "first_run",
    });
  });

  it("row 8 > given the remote flag minimal on a first run > then minimal, first_run", () => {
    expect(resolveLaunchVariant(firstRun({ remoteFlag: "minimal" }))).toEqual({
      variant: "minimal",
      reason: "first_run",
    });
  });

  it("row 8 > remote minimal leaves every other row as it was", () => {
    expect(
      resolveLaunchVariant(firstRun({ remoteFlag: "minimal", isAuthed: true })),
    ).toEqual({ variant: "minimal", reason: "signed_in" });
  });
});
