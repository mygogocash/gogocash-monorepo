import { createElement, type ReactElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@mobile/components/Toast";
import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";
import type { MobileSession } from "@mobile/auth/session";

const accountDataSource = vi.hoisted(() => ({ current: "backend" as string }));
const liveLinkedAccounts = vi.hoisted(() => ({
  current: [] as Array<{ id: string; masked: string }>,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: accountDataSource.current }),
}));

vi.mock("@mobile/account/useLinkedMyCashbackAccountRows", () => ({
  useLinkedMyCashbackAccountRows: () => liveLinkedAccounts.current,
}));

// ProfileInfoPanel (+ ProfileHeroCard) calls useToast(), so wrap in ToastProvider — the same
// provider AppProviders supplies in the real app (mirrors customer-profile-detail-validators).
function renderPanel(session: MobileSession = { username: "Mock User" }): ReturnType<typeof render> {
  const panel: ReactElement = createElement(ProfileInfoPanel, { session });
  return render(createElement(ToastProvider, {}, panel));
}

// Web parity: the Profile subpage shows two sections below personal info — the MyCashBack
// account linking block and the social-media linking block (ProfileDesktopPersonalPanel).
describe("ProfileInfoPanel — MyCashBack + social link sections (web parity)", () => {
  beforeEach(() => {
    accountDataSource.current = "backend";
    liveLinkedAccounts.current = [];
    vi.stubEnv("EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED", "true");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Issue #411: live sessions must show real contact fields, not mock.user@gogocash.test.
  it("profile > given backend session email/mobile > then Link Email / Phone show those values", () => {
    renderPanel({
      email: "jan.phatsar@gmail.com",
      mobile: "+66812345678",
      username: "Jan",
    });
    expect(screen.getByDisplayValue("jan.phatsar@gmail.com")).toBeTruthy();
    expect(screen.getByDisplayValue("+66812345678")).toBeTruthy();
    expect(screen.queryByDisplayValue("mock.user@gogocash.test")).toBeNull();
    expect(screen.queryByDisplayValue("+66123456789")).toBeNull();
  });

  // Issue #411, the path the reporter actually hits. useMobileSessionSnapshot
  // starts at null and resolves the session in an effect, and
  // CustomerProfileDetailScreen renders <ProfileInfoPanel session={session ?? {}} />
  // ungated — so the panel's FIRST render always sees an empty session and the
  // real one arrives on a later render, with no remount. Seeding these fields
  // from a one-shot useState initializer therefore freezes them at their
  // empty-session value forever. Passing a populated session straight in (the
  // test above) cannot catch that; this rerender can.
  it("profile > given the session hydrates after mount > then Link Email / Phone adopt the real values", () => {
    const { rerender } = renderPanel({});

    rerender(
      createElement(
        ToastProvider,
        {},
        createElement(ProfileInfoPanel, {
          session: {
            email: "jan.phatsar@gmail.com",
            mobile: "+66812345678",
            username: "Jan",
          },
        }),
      ),
    );

    expect(screen.getByDisplayValue("jan.phatsar@gmail.com")).toBeTruthy();
    expect(screen.getByDisplayValue("+66812345678")).toBeTruthy();
  });

  // Same mount race, same issue family: the Name field hardcoded "Mock User" as
  // its fallback, so a live account with no username rendered fake data next to
  // a real balance.
  it("profile > given the session hydrates after mount > then Name adopts the real username", () => {
    const { rerender } = renderPanel({});

    expect(screen.queryByDisplayValue("Mock User")).toBeNull();

    rerender(
      createElement(
        ToastProvider,
        {},
        createElement(ProfileInfoPanel, { session: { username: "Jan" } }),
      ),
    );

    expect(screen.getByDisplayValue("Jan")).toBeTruthy();
  });

  it("profile > given the MyCashBack block > then shows the question, link CTA and description", () => {
    renderPanel();
    expect(screen.getByText("Have you ever had an account(s) with MyCashBack?")).toBeTruthy();
    expect(screen.getByText("Link your account here !!")).toBeTruthy();
    expect(
      screen.getByText(
        "For users with multiple MyCashBack accounts, you may link all of them to your GoGoCash profile here to manage your balances and activities from one centralized location.",
      ),
    ).toBeTruthy();
  });

  // #810 — REGRESSION. Fixture "***5678" must not appear for every live user.
  // #957 — when GET /user/balance/me/mycashback returns linked docs, show them.
  it("profile > given a live backend build with no API links > then NO linked MyCashBack account is asserted", () => {
    accountDataSource.current = "backend";
    renderPanel();
    expect(screen.queryByText("***5678")).toBeNull();
    expect(screen.queryByText("Linked")).toBeNull();
    expect(screen.queryByText("Unlink")).toBeNull();
    // The honest half of the section stays: the question and the link CTA.
    expect(screen.getByText("Link your account here !!")).toBeTruthy();
  });

  it("profile > given a live backend build with API-linked rows > then shows masked Linked rows", () => {
    accountDataSource.current = "backend";
    liveLinkedAccounts.current = [
      { id: "665f0a1b2c3d4e5f67890123", masked: "***5678" },
    ];
    renderPanel();
    expect(screen.getByText("***5678")).toBeTruthy();
    expect(screen.getByText("Linked")).toBeTruthy();
    expect(screen.getByText("Unlink")).toBeTruthy();
  });

  it("profile > given claim client dark > then Link CTA does not navigate to the wizard", () => {
    vi.stubEnv("EXPO_PUBLIC_MYCASHBACK_CLAIM_ENABLED", "false");
    accountDataSource.current = "backend";
    renderPanel();
    expect(screen.queryByRole("link", { name: "Link your account here !!" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Link your account here !!" }));
    expect(
      screen.getByText(
        /This sign-in method is not available yet\.\s*Try another option or check back later\./,
      ),
    ).toBeTruthy();
  });

  it("profile > given the design-fixtures build > then the parity linked row still renders", () => {
    accountDataSource.current = "fixtures";
    renderPanel();
    expect(screen.getByText("***5678")).toBeTruthy();
    expect(screen.getByText("Linked")).toBeTruthy();
    expect(screen.getByText("Unlink")).toBeTruthy();
  });

  it("profile > given the social block > then shows the launch providers and hides Apple/X", () => {
    renderPanel();
    expect(screen.getByText("Link to your Social Media for Easy in One-click!")).toBeTruthy();
    for (const label of [
      "Link with Gmail",
      "Link with Facebook",
      "Link with Line",
      "Link with Telegram",
    ]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    // Dormant for launch (same policy as CustomerAuthScreen social buttons).
    expect(screen.queryByText("Link with X")).toBeNull();
    expect(screen.queryByText("Link with Apple")).toBeNull();
  });
});
