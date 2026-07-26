import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  consumeAppOpenPopupSlot,
  resetAppOpenPopupSessionForTests,
} from "@mobile/features/appOpenPopup/appOpenPopupSession";
import {
  consumeIntroModalPending,
  isIntroModalOnScreen,
  markIntroModalPending,
  resetIntroModalSessionForTests,
  setIntroModalOnScreen,
  subscribeIntroModal,
} from "@mobile/features/introModal/introModalSession";

describe("appOpenPopupSession", () => {
  beforeEach(() => {
    resetAppOpenPopupSessionForTests();
  });

  it("given a fresh session > then the first caller claims the slot", () => {
    expect(consumeAppOpenPopupSlot()).toBe(true);
  });

  it("given the slot was already claimed > then every later caller is refused", () => {
    consumeAppOpenPopupSlot();

    expect(consumeAppOpenPopupSlot()).toBe(false);
    expect(consumeAppOpenPopupSlot()).toBe(false);
  });
});

// The app-open popup and IntroAfterLoginModal are both launch-time overlays on
// the home screen. The popup YIELDS: it stays off-screen while the intro modal
// is pending or visible, and takes the screen once the intro is gone. That
// needs a signal, which lives beside the intro modal's existing session flag.
describe("introModalSession > on-screen signal", () => {
  beforeEach(() => {
    resetIntroModalSessionForTests();
  });

  it("given nothing pending and nothing shown > then the intro modal is not on screen", () => {
    expect(isIntroModalOnScreen()).toBe(false);
  });

  it("given sign-in marked it pending > then it counts as on screen before it mounts", () => {
    markIntroModalPending();

    expect(isIntroModalOnScreen()).toBe(true);
  });

  it("given the modal consumed pending and published itself visible > then it is still on screen", () => {
    markIntroModalPending();
    consumeIntroModalPending();
    setIntroModalOnScreen(true);

    expect(isIntroModalOnScreen()).toBe(true);
  });

  it("given the modal published itself hidden > then it is no longer on screen", () => {
    markIntroModalPending();
    consumeIntroModalPending();
    setIntroModalOnScreen(true);
    setIntroModalOnScreen(false);

    expect(isIntroModalOnScreen()).toBe(false);
  });

  it("given a subscriber > then it is notified when the modal appears and disappears", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeIntroModal(listener);

    setIntroModalOnScreen(true);
    setIntroModalOnScreen(false);

    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    setIntroModalOnScreen(true);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("given the same visibility is published twice > then subscribers are not woken for a no-op", () => {
    const listener = vi.fn();
    subscribeIntroModal(listener);

    setIntroModalOnScreen(true);
    setIntroModalOnScreen(true);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("given sign-in marks it pending > then subscribers are notified so the popup can stand down", () => {
    const listener = vi.fn();
    subscribeIntroModal(listener);

    markIntroModalPending();

    expect(listener).toHaveBeenCalledTimes(1);
  });
});
