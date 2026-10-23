import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Today's Profile "Copy Link" copied the design file's demo link
 * (gogocash.co/ref/mock-user-001) for every member, so a friend who signed up
 * through it credited nobody. It now copies the member's own invite link, and
 * copies nothing (and says nothing) while that link is not known yet.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({ resetObservabilityIdentity: vi.fn() }));
vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 812, scale: 2, width: 375 }) };
});
const clip = vi.hoisted(() => ({ copy: vi.fn(async () => true) }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: clip.copy }));
const invite = vi.hoisted(() => ({ url: "https://app.gogocash.co/?ref=ABC123" }));
vi.mock("@mobile/auth/useReferralInviteLink", () => ({
  useReferralInviteLink: () => ({ displayLink: "", inviteUrl: invite.url, referralCode: invite.url ? "ABC123" : "" }),
}));

import { ToastProvider } from "@mobile/components/Toast";
import { haptics } from "@mobile/lib/haptics";
const { CustomerProfileScreen } = await import("@mobile/screens/CustomerProfileScreen");

function renderProfile() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(createElement(QueryClientProvider, { client: queryClient }, createElement(ToastProvider, {}, createElement(CustomerProfileScreen))));
}

beforeEach(() => {
  clip.copy.mockClear();
  invite.url = "https://app.gogocash.co/?ref=ABC123";
});

describe("Profile Copy Link", () => {
  it("given the member's invite link > copies that link, not the demo one", async () => {
    renderProfile();
    await act(async () => {
      fireEvent.click(screen.getByText("Copy Link"));
    });
    expect(clip.copy).toHaveBeenCalledWith("https://app.gogocash.co/?ref=ABC123");
    expect(clip.copy).not.toHaveBeenCalledWith(expect.stringContaining("mock-user-001"));
    expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
  });

  it("given no link yet > copies nothing and does not claim a copy", async () => {
    invite.url = "";
    renderProfile();
    await act(async () => {
      fireEvent.click(screen.getByText("Copy Link"));
    });
    expect(clip.copy).not.toHaveBeenCalled();
    expect(screen.queryByText("Copied to clipboard")).toBeNull();
  });

  it("haptics > a copy that lands ticks valueCopied once; a copy the clipboard refused is silent (haptic language, 2026-10-24)", async () => {
    const moment = vi.spyOn(haptics, "moment").mockResolvedValue();
    try {
      renderProfile();
      await act(async () => {
        fireEvent.click(screen.getByText("Copy Link"));
      });
      expect(await screen.findByText("Copied to clipboard")).toBeTruthy();
      expect(moment.mock.calls).toEqual([["valueChanged"]]);

      moment.mockClear();
      clip.copy.mockResolvedValueOnce(false);
      await act(async () => {
        fireEvent.click(screen.getByText("Copy Link"));
      });
      expect(moment).not.toHaveBeenCalled();
    } finally {
      moment.mockRestore();
    }
  });
});
