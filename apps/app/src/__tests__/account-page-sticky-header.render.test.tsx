import { createElement, type ReactNode } from "react";
import { Text, View } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";

const DEFAULT_WINDOW_WIDTH = window.innerWidth;
const PHONE_WIDTH = 393;

function setWindowWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
    writable: true,
  });
  window.dispatchEvent(new Event("resize"));
}

function renderWithClient(node: ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(QueryClientProvider, { client: queryClient }, node),
  );
}

describe("AccountPageShell stickyHeader (mounted, #2526)", () => {
  beforeEach(() => {
    setWindowWidth(PHONE_WIDTH);
  });

  afterEach(() => {
    setWindowWidth(DEFAULT_WINDOW_WIDTH);
  });

  it("phone > given stickyHeader > then the slot mounts outside the page scroller", () => {
    expect(() =>
      renderWithClient(
        createElement(AccountPageShell, {
          activeRouteId: "profile",
          children: createElement(Text, null, "Spend row twenty"),
          stickyHeader: createElement(Text, null, "Pinned month filter"),
          title: "GoGoSpend",
        }),
      ),
    ).not.toThrow();

    const pinned = screen.getByTestId("account-page-sticky-header");
    expect(pinned.textContent).toContain("Pinned month filter");
    expect(screen.getByText("Spend row twenty")).toBeTruthy();

    let node: HTMLElement | null = pinned.parentElement;
    while (node && node !== document.body) {
      const overflow = window.getComputedStyle(node).overflowY;
      expect(
        overflow === "scroll" || overflow === "auto",
        `stickyHeader sat inside a scrolling ancestor (${overflow})`,
      ).toBe(false);
      node = node.parentElement;
    }
  });

  it("phone frame > given stickyHeader > then the back row and pin mount without throwing", () => {
    expect(() =>
      renderWithClient(
        createElement(ProfileSubPageFrame, {
          children: createElement(Text, null, "Nothing recorded yet."),
          onBackPress: () => undefined,
          stickyHeader: createElement(View, null, createElement(Text, null, "All")),
          title: "GoGoSpend",
        }),
      ),
    ).not.toThrow();

    expect(screen.getByRole("button", { name: /back: gogospend/i })).toBeTruthy();
    expect(screen.getByText("All")).toBeTruthy();
    expect(screen.getByText("Nothing recorded yet.")).toBeTruthy();
  });
});
