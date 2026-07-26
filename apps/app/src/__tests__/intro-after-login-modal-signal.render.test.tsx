import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IntroAfterLoginModal } from "@mobile/components/IntroAfterLoginModal";
import {
  isIntroModalOnScreen,
  markIntroModalPending,
  resetIntroModalSessionForTests,
} from "@mobile/features/introModal/introModalSession";
import { webIntroModal } from "@mobile/design/webDesignParity";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

// The app-open popup yields to this modal by reading isIntroModalOnScreen().
// That signal is only true if IntroAfterLoginModal actually publishes it —
// without this wiring the two overlays would collide on screen.
describe("IntroAfterLoginModal > on-screen signal", () => {
  beforeEach(() => {
    resetIntroModalSessionForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetIntroModalSessionForTests();
  });

  function renderIntro() {
    return render(createElement(ThemeProvider, {}, createElement(IntroAfterLoginModal)));
  }

  it("given it mounts with a pending flag > then it publishes itself as on screen", () => {
    markIntroModalPending();

    renderIntro();

    expect(isIntroModalOnScreen()).toBe(true);
  });

  it("given nothing pending > then it never claims the screen", () => {
    renderIntro();

    expect(isIntroModalOnScreen()).toBe(false);
  });

  it("given the user closes it > then it releases the screen", () => {
    markIntroModalPending();
    renderIntro();

    fireEvent.click(screen.getByRole("button", { name: webIntroModal.closeLabel }));

    expect(isIntroModalOnScreen()).toBe(false);
  });

  it("given the 30s auto-dismiss elapses > then it releases the screen", () => {
    vi.useFakeTimers();
    markIntroModalPending();
    renderIntro();

    act(() => {
      vi.advanceTimersByTime(webIntroModal.autoDismissMs);
    });

    expect(isIntroModalOnScreen()).toBe(false);
  });

  it("given it unmounts while visible > then it releases the screen", () => {
    markIntroModalPending();
    const view = renderIntro();

    view.unmount();

    expect(isIntroModalOnScreen()).toBe(false);
  });
});
