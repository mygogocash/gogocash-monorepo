import { createElement, type ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerProfileDetailScreen } from "@mobile/screens/CustomerProfileDetailScreen";

// Companion to the source-read `customer-profile-info-frame` suite, which could not
// see the defect this file exists for: the back bar is a `Link asChild` child, and
// expo-router THROWS ("You are passing an array of styles to a child of <Slot>") when
// that child's style is a raw array. Source assertions passed while the page was a
// blank error screen in the browser — only a real mount catches it.
const DEFAULT_WINDOW_WIDTH = window.innerWidth;
/** Under `desktopBreakpoint` (1024), or the phone-only back bar never renders. */
const PHONE_WIDTH = 393;

function setWindowWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
    writable: true,
  });
  window.dispatchEvent(new Event("resize"));
}

// ProfileInfoPanel -> ProfileHeroCard calls useToast(), so the mount needs the same
// provider AppProviders supplies in the real app.
function renderInfoScreen(): ReturnType<typeof render> {
  const element: ReactElement = createElement(CustomerProfileDetailScreen, {
    mode: "info",
  });
  return render(createElement(ToastProvider, {}, element));
}

describe("Personal Information frame (mounted)", () => {
  beforeEach(() => {
    setWindowWidth(PHONE_WIDTH);
  });

  afterEach(() => {
    setWindowWidth(DEFAULT_WINDOW_WIDTH);
  });

  it("phone frame > given the zeroed-gutter shell > then the page mounts and the back bar renders", () => {
    expect(() => renderInfoScreen()).not.toThrow();

    // Named for the page you are ON ("Personal Information", matching the menu row that
    // opens it) while still navigating BACK to /profile — the rename must not turn the
    // back link into a self-link.
    const backLink = screen.getByRole("link", { name: /personal information/i });
    expect(backLink.getAttribute("href")).toBe("/profile");
  });

  it("phone frame > given the mounted page > then the profile hero renders inside it", () => {
    renderInfoScreen();

    // The hero is what the sheet has to cover; if it stops mounting, the frame work
    // is wrapping nothing. Matched case-insensitively: the label renders as "User ID"
    // and is only uppercased by CSS `textTransform`.
    expect(screen.getByText(/user id/i)).toBeTruthy();
  });
});
