import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "phoneDock";
});

const pathnameState = vi.hoisted(() => ({ pathname: "/" }));

// Same seams as bottom-nav-selection-motion.render.test.tsx.
vi.mock("expo-router", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), navigate: vi.fn() }),
  usePathname: () => pathnameState.pathname,
  useLocalSearchParams: () => ({}),
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: false, ready: true }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => null,
}));

vi.mock("@mobile/lib/haptics", () => ({
  haptics: { impact: vi.fn(async () => {}), selection: vi.fn(async () => {}) },
}));

import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";

describe("legacy dock in the local design mix: the members' phone look (3 Sep build)", () => {
  it("legacy dock > given Home is selected > then Home has no filled pill, only Wallet keeps one", () => {
    // Owner, 2026-10-07: match the bar on members' phones, where the selected
    // tab shows in green and only Wallet gets the filled mint frame.
    pathnameState.pathname = "/";
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));
    expect(screen.queryByTestId("bottom-nav-active-rim-home")).toBeNull();
    expect(screen.getByTestId("bottom-nav-active-rim-wallet")).toBeTruthy();
  });
});
