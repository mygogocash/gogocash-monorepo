import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Members said the rules felt hidden (owner 2026-11-04), so "How GoGoCash works"
 * gets a way in on Home (a strip under the quick cards) and on Profile (a
 * "Cashback rules" shortcut in the first slot, with Activity moved to a bell
 * beside settings, and a first row in "Cashback and rewards"). All of it shows
 * only while the `how-it-works-v1` UI flag is on; off, both pages stay as today.
 */
const state = vi.hoisted(() => ({
  flag: "off" as "off" | "on",
  push: vi.fn(),
}));

vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules,guideHome,guideProfile";
});

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("expo-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => createElement("a", {}, children),
  useLocalSearchParams: () => ({}),
  useFocusEffect: () => {},
  usePathname: () => "/",
  useRouter: () => ({
    back: vi.fn(),
    canGoBack: () => true,
    navigate: state.push,
    push: state.push,
    replace: vi.fn(),
    setParams: vi.fn(),
  }),
}));

vi.mock("@mobile/analytics/uiFlags", () => ({
  getUiFlag: (_key: string, fallback: unknown) => fallback,
  useUiFlag: (key: string, fallback: unknown) => (key === "how-it-works-v1" ? state.flag : fallback),
}));

vi.mock("@mobile/observability/client", () => ({ resetObservabilityIdentity: vi.fn() }));
vi.mock("@mobile/lib/clipboard", () => ({ copyToClipboard: vi.fn(async () => true) }));
vi.mock("@mobile/components/openExternalUrl", () => ({ openExternalUrl: vi.fn() }));

import { FavoriteBrandsProvider } from "@mobile/account/FavoriteBrandsProvider";
import { ToastProvider } from "@mobile/components/Toast";
import { HomeGuideSheet } from "@mobile/screens/guide/home/HomeGuide";
import { ProfileGuidePage, type GuideProfileItem } from "@mobile/screens/guide/profile/ProfileGuide";

const ITEMS: GuideProfileItem[] = [
  { beta: false, external: false, href: "/activity", label: "Activity" },
  { beta: false, external: false, href: "/wallet", label: "My Wallet" },
  { beta: false, external: false, href: "/quest/history", label: "GoGoQuest History" },
  { beta: false, external: false, href: "/language", label: "Account Setting" },
];

function withProviders(element: ReturnType<typeof createElement>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    createElement(
      QueryClientProvider,
      { client },
      createElement(ToastProvider, null, createElement(FavoriteBrandsProvider, null, element)),
    ),
  );
}

function renderHome() {
  return withProviders(createElement(HomeGuideSheet, { brandCatalogData: null }));
}

function renderProfile() {
  return withProviders(
    createElement(ProfileGuidePage, {
      identity: { amount: "0.00", currency: "THB", maskedId: "694e…2b65", name: "Somchai", userId: "694e2b65" },
      items: ITEMS,
      onLogout: vi.fn(),
    }),
  );
}

beforeEach(() => {
  state.flag = "off";
  state.push.mockReset();
});

describe("How GoGoCash works · Home entry", () => {
  it("home strip > given the flag on > then a strip under the quick cards opens How GoGoCash works", () => {
    state.flag = "on";
    renderHome();
    fireEvent.click(screen.getByRole("link", { name: "Things to know before you shop" }));
    expect(state.push).toHaveBeenCalledWith("/how-it-works");
  });

  it("home strip > given the flag off > then there is no strip", () => {
    renderHome();
    expect(screen.queryByText("Things to know before you shop")).toBeNull();
  });
});

describe("How GoGoCash works · Profile entry", () => {
  it("profile > given the flag on > then Cashback rules is the first shortcut and opens How GoGoCash works, and Activity leaves the row", () => {
    state.flag = "on";
    renderProfile();
    const row = screen.getByTestId("guide-profile-shortcuts");
    const first = within(row).getAllByRole("button")[0];
    expect(first.textContent).toBe("Cashback rules");
    expect(row.textContent).not.toContain("Activity");
    fireEvent.click(first);
    expect(state.push).toHaveBeenLastCalledWith("/how-it-works");
  });

  it("profile > given the flag on > then Activity is a bell beside settings at the top", () => {
    state.flag = "on";
    renderProfile();
    const bell = screen.getByRole("button", { name: "Activity" });
    expect(screen.getAllByRole("button", { name: "Account Setting" }).length).toBeGreaterThan(0);
    fireEvent.click(bell);
    expect(state.push).toHaveBeenLastCalledWith("/activity");
  });

  it("profile > given the flag on > then How cashback works is the first row of Cashback and rewards", () => {
    state.flag = "on";
    renderProfile();
    const rows = screen.getAllByText(/^(How cashback works|My Wallet|GoGoQuest History)$/).map((node) => node.textContent);
    expect(rows).toEqual(["How cashback works", "My Wallet", "GoGoQuest History"]);
    fireEvent.click(screen.getByText("How cashback works"));
    expect(state.push).toHaveBeenLastCalledWith("/how-it-works");
  });

  it("profile > given the flag off > then the page is as today: Activity is the first shortcut, no bell, no new row", () => {
    renderProfile();
    const row = screen.getByTestId("guide-profile-shortcuts");
    expect(within(row).getAllByRole("button")[0].textContent).toBe("Activity");
    expect(screen.queryByText("Cashback rules")).toBeNull();
    expect(screen.queryByText("How cashback works")).toBeNull();
    expect(screen.queryAllByRole("button", { name: "Activity" })).toHaveLength(1);
  });

  it("words > given Thai and Vietnamese > then each new line has its own reading", async () => {
    const { translateCopy } = await import("@mobile/i18n/messages");
    expect(translateCopy("Things to know before you shop", "th")).toBe("สิ่งที่ควรรู้ก่อนช้อป");
    expect(translateCopy("Cashback rules", "th")).toBe("กติกาเงินคืน");
    expect(translateCopy("How cashback works", "th")).toBe("เงินคืนทำงานอย่างไร");
    for (const line of ["Things to know before you shop", "Cashback rules"]) expect(translateCopy(line, "vi")).not.toBe(line);
  });
});
