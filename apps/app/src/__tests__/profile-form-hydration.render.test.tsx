import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { UserProfileResponse } from "@mobile/api/profileTypes";
import type { MobileSession } from "@mobile/auth/session";
import { ToastProvider } from "@mobile/components/Toast";
import { ProfileInfoPanel } from "@mobile/components/ProfileInfoPanel";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const sessionA = {
  _id: "user-a",
  access_token: "token-a",
  username: "Session A",
} as MobileSession;
const sessionB = {
  _id: "user-b",
  access_token: "token-b",
  username: "Session B",
} as MobileSession;

const profileA = (overrides: Partial<UserProfileResponse> = {}) => ({
  _id: "user-a",
  birthdate: "1994-03-14",
  city: "Mueang Phuket",
  country: "TH",
  legal_address: "12 Account A Road",
  provider: "phone",
  state: "Phuket",
  username: "Profile A",
  zip: "83000",
  ...overrides,
});

function panel(
  session: MobileSession,
  profile: UserProfileResponse,
  requestAccountId = profile._id,
) {
  return createElement(
    ToastProvider,
    {},
    createElement(ProfileInfoPanel, {
      profileResource: {
        data: profile,
        requestIdentity: {
          accessToken: requestAccountId === "user-a" ? "token-a" : "token-b",
          accountId: requestAccountId,
        },
        status: "ready",
      },
      session,
    }),
  );
}

describe("Personal Information profile hydration", () => {
  it("renders every persisted profile field using display formats", async () => {
    render(panel(sessionA, profileA()));

    for (const value of [
      "Profile A",
      "12 Account A Road",
      "Thailand",
      "Phuket",
      "Mueang Phuket",
      "83000",
      "14-03-1994",
    ]) {
      expect(await screen.findByText(value)).toBeTruthy();
    }

    // Identity documents are no longer collected or rendered. Asserted here
    // because this test is the inventory of what the panel shows, so a
    // reintroduced field would otherwise pass silently.
    expect(screen.queryByText("National ID")).toBeNull();
    expect(screen.queryByText("Passport ID")).toBeNull();
    expect(screen.queryByText("Citizen or Passport ID")).toBeNull();
  });

  it("shows the saved server profile after the page remounts", async () => {
    const first = render(panel(sessionA, profileA()));
    expect(await screen.findByText("12 Account A Road")).toBeTruthy();
    first.unmount();

    render(
      panel(sessionA, profileA({ legal_address: "44 Saved Account A Road" })),
    );

    expect(await screen.findByText("44 Saved Account A Road")).toBeTruthy();
    expect(screen.queryByText("12 Account A Road")).toBeNull();
  });

  it("ignores an account-A response while account B is rendering", () => {
    render(panel(sessionB, profileA(), "user-a"));

    expect(screen.queryByText("Profile A")).toBeNull();
    expect(screen.queryByText("12 Account A Road")).toBeNull();
    expect(screen.getAllByText("Session B").length).toBeGreaterThan(0);
  });

  it("does not overwrite dirty edits when a newer profile response arrives", async () => {
    const view = render(panel(sessionA, profileA()));
    expect(await screen.findByText("12 Account A Road")).toBeTruthy();
    fireEvent.click(screen.getByText("Edit"));
    fireEvent.change(screen.getByPlaceholderText("Legal Address"), {
      target: { value: "99 Unsaved Road" },
    });

    view.rerender(
      panel(
        sessionA,
        profileA({ legal_address: "44 Background Refresh Road" }),
      ),
    );

    await waitFor(() =>
      expect(
        (screen.getByPlaceholderText("Legal Address") as HTMLInputElement)
          .value,
      ).toBe("99 Unsaved Road"),
    );
  });
});
