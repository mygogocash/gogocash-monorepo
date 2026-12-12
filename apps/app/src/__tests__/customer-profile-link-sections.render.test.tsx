import { createElement, type ReactElement } from "react";
import { act, render, screen, within } from "@testing-library/react";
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
function renderPanel(
  session: MobileSession = { username: "Mock User" },
): ReturnType<typeof render> {
  const panel: ReactElement = createElement(ProfileInfoPanel, { session });
  return render(createElement(ToastProvider, {}, panel));
}

// Web parity: the Profile subpage shows two sections below personal info — the MyCashBack
// account linking block and the social-media linking block (ProfileDesktopPersonalPanel).
// #1339 — Personal Information now defaults to a read-only view, so these
// values render as plain Text rather than as input `value`s. Assertions read
// text instead of display values; the behaviour under test (which values the
// panel shows) is unchanged.
describe("ProfileInfoPanel — MyCashBack + social link sections (web parity)", () => {
  beforeEach(() => {
    accountDataSource.current = "backend";
    liveLinkedAccounts.current = [];
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // Issue #411: live sessions must show real contact fields, not mock.user@gogocash.test.
  it("profile > given backend session email/mobile > then Link Email / Phone show those values", () => {
    renderPanel({
      email: "app.member@example.com",
      mobile: "+66812345678",
      username: "Jan",
    });
    expect(screen.getByText("app.member@example.com")).toBeTruthy();
    expect(screen.getByText("+66812345678")).toBeTruthy();
    expect(screen.queryByText("mock.user@gogocash.test")).toBeNull();
    expect(screen.queryByText("+66123456789")).toBeNull();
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
            email: "app.member@example.com",
            mobile: "+66812345678",
            username: "Jan",
          },
        }),
      ),
    );

    expect(screen.getByText("app.member@example.com")).toBeTruthy();
    expect(screen.getByText("+66812345678")).toBeTruthy();
  });

  // Same mount race, same issue family: the Name field hardcoded "Mock User" as
  // its fallback, so a live account with no username rendered fake data next to
  // a real balance.
  it("profile > given the session hydrates after mount > then Name adopts the real username", () => {
    const { rerender } = renderPanel({});

    expect(screen.queryByText("Mock User")).toBeNull();

    rerender(
      createElement(
        ToastProvider,
        {},
        createElement(ProfileInfoPanel, { session: { username: "Jan" } }),
      ),
    );

    // Scoped: the username also appears in the profile header, so an unscoped
    // text query now matches twice in read-only mode.
    expect(
      within(screen.getByTestId("personal-information-view")).getByText("Jan"),
    ).toBeTruthy();
  });

  it("profile > given an unlinked live account > then hides the retired setup entry and link CTA", () => {
    renderPanel();
    expect(screen.queryByText("MyCashBack Setup")).toBeNull();
    expect(screen.queryByText("Not linked yet")).toBeNull();
    expect(
      screen.queryByText(
        "Recover your MyCashBack balance from any sign-in method.",
      ),
    ).toBeNull();
    expect(
      screen.queryByText("Have you ever had an account(s) with MyCashBack?"),
    ).toBeNull();
    expect(screen.queryByText("Link your account here !!")).toBeNull();
  });

  // #810 — REGRESSION. Fixture "***5678" must not appear for every live user on the entry card.
  it("profile > given a live backend build with no API links > then no MCB setup entry is shown", () => {
    accountDataSource.current = "backend";
    renderPanel();
    expect(screen.queryByText("***5678")).toBeNull();
    expect(screen.queryByText("MyCashBack Setup")).toBeNull();
  });

  it("profile > given a live backend build with API-linked rows > then preserves the legacy setup entry", () => {
    accountDataSource.current = "backend";
    liveLinkedAccounts.current = [
      { id: "665f0a1b2c3d4e5f67890123", masked: "***5678" },
    ];
    renderPanel();
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.getByText(/MyCashBack \*\*\*5678/)).toBeTruthy();
  });

  it("profile > given the design-fixtures build > then the demo linked account remains visible", () => {
    accountDataSource.current = "fixtures";
    renderPanel();
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.getByText(/MyCashBack \*\*\*5678/)).toBeTruthy();
  });

  it("profile > given the social block > then shows the launch providers and hides Apple/X", () => {
    renderPanel();
    expect(
      screen.getByText("Link your accounts for one-click sign-in"),
    ).toBeTruthy();
    for (const label of [
      "Link with Google",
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

  // #4562: the social section warms the web Firebase link chunk on mount.
  // vitest.render.setup.ts serves that chunk as an import-free stub, so the
  // warm-up can never still be loading firebase/auth when this file ends and
  // the environment is torn down (an EnvironmentTeardownError on CI).
  it("profile > given a backend web build > then the social section's Firebase warm-up gets the render stub, so firebase/auth never loads", async () => {
    renderPanel();
    // The section starts the import on mount; wait for it inside act().
    await act(async () => {
      await vi.dynamicImportSettled();
    });

    const linkAuth = await import("@mobile/auth/firebaseSocialLinkAuth");
    expect(vi.isMockFunction(linkAuth.requestFirebaseSocialLinkToken)).toBe(
      true,
    );
  });
});
