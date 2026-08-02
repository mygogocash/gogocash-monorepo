import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pathnameState = vi.hoisted(() => ({
  pathname: "/",
  callbackUrl: undefined as string | undefined,
}));

vi.mock("expo-router", () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    back: vi.fn(),
    navigate: vi.fn(),
  }),
  usePathname: () => pathnameState.pathname,
  useLocalSearchParams: () => ({
    callbackUrl: pathnameState.callbackUrl,
  }),
}));

import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";

function findTab(label: string): HTMLElement {
  const text = screen.getByText(label);
  const button = text.closest('[role="button"]') as HTMLElement | null;
  if (!button) {
    throw new Error(`No button for tab ${label}`);
  }
  return button;
}

describe("CustomerMobileBottomNav selection (#992)", () => {
  beforeEach(() => {
    pathnameState.pathname = "/";
    pathnameState.callbackUrl = undefined;
    delete process.env.EXPO_PUBLIC_ENABLE_GOLINK;
    delete process.env.EXPO_PUBLIC_GOLINK_COMING_SOON;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("layout > given an iOS bottom safe area > keeps a 16px visual gap on every edge (#1334)", () => {
    render(createElement(CustomerMobileBottomNav, { bottomInset: 34 }));

    const navPill = findTab("Home").parentElement;
    const navWrap = navPill?.parentElement;

    expect(navWrap?.style.paddingBottom).toBe("50px");
    expect(navWrap?.style.paddingLeft).toBe("16px");
    expect(navWrap?.style.paddingRight).toBe("16px");
  });

  it("login > given callbackUrl=/profile > then Profile is selected, not Wallet", () => {
    pathnameState.pathname = "/login";
    pathnameState.callbackUrl = "/profile";

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(findTab("Profile").getAttribute("aria-selected")).toBe("true");
    expect(findTab("Wallet").getAttribute("aria-selected")).not.toBe("true");
  });

  it("login > given callbackUrl=/wallet > then Wallet is selected", () => {
    pathnameState.pathname = "/login";
    pathnameState.callbackUrl = "/wallet";

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(findTab("Wallet").getAttribute("aria-selected")).toBe("true");
    expect(findTab("Profile").getAttribute("aria-selected")).not.toBe("true");
  });

  it("login > given no callbackUrl > then no tab is selected (Wallet emphasize alone is not selected)", () => {
    pathnameState.pathname = "/login";

    render(createElement(CustomerMobileBottomNav, { bottomInset: 0 }));

    expect(findTab("Wallet").getAttribute("aria-selected")).not.toBe("true");
    expect(findTab("Profile").getAttribute("aria-selected")).not.toBe("true");
    expect(findTab("Home").getAttribute("aria-selected")).not.toBe("true");
  });

  it("override > given activeRouteId=home on a non-home path > prefers the override", () => {
    pathnameState.pathname = "/brands";

    render(
      createElement(CustomerMobileBottomNav, {
        activeRouteId: "home",
        bottomInset: 0,
      }),
    );

    expect(findTab("Home").getAttribute("aria-selected")).toBe("true");
  });
});
