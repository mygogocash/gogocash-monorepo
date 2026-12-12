import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * All services across the desktop line (1024): slice 1.4, item 25. The page is
 * phone only, so a visit that opens at desktop width goes Home, as does any
 * visit with the piece off. A window that crosses the line after the page
 * opened (a foldable opened, a tablet turned, a browser resized) keeps the
 * page, and Edit stays open if it was.
 */
const screenSize = vi.hoisted(() => ({ width: 390 }));
/** Where each drawn Redirect would send the member. */
const redirects = vi.hoisted(() => [] as string[]);

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    useWindowDimensions: () => ({
      fontScale: 1,
      height: 844,
      scale: 1,
      width: screenSize.width,
    }),
  };
});
vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  Redirect: ({ href }: { href: string }) => {
    redirects.push(href);
    return null;
  },
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => true,
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));
vi.mock("@mobile/navigation/bottomNavHost", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@mobile/navigation/bottomNavHost")
  >()),
  useSuppressHostedBottomNav: vi.fn(),
}));
vi.mock("@mobile/navigation/useOpenCustomerV2Link", () => ({
  useOpenCustomerV2Link: () => vi.fn(),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));
// The saved Home order is read, so Edit is offered at once.
vi.mock("@mobile/navigation/homeServicePreference", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@mobile/navigation/homeServicePreference")
  >()),
  clearHomeServicePreference: vi.fn(async () => {}),
  saveHomeServicePreference: vi.fn(async () => {}),
  useHomeServicePreference: () => ({ preference: null, ready: true }),
}));
vi.mock("@mobile/navigation/useCustomerServices", () => {
  const entry = (id: string, label: string, href: string) => ({
    href,
    id,
    label,
    requiresAuth: false,
    state: "available" as const,
  });
  const services = [
    entry("shop", "Shop", "/shops"),
    entry("travel", "Travel", "/category/Travel"),
    entry("deals", "Promos", "/coupons"),
    entry("quest", "Quests", "/quest"),
    entry("referral", "Invite Friends", "/referral"),
  ];
  return { useCustomerServices: () => services };
});
vi.mock("@mobile/design/guide/GuideServiceTile", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@mobile/design/guide/GuideServiceTile")
  >()),
  useGuideServiceRates: () => ({ all: "12.81%", travel: "4.9%" }),
}));

import { CustomerServicesScreen } from "@mobile/screens/CustomerServicesScreen";

/** Redraws the screen after each width change, as a fold or a rotation does. */
function drawServices(width: number) {
  screenSize.width = width;
  const view = render(createElement(CustomerServicesScreen));
  return {
    resizeTo(next: number) {
      screenSize.width = next;
      act(() => view.rerender(createElement(CustomerServicesScreen)));
    },
  };
}

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideServices";
  redirects.length = 0;
});
afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
});

describe("All services across the desktop line (1024)", () => {
  it("Edit open at 390, then 1280 wide > no trip Home, and Edit stays open there and back at 390", () => {
    const page = drawServices(390);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByTestId("guide-services-editing")).toBeTruthy();

    page.resizeTo(1280);
    expect(redirects).toEqual([]);
    expect(screen.getByTestId("guide-services-editing")).toBeTruthy();

    page.resizeTo(390);
    expect(screen.getByTestId("guide-services-editing")).toBeTruthy();
    expect(redirects).toEqual([]);
  });

  it.each([1024, 1280])(
    "a visit that opens %i wide > Home, as before",
    (width) => {
      drawServices(width);

      expect(redirects).toEqual(["/"]);
      expect(screen.queryByTestId("guide-services-screen")).toBeNull();
    },
  );

  it("the piece off > Home at phone width too, as before", () => {
    process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
    drawServices(390);

    expect(redirects).toEqual(["/"]);
    expect(screen.queryByTestId("guide-services-screen")).toBeNull();
  });
});
