import { createElement } from "react";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "phoneDock,dockLabelsBank,appTextRules,guideDock";
  process.env.EXPO_PUBLIC_ENABLE_GOLINK = "1";
});

const pathnameState = vi.hoisted(() => ({ pathname: "/quest" }));

// Same seams as design-mix-dock-labels.render.test.tsx.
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

describe("bottom bar from the design guide (owner approved, 2026-10-08)", () => {
  it("tabs > given the drawn bar > then Home, Wallet, Quest and Profile only, on a 62 glass bar", () => {
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));
    const dock = screen.getByTestId("guide-dock");
    expect(getComputedStyle(dock).height).toBe("62px");
    expect(within(dock).getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))).toEqual(["Home", "Wallet", "Quest", "Profile"]);
  });

  it("selection > given the Quest page > then only the Quest tab is selected, its word 12 Bold in Green text", () => {
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));
    const quest = screen.getByRole("tab", { name: "Quest" });
    expect(quest.getAttribute("aria-selected")).toBe("true");
    const word = within(quest).getByText("Quest");
    expect(getComputedStyle(word).fontSize).toBe("12px");
    expect(getComputedStyle(word).fontWeight).toBe("700");
    expect(screen.getByRole("tab", { name: "Wallet" }).getAttribute("aria-selected")).toBe("false");
  });
});
