import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "phoneDock,dockLabelsBank,iosTextWeights";
});

const pathnameState = vi.hoisted(() => ({ pathname: "/" }));

// Same seams as design-mix-dock.render.test.tsx.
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

describe("legacy dock in the local design mix: words at the bank size, same height (owner, 2026-10-07)", () => {
  it("dock labels > given bank-size words are mixed in > then each word is 10 (even, the bank size) on a 14 line", () => {
    pathnameState.pathname = "/";
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));
    const word = screen.getByTestId("bottom-nav-label-wallet-inactive").firstElementChild as HTMLElement;
    expect(getComputedStyle(word).fontSize).toBe("10px");
    expect(getComputedStyle(word).lineHeight).toBe("14px");
  });

  it("dock tab > given bank-size words are mixed in > then the icon-to-word gap is closed so the bar keeps its height", () => {
    pathnameState.pathname = "/";
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));
    const tab = screen.getByTestId("bottom-nav-active-dot-wallet").parentElement as HTMLElement;
    expect(getComputedStyle(tab).rowGap || getComputedStyle(tab).gap).toBe("0px");
  });

  it("dock labels > given iPhone weights are mixed in > then every word is Medium, selected or not", () => {
    // The iPhone tab bar shows selection with colour, not weight (owner, 2026-10-07).
    pathnameState.pathname = "/";
    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));
    const idle = screen.getByTestId("bottom-nav-label-wallet-inactive").firstElementChild as HTMLElement;
    const selected = screen.getByTestId("bottom-nav-label-home-active").firstElementChild as HTMLElement;
    expect(getComputedStyle(idle).fontWeight).toBe("500");
    expect(getComputedStyle(selected).fontWeight).toBe("500");
  });
});
