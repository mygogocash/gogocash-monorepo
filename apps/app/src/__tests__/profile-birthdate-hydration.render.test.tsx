import { createElement, type ReactElement } from "react";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@mobile/components/Toast";
import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";
import type { MobileSession } from "@mobile/auth/session";

// Same seams the sibling ProfileInfoPanel render suite mocks.
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.test",
    frontendUrl: "https://app.test",
  }),
}));
vi.mock("@mobile/account/useLinkedMyCashbackAccountRows", () => ({
  useLinkedMyCashbackAccountRows: () => [],
}));

const storedProfile = vi.hoisted(() => ({
  current: null as { _id: string; birthdate?: string; provider: string } | null,
}));

const VERIFIED_BIRTHDATE = "14-03-1994";

/*
 * The account-owned profile response lands after the first render. The panel
 * must adopt its ISO birthdate without relying on a one-shot state initializer.
 */
function renderPanel(
  session: MobileSession = {
    _id: "user-1",
    access_token: "token",
    username: "Mock User",
  },
): ReturnType<typeof render> {
  const panel: ReactElement = createElement(ProfileInfoPanel, {
    profileResource: storedProfile.current
      ? {
          data: storedProfile.current,
          requestIdentity: { accessToken: "token", accountId: "user-1" },
          status: "ready",
        }
      : undefined,
    session,
  });
  return render(createElement(ToastProvider, {}, panel));
}

beforeEach(() => {
  storedProfile.current = null;
});

describe("profile > Personal Information birthdate", () => {
  it("shows the stored birth date once the profile read lands", () => {
    storedProfile.current = {
      _id: "user-1",
      birthdate: "1994-03-14",
      provider: "phone",
    };

    renderPanel();

    expect(screen.getAllByText(VERIFIED_BIRTHDATE).length).toBeGreaterThan(0);
  });

  it("adopts a birth date that arrives after the first render (the #411 freeze)", () => {
    // The real failure mode. A useState initializer would pass the test above
    // and still fail here, because the value lands on a LATER render.
    const { rerender } = renderPanel();
    expect(screen.queryAllByText(VERIFIED_BIRTHDATE)).toHaveLength(0);

    storedProfile.current = {
      _id: "user-1",
      birthdate: "1994-03-14",
      provider: "phone",
    };
    rerender(
      createElement(
        ToastProvider,
        {},
        createElement(ProfileInfoPanel, {
          profileResource: {
            data: storedProfile.current,
            requestIdentity: { accessToken: "token", accountId: "user-1" },
            status: "ready",
          },
          session: {
            _id: "user-1",
            access_token: "token",
            username: "Mock User",
          },
        }),
      ),
    );

    expect(screen.getAllByText(VERIFIED_BIRTHDATE).length).toBeGreaterThan(0);
  });

  it("leaves the row empty when nothing is stored, rather than inventing a date", () => {
    renderPanel();

    expect(screen.queryAllByText(VERIFIED_BIRTHDATE)).toHaveLength(0);
  });
});
