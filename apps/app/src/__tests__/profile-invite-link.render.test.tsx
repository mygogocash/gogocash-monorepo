import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The profile hub's "Copy Link" shipped copying the demo link
 * (profileInviteUrl, https://gogocash.co/ref/mock-user-001) for EVERY member,
 * including backend mode, so invites shared from Profile never attributed to the
 * member who sent them. It must copy the same link /referral builds: the
 * member's short code once allocated, else their id link.
 */
const state = vi.hoisted(() => ({
  copies: [] as string[],
  profile: { _id: "user-a", provider: "email", referral_code: "PLOY42" } as Record<string, unknown>,
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));
vi.mock("@mobile/config/env", async () => {
  const actual =
    await vi.importActual<typeof import("@mobile/config/env")>("@mobile/config/env");
  return {
    ...actual,
    getMobileEnv: () => ({
      ...actual.getMobileEnv(),
      accountDataSource: "backend",
      apiUrl: "https://api.test",
      frontendUrl: "https://gogocash.co",
    }),
  };
});
vi.mock("@mobile/api/sharedClient", () => {
  const request = async (path: string) =>
    path.includes("/user/profile") ? state.profile : [];
  return { getSharedMobileApiClient: async () => ({ get: request, post: request }) };
});
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "user-a",
    access_token: "user-a-token",
    region: "TH",
    username: "Ploy",
  }),
}));
vi.mock("@mobile/lib/clipboard", () => ({
  copyToClipboard: async (value: string) => {
    state.copies.push(value);
    return true;
  },
}));

import { ToastProvider } from "@mobile/components/Toast";
const { CustomerProfileScreen } = await import("@mobile/screens/CustomerProfileScreen");

function renderScreen() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ToastProvider, {}, createElement(CustomerProfileScreen)),
    ),
  );
}

describe("profile Copy Link", () => {
  beforeEach(() => {
    state.copies.length = 0;
    state.profile = { _id: "user-a", provider: "email", referral_code: "PLOY42" };
  });

  it("given a member with a referral code > then Copy Link copies their own short-code link, never the demo link", async () => {
    renderScreen();
    await waitFor(() => {
      fireEvent.click(screen.getByText("Copy Link"));
      expect(state.copies.at(-1)).toBe("https://gogocash.co/?ref=PLOY42");
    });
    expect(state.copies.join(" ")).not.toContain("mock-user-001");
  });

  it("given a member without a code yet > then Copy Link copies their id link", async () => {
    state.profile = { _id: "user-a", provider: "email" };
    renderScreen();
    fireEvent.click(screen.getByText("Copy Link"));
    await waitFor(() => {
      expect(state.copies.at(-1)).toBe("https://gogocash.co/?referral_id=user-a");
    });
  });
});
