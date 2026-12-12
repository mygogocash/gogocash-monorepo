import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Invite friends across the desktop line (1024): slice 1.4, item 16. Below the line, with
 * the guideInvite mix on, the page is the drawn guide; from the line up it is today's
 * page, and the screen swaps one for the other there. The screen keeps the lists' place:
 * one filter for the guide's chips and today's tabs, and each layout's own controls
 * (today's search, page and open reward row; the guide's tab and page) for when it
 * comes back.
 */
const screenSize = vi.hoisted(() => ({ width: 390 }));
const resourceControl = vi.hoisted(() => ({ list: null as unknown[] | null }));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("react-native", async () => {
  const actual = await vi.importActual<typeof import("react-native")>("react-native");
  return { ...actual, useWindowDimensions: () => ({ fontScale: 1, height: 844, scale: 1, width: screenSize.width }) };
});

vi.mock("expo-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("expo-router")>()),
  useRouter: () => ({ back: vi.fn(), canGoBack: () => true, navigate: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}));

// The referral list as GET /point/referral-list sends it; the profile keeps the real hook.
vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useCustomerAccountResource: (args: unknown) => {
      if ((args as { resourceId?: string } | undefined)?.resourceId === "referral" && resourceControl.list !== null) {
        return { data: resourceControl.list, endpoint: "/point/referral-list", error: null, retry: async () => undefined, source: "backend", status: "ready" };
      }
      return (actual.useCustomerAccountResource as (input: unknown) => unknown)(args);
    },
  };
});

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerReferralScreen } from "@mobile/screens/CustomerReferralScreen";

/** Twenty friends: four who shopped and sixteen who only made an account, so 15 a page gives two pages. */
function friends(): unknown[] {
  return Array.from({ length: 20 }, (_, index) => {
    const id = String(index + 1).padStart(2, "0");
    return {
      _id: `point-${id}`,
      bonus_conversion_count: index < 4 ? 1 : 0,
      bonus_currency: "THB",
      bonus_earned: index < 4 ? 50 : 0,
      createdAt: "2026-10-20T03:00:00.000Z",
      has_shopped: index < 4,
      point: 0,
      referral_id: { _id: `user-${id}`, username: `friend_${id}` },
      type: "joined",
    };
  });
}

/** Redraws the screen after each width change, as a fold or a rotation does. */
function drawReferral(width: number) {
  screenSize.width = width;
  const tree = () => createElement(ToastProvider, {}, createElement(CustomerReferralScreen));
  const view = render(tree());
  return {
    resizeTo(next: number) {
      screenSize.width = next;
      act(() => view.rerender(tree()));
    },
  };
}

const tabSelected = (name: string) => screen.getByRole("tab", { name }).getAttribute("aria-selected");
const chipPressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
const openFriends = () => fireEvent.click(screen.getByRole("tab", { name: "My friends" }));
const nextPage = (prefix: "invite-guide-pagination" | "referral-invite-pagination") =>
  fireEvent.click(screen.getByTestId(`${prefix}-bottom-next`));
// The summary reads "Page 2 of 2 <middle dot> 20 invites"; the test file stays ASCII.
const summary = (page: number, total: number) => screen.getByText(new RegExp(`^Page ${page} of 2 . ${total} invites$`));

beforeEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "guideInvite";
  resourceControl.list = friends();
});
afterEach(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "none";
  resourceControl.list = null;
});

describe("Invite friends across the desktop line (1024)", () => {
  it("desktop > Shopped with Us, a search and a reward row open, then 390 wide > the guide's friends have that chip, and back at 1280 the page has them all", () => {
    const page = drawReferral(1280);
    fireEvent.click(screen.getByRole("tab", { name: "Shopped with Us" }));
    fireEvent.change(screen.getByPlaceholderText("Search"), { target: { value: "friend_0" } });
    fireEvent.click(screen.getAllByRole("button", { name: /View more/ })[0]);

    page.resizeTo(390);
    openFriends();
    expect(chipPressed("Shopped with Us")).toBe("true");

    page.resizeTo(1280);
    expect(tabSelected("Shopped with Us")).toBe("true");
    expect((screen.getByPlaceholderText("Search") as HTMLInputElement).value).toBe("friend_0");
    expect(screen.getByRole("button", { name: /Show less/ }).getAttribute("aria-expanded")).toBe("true");
  });

  it("guide > My friends, Created Account and page 2, then 1280 wide > the page has that tab, and back at 390 the guide is where it was", () => {
    const page = drawReferral(390);
    openFriends();
    fireEvent.click(screen.getByRole("button", { name: "Created Account" }));
    nextPage("invite-guide-pagination");
    expect(summary(2, 16)).toBeTruthy();

    page.resizeTo(1280);
    expect(tabSelected("Created Account")).toBe("true");
    expect(summary(1, 16)).toBeTruthy();

    page.resizeTo(390);
    expect(chipPressed("Created Account")).toBe("true");
    expect(summary(2, 16)).toBeTruthy();
  });
});

describe("Invite friends: one filter, and a new one starts both lists again", () => {
  it("desktop page 2, then the guide and back with nothing shared changed > still page 2", () => {
    const page = drawReferral(1280);
    nextPage("referral-invite-pagination");
    page.resizeTo(390);
    page.resizeTo(1280);
    expect(summary(2, 20)).toBeTruthy();
  });

  it("desktop page 2, then Created Account on the guide > the page shows that tab from page 1", () => {
    const page = drawReferral(1280);
    nextPage("referral-invite-pagination");
    page.resizeTo(390);
    openFriends();
    fireEvent.click(screen.getByRole("button", { name: "Created Account" }));

    page.resizeTo(1280);
    expect(tabSelected("Created Account")).toBe("true");
    expect(summary(1, 16)).toBeTruthy();
  });

  it("guide page 2, then Created Account on the desktop page > the guide shows that chip from page 1", () => {
    const page = drawReferral(390);
    openFriends();
    nextPage("invite-guide-pagination");
    page.resizeTo(1280);
    fireEvent.click(screen.getByRole("tab", { name: "Created Account" }));

    page.resizeTo(390);
    expect(chipPressed("Created Account")).toBe("true");
    expect(summary(1, 16)).toBeTruthy();
  });
});
