import { createElement, type ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * /account-deletion (the store-listed deletion page) drew its card from the
 * very top of the screen on a phone, so the heading sat under the clock and
 * the Dynamic Island. The page's own gap now starts below the status bar.
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));
vi.mock("expo-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => createElement("a", {}, children),
}));

const inset = vi.hoisted(() => ({ top: 59 }));
vi.mock("react-native-safe-area-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-safe-area-context")>();
  return { ...actual, useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: inset.top }) };
});

import AccountDeletionRoute from "../../app/account-deletion";
import { spacing } from "@mobile/theme/tokens";

describe("/account-deletion top inset", () => {
  it("given a 59pt Dynamic Island > the card starts below it, with the page's own gap", () => {
    render(createElement(AccountDeletionRoute));
    const card = screen.getByText("Delete your GoGoCash account").parentElement;
    const page = card?.parentElement;
    expect(Number.parseFloat(page?.style.paddingTop ?? "")).toBe(59 + spacing.lg);
  });
});
