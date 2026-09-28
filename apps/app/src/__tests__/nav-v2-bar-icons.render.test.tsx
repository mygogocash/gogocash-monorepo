import { createElement, useEffect } from "react";
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * v2 bar glyphs (owner calls 2026-09-27 and 2026-09-28, Gojek pattern):
 * Message is a speech bubble, and when the market has no Messages the same
 * tab is Activity with a receipt — never the wallet, which read as a balance
 * rather than a transaction history. Promos left the bar for the Message
 * module. Legacy keeps its own glyphs.
 *
 * The render config maps every phosphor glyph to one stub, so the adapter
 * exports the bar uses are replaced with tagged views: the test id carries the
 * adapter name and the weight the bar asked for.
 */

const state = vi.hoisted(() => ({
  pathname: "/",
  chats: "available" as "available" | "pending" | "hidden",
}));

vi.mock("@mobile/theme/icons", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/theme/icons")>();
  const { View } = await import("react-native");
  const tagged = (name: string) =>
    function TaggedGlyph(props: { weight?: string }) {
      return createElement(View, {
        testID: `glyph-${name}-${props.weight ?? "regular"}`,
      });
    };
  return {
    ...actual,
    BadgePercent: tagged("BadgePercent"),
    Home: tagged("Home"),
    MessageCircle: tagged("MessageCircle"),
    ReceiptText: tagged("ReceiptText"),
    Tag: tagged("Tag"),
    WalletCards: tagged("WalletCards"),
  };
});

vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({}),
  usePathname: () => state.pathname,
  useRouter: () => ({
    dismissTo: vi.fn(),
    navigate: vi.fn(),
    push: vi.fn(),
    replace: vi.fn(),
  }),
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true, ready: true }),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => null,
}));

// The chat source reports whether Messages exists; the badge tests cover the
// real one. Here it reports what the case sets.
vi.mock("@mobile/chat/ActivityTabUnreadSource", () => ({
  ActivityTabUnreadSource: ({
    onChatsChange,
  }: {
    onChatsChange?: (chats: typeof state.chats) => void;
  }) => {
    useEffect(() => onChatsChange?.(state.chats), [onChatsChange]);
    return null;
  },
  lastReportedChatsAvailability: () => state.chats,
}));

import { CustomerMobileBottomNav } from "@mobile/components/CustomerMobileBottomNav";
import { CustomerShellContext } from "@mobile/navigation/CustomerShellProvider";

function dock(variant: "legacy" | "v2") {
  return createElement(
    CustomerShellContext.Provider,
    { value: variant },
    createElement(CustomerMobileBottomNav, { bottomInset: 0 }),
  );
}

function tab(name: string) {
  return within(screen.getByRole("button", { name }));
}

describe("v2 bottom bar glyphs", () => {
  beforeEach(() => {
    state.pathname = "/";
    state.chats = "available";
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "1");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("Message is the speech bubble, in the bar's filled weight, and Promos is off the bar", () => {
    render(dock("v2"));

    expect(tab("Home").getByTestId("glyph-Home-fill")).toBeTruthy();
    expect(tab("Message").getByTestId("glyph-MessageCircle-fill")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Promos" })).toBeNull();
    expect(screen.queryByTestId(/^glyph-BadgePercent-/)).toBeNull();
    // Neither the old Deals tag nor the wallet appears anywhere on the v2 bar.
    expect(screen.queryByTestId(/^glyph-WalletCards-/)).toBeNull();
    expect(screen.queryByTestId(/^glyph-Tag-/)).toBeNull();
  });

  it("without Messages (chat flag off, as in production) the tab is Activity with the receipt", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_CHAT_HUB", "");
    render(dock("v2"));

    expect(tab("Activity").getByTestId("glyph-ReceiptText-fill")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Message" })).toBeNull();
    expect(screen.queryByTestId(/^glyph-MessageCircle-/)).toBeNull();
  });

  it("with the flag on but Messages switched off for the market, the tab is Activity too", () => {
    state.chats = "hidden";
    render(dock("v2"));

    expect(tab("Activity").getByTestId("glyph-ReceiptText-fill")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Message" })).toBeNull();
  });

  it("keeps the same glyph when the tab is selected", () => {
    state.pathname = "/wallet";
    render(dock("v2"));

    expect(
      screen.getByRole("button", { name: "Message" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(tab("Message").getByTestId("glyph-MessageCircle-fill")).toBeTruthy();
  });

  it("legacy keeps its Wallet glyph and never picks up the v2 glyphs", () => {
    render(dock("legacy"));

    expect(
      within(screen.getByRole("button", { name: "Wallet" })).getAllByTestId(
        /^glyph-WalletCards-/,
      ).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByTestId(/^glyph-BadgePercent-/)).toBeNull();
    expect(screen.queryByTestId(/^glyph-ReceiptText-/)).toBeNull();
    expect(screen.queryByTestId(/^glyph-MessageCircle-/)).toBeNull();
  });
});
