import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Personal Information, design H, wired to the real /profile/info page
 * (approved 2026-10-15/16): on a phone with the mix on, the drawn page
 * replaces today's; wide screens and the mix off keep today's page. Its
 * links go where today's do.
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() }));
const screenSize = vi.hoisted(() => ({ width: 390 }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }),
  };
});

vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({ back: nav.back, canGoBack: () => true, navigate: vi.fn(), push: nav.push, replace: nav.replace }),
  };
});

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { haptics } from "@mobile/lib/haptics";
import { CustomerProfileDetailScreen } from "@mobile/screens/CustomerProfileDetailScreen";

function renderInfo() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(FavoriteBrandsProvider, {}, createElement(ToastProvider, {}, createElement(CustomerProfileDetailScreen, { mode: "info" }))),
    ),
  );
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideProfileInfo";
  screenSize.width = 390;
  nav.back.mockReset();
  nav.push.mockReset();
  nav.replace.mockReset();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Personal Information · design H on the real page", () => {
  it("page > given the mix on a phone > shows the drawn page instead of today's", () => {
    renderInfo();
    expect(screen.getByTestId("profile-info-guide-screen")).toBeTruthy();
    expect(screen.getByText("My information")).toBeTruthy();
  });

  it("page > given the mix off > keeps today's page", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    renderInfo();
    expect(screen.queryByTestId("profile-info-guide-screen")).toBeNull();
  });

  it("page > given a wide screen > keeps today's page", () => {
    screenSize.width = 1280;
    renderInfo();
    expect(screen.queryByTestId("profile-info-guide-screen")).toBeNull();
  });

  it("back > given the back button > goes back", () => {
    renderInfo();
    fireEvent.click(within(screen.getByTestId("profile-info-band")).getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);
  });

  it("links > given the privacy line and the two rows > open today's pages", () => {
    renderInfo();
    fireEvent.click(screen.getByTestId("profile-info-privacy-link"));
    fireEvent.click(screen.getByRole("link", { name: "Terms of Service" }));
    fireEvent.click(screen.getByRole("link", { name: "Invite friends" }));
    expect(nav.push.mock.calls.map(([href]) => href)).toEqual(["/privacy-notice", "/terms-of-service", "/referral"]);
  });

  it("sign-in > given today's four ways in > lists Google, Facebook, LINE and Telegram", () => {
    renderInfo();
    for (const provider of ["google", "facebook", "line", "telegram"]) {
      expect(screen.getByTestId(`profile-info-signin-${provider}`)).toBeTruthy();
    }
  });

  it("password > given no signed-in email password (test data) > no password row", () => {
    renderInfo();
    expect(screen.queryByTestId("profile-info-password-row")).toBeNull();
  });

  it("sign-in > a way in this build cannot link yet > the toast says so, refused with the Warning feel (owner, 2026-10-24)", async () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    try {
      renderInfo();

      fireEvent.click(screen.getByTestId("profile-info-signin-facebook"));

      expect(await screen.findByText(/This sign-in method is not available yet\./)).toBeTruthy();
      expect(moment.mock.calls).toEqual([["attention"]]);
    } finally {
      moment.mockRestore();
    }
  });
});
