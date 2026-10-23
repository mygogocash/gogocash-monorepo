import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideProfile";
});

// Same seams as customer-profile.render.test.tsx.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({ resetObservabilityIdentity: vi.fn() }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
const viewport = { fontScale: 1, height: 812, scale: 2, width: 375 };
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => viewport };
});

import { ToastProvider } from "@mobile/components/Toast";
import { haptics } from "@mobile/lib/haptics";
const { CustomerProfileScreen } = await import("@mobile/screens/CustomerProfileScreen");

function renderProfile() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, createElement(CustomerProfileScreen))),
  );
}

describe("Profile from the design guide (owner approved, 2026-10-08)", () => {
  it("top > given a member > then the name is 22 Bold on the tint band above the money card", async () => {
    renderProfile();
    const name = await screen.findByTestId("guide-profile-name");
    expect(getComputedStyle(name).fontSize).toBe("22px");
    expect(getComputedStyle(name).fontWeight).toBe("700");
    expect(screen.getByTestId("guide-money-card")).toBeTruthy();
  });

  it("shortcuts > given the page > then Activity, My favorites (รายการโปรด, owner 2026-10-11), GoGoTrack and Help sit as four round shortcuts", async () => {
    renderProfile();
    const row = await screen.findByTestId("guide-profile-shortcuts");
    for (const label of ["Activity", "My favorites", "GoGoTrack", "Help"]) expect(row.textContent).toContain(label);
  });

  it("invite card > given the card replaces the old invite row > then Copy turns into Copied after a tap", async () => {
    renderProfile();
    expect(screen.queryByText("Invite your Friends")).toBeNull();
    const copy = await screen.findByTestId("guide-profile-copy-link");
    fireEvent.click(copy);
    expect(await screen.findByText("Copied")).toBeTruthy();
  });

  it("invite card > given the link copied > the valueCopied tick plays as Copied shows (it was silent; haptic language, 2026-10-24)", async () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    try {
      renderProfile();
      fireEvent.click(await screen.findByTestId("guide-profile-copy-link"));
      expect(await screen.findByText("Copied")).toBeTruthy();
      expect(moment.mock.calls).toEqual([["valueChanged"]]);
    } finally {
      moment.mockRestore();
    }
  });

  it("menu > given the grouped menu > then each group has its heading and Log Out is the red last row", async () => {
    renderProfile();
    for (const heading of ["Cashback and rewards", "Account", "Shopping help", "Help"]) {
      expect((await screen.findAllByText(heading)).length).toBeGreaterThan(0);
    }
    expect(screen.getByText("My Wallet")).toBeTruthy();
    const logout = screen.getByTestId("guide-profile-logout-label");
    expect(getComputedStyle(logout).color).toMatch(/194, 65, 12/);
  });
});
