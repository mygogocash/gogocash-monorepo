import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Invite friends, the owner's draft, wired to the real /referral page
 * (approved 2026-10-14): on a phone with the mix on, the drawn page replaces
 * today's; wide screens and the mix off keep today's page. Copying still
 * records the send in our own table; the two new buttons wait for #3472.
 */
const nav = vi.hoisted(() => ({ back: vi.fn(), push: vi.fn(), replace: vi.fn() }));
const screenSize = vi.hoisted(() => ({ width: 390 }));
const shares = vi.hoisted(() => ({ report: vi.fn(), track: vi.fn() }));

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

vi.mock("@mobile/auth/referralShare", () => ({ reportReferralShare: shares.report }));

// The picture download itself (a canvas) is the browser's; here it either works or it does not.
const qrSave = vi.hoisted(() => ({ works: true }));
vi.mock("@mobile/screens/guide/invite/inviteQrSave", () => ({ saveInviteQrOnWeb: () => qrSave.works }));

vi.mock("@mobile/analytics/events", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("@mobile/analytics/events");
  return { ...actual, trackReferralLinkShared: shares.track };
});

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { CustomerReferralScreen } from "@mobile/screens/CustomerReferralScreen";

function renderReferral() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(FavoriteBrandsProvider, {}, createElement(ToastProvider, {}, createElement(CustomerReferralScreen))),
    ),
  );
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideInvite";
  qrSave.works = true;
  screenSize.width = 390;
  nav.back.mockReset();
  nav.push.mockReset();
  shares.report.mockReset();
  shares.track.mockReset();
});

afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("Invite friends · your draft on the real page", () => {
  it("page > given the mix on a phone > shows the drawn page instead of today's", () => {
    renderReferral();
    expect(screen.getByTestId("invite-guide-screen")).toBeTruthy();
    expect(screen.queryByText("Refer & Earn")).toBeNull();
    expect(screen.getByText("Friends shop, you get a 15% bonus")).toBeTruthy();
  });

  it("page > given the mix off > keeps today's page", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    renderReferral();
    expect(screen.queryByTestId("invite-guide-screen")).toBeNull();
    expect(screen.getByText("Refer & Earn")).toBeTruthy();
  });

  it("page > given a wide screen > keeps today's page", () => {
    screenSize.width = 1280;
    renderReferral();
    expect(screen.queryByTestId("invite-guide-screen")).toBeNull();
  });

  it("back > given the back button > goes back", () => {
    renderReferral();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(nav.back).toHaveBeenCalledTimes(1);
  });

  it("missing friend > given its row > opens today's claim page", () => {
    renderReferral();
    fireEvent.click(screen.getByRole("button", { name: /Report a missing friend/ }));
    expect(nav.push).toHaveBeenCalledWith("/missing-invite");
  });

  it("copy > given a copy of the code or the link > records the send in our own table as today", async () => {
    renderReferral();
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy your invite code" }));
    fireEvent.click(screen.getByRole("button", { name: "Copy your invite link" }));
    await waitFor(() => expect(shares.report).toHaveBeenCalledWith({ channel: "code_copy" }));
    expect(shares.report).toHaveBeenCalledWith({ channel: "copy" });
    expect(shares.track).toHaveBeenCalledWith(null, { shareChannel: "copy", sourceSection: "referral" });
  });

  it("new buttons > given Share to or Save QR > analytics only, nothing sent to our table until #3472 is decided", async () => {
    renderReferral();
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    fireEvent.click(screen.getByRole("button", { name: "Share to" }));
    await waitFor(() => expect(shares.track).toHaveBeenCalledWith(null, { shareChannel: "share_sheet", sourceSection: "referral" }));
    fireEvent.click(screen.getByRole("button", { name: "Save QR" }));
    expect(shares.track).toHaveBeenCalledWith(null, { shareChannel: "qr_save", sourceSection: "referral" });
    expect(shares.report).not.toHaveBeenCalled();
  });

  it("save QR > given the picture is saved (owner go 4, 2026-10-16) > the pop-up on the open sheet says QR code saved", () => {
    renderReferral();
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    fireEvent.click(screen.getByRole("button", { name: "Save QR" }));
    expect(within(screen.getByTestId("toast-above-sheet")).getByText("QR code saved")).toBeTruthy();
  });

  it("save QR > given the picture cannot be made > the pop-up says it could not save", () => {
    qrSave.works = false;
    renderReferral();
    fireEvent.click(screen.getByRole("button", { name: "Invite friends" }));
    fireEvent.click(screen.getByRole("button", { name: "Save QR" }));
    expect(within(screen.getByTestId("toast-above-sheet")).getByText("We couldn't save your changes. Please try again.")).toBeTruthy();
  });
});
