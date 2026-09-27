import { createElement } from "react";
import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * /onboarding holds the first-run consent alert (brief §5), but only while it
 * is the focused screen. A copy left in the stack under another screen (a
 * double navigation) must not hold the alert and the push pre-prompt for the
 * rest of the session. The intro is still being decided here, so only the
 * brand ground renders: the hold covers that window too.
 */

vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useFocusEffect: (await import("@mobile/test-support/routeFocusStub"))
    .useFocusEffectStub,
}));

vi.mock("@mobile/onboarding/useOnboardingExperience", () => ({
  useOnboardingExperience: () => null,
}));

import OnboardingRoute from "../../app/onboarding";
import {
  isConsentPromptBlocked,
  resetConsentPromptBlockersForTests,
} from "@mobile/pdpa/consentPromptBlockers";
import {
  resetRouteFocusForTests,
  setRouteFocusedForTests,
} from "@mobile/test-support/routeFocusStub";

beforeEach(() => {
  resetConsentPromptBlockersForTests();
  resetRouteFocusForTests();
});

describe("/onboarding consent-alert hold", () => {
  it("holds while focused, including while the intro is decided", () => {
    render(createElement(OnboardingRoute));
    expect(screen.getByTestId("onboarding-deciding")).toBeTruthy();
    expect(isConsentPromptBlocked()).toBe(true);
  });

  it("a copy left in the stack under another screen stops holding until it is focused again", () => {
    const view = render(createElement(OnboardingRoute));
    act(() => setRouteFocusedForTests(false));
    expect(isConsentPromptBlocked()).toBe(false);
    act(() => setRouteFocusedForTests(true));
    expect(isConsentPromptBlocked()).toBe(true);
    view.unmount();
    expect(isConsentPromptBlocked()).toBe(false);
  });

  it("mounted blurred (pushed under the current screen) > never holds", () => {
    act(() => setRouteFocusedForTests(false));
    render(createElement(OnboardingRoute));
    expect(isConsentPromptBlocked()).toBe(false);
  });
});
