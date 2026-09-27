import { createElement } from "react";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * v2 bar glyphs (owner call 2026-09-27, Gojek pattern): Promos is a percent
 * seal and Activity is a receipt — never the wallet, which read as a balance
 * rather than a transaction history. Legacy keeps its own glyphs.
 *
 * The render config maps every phosphor glyph to one stub, so the adapter
 * exports the bar uses are replaced with tagged views: the test id carries the
 * adapter name and the weight the bar asked for.
 */

const state = vi.hoisted(() => ({ pathname: "/" }));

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
  });

  it("Promos is the percent seal and Activity the receipt, in the bar's filled weight", () => {
    render(dock("v2"));

    expect(tab("Home").getByTestId("glyph-Home-fill")).toBeTruthy();
    expect(tab("Promos").getByTestId("glyph-BadgePercent-fill")).toBeTruthy();
    expect(tab("Activity").getByTestId("glyph-ReceiptText-fill")).toBeTruthy();
    // Neither the old Deals tag nor the wallet appears anywhere on the v2 bar.
    expect(screen.queryByTestId(/^glyph-WalletCards-/)).toBeNull();
    expect(screen.queryByTestId(/^glyph-Tag-/)).toBeNull();
  });

  it("keeps the same glyph when the tab is selected", () => {
    state.pathname = "/wallet";
    render(dock("v2"));

    expect(
      screen.getByRole("button", { name: "Activity" }).getAttribute("aria-selected"),
    ).toBe("true");
    expect(tab("Activity").getByTestId("glyph-ReceiptText-fill")).toBeTruthy();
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
  });
});
