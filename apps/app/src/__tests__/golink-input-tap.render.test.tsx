import { createElement, useMemo } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const clipboardState = vi.hoisted(() => ({
  text: null as string | null,
  denied: false,
  calls: 0,
}));

vi.mock("@mobile/lib/clipboard", () => ({
  readFromClipboard: async () => {
    clipboardState.calls += 1;
    return clipboardState.text;
  },
  readClipboardResult: async () => {
    clipboardState.calls += 1;
    if (clipboardState.denied) {
      return { status: "unavailable" as const, text: null };
    }
    return clipboardState.text
      ? { status: "ok" as const, text: clipboardState.text }
      : { status: "empty" as const, text: null };
  },
  copyToClipboard: async () => true,
}));

vi.mock("@mobile/navigation/appChrome", () => ({
  useAppChrome: () => ({
    bottom_nav_4: "quest",
    features: { golink: "live", quest: "live" },
    desktop: { quest_pill: true },
    profile_quest_history: true,
    mobile: { density: 5 },
  }),
  useMarketGoLinkMode: () => "enabled",
  useMarketSpendEnabled: () => false,
  useMarketCompareEnabled: () => false,
  resolveMarketGoLinkMode: () => "enabled",
}));

import { MobileTabletHomeHeader } from "@mobile/screens/home/MobileTabletHomeHeader";
import { createHomeScreenStyles } from "@mobile/screens/home/customerHomeStyles";
import { HomeScreenThemeProvider } from "@mobile/screens/home/homeScreenHooks";
import { webGoLinkFeature } from "@mobile/design/webDesignParity";
import { useTheme } from "@mobile/theme/ThemeProvider";
import { getThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { useThemedStyles } from "@mobile/theme/useThemedStyles";

function HomeHeaderHarness({ onResult }: { onResult: (href: string) => void }) {
  const { colors, resolved } = useTheme();
  const surfaces = getThemeSurfaces(colors, resolved);
  const styles = useThemedStyles((palette) => createHomeScreenStyles(palette, surfaces));
  const homeTheme = useMemo(() => ({ styles, colors, surfaces }), [styles, colors, surfaces]);
  return createElement(HomeScreenThemeProvider, {
    value: homeTheme,
    children: createElement(MobileTabletHomeHeader, {
      homeLayout: { contentWidth: 390, contentHorizontalPadding: 16 } as never,
      isGoLinkCovered: false,
      onOpenGoLinkGuideline: () => {},
      onOpenSearchPopover: () => {},
      onGoLinkResultHref: onResult,
    }),
  });
}

/*
 * The member-reported defect (2026-09-03): on a phone the paste box is the only
 * visible input on Home, the copy tells you to paste into it, and tapping it
 * does nothing at all — no keyboard (it is `editable={false}` per #1413), and
 * no press handler behind the shell either. A 48pt target with no owner.
 *
 * The fix keeps the field read-only — reopening the keyboard would reopen
 * #1413's trap, which `golink-coming-soon.render.test.tsx:194` still guards —
 * and instead routes a tap on the field to the same `handlePasteAndGo` the CTA
 * uses. Prior art is the Home search pill (CustomerHomeScreen), a TextInput you
 * tap but never type into.
 *
 * The load-bearing assumption is that a click landing on the inner read-only
 * <input> reaches the handler on its wrapper under react-native-web. That is
 * what these tests pin; it was verified RED against the pre-fix tree, where
 * the tap read the clipboard zero times.
 */
describe("GoLink paste box > tapping the field", () => {
  beforeEach(() => {
    clipboardState.text = null;
    clipboardState.denied = false;
    clipboardState.calls = 0;
  });
  afterEach(() => vi.unstubAllEnvs());

  it("given a link on the clipboard > when the field is tapped > then it pastes and resolves", async () => {
    clipboardState.text = "https://www.lazada.co.th/products/demo";
    const onResult = vi.fn();
    render(createElement(HomeHeaderHarness, { onResult }));

    const input = screen.getByLabelText(webGoLinkFeature.inputLabel) as HTMLInputElement;
    fireEvent.click(input);

    await waitFor(() => expect(clipboardState.calls).toBeGreaterThan(0));
    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith("https://www.lazada.co.th/products/demo"),
    );
  });

  it("given the field is tapped > then it stays read-only (no keyboard, #1413)", () => {
    clipboardState.text = "https://www.lazada.co.th/products/demo";
    render(createElement(HomeHeaderHarness, { onResult: vi.fn() }));

    const input = screen.getByLabelText(webGoLinkFeature.inputLabel) as HTMLInputElement;
    fireEvent.click(input);

    expect(input.readOnly).toBe(true);
  });

  it("given the clipboard is blocked > when the field is tapped > then it says so instead of blaming the member", async () => {
    clipboardState.denied = true;
    render(createElement(HomeHeaderHarness, { onResult: vi.fn() }));

    fireEvent.click(screen.getByLabelText(webGoLinkFeature.inputLabel));

    await waitFor(() =>
      expect(screen.getByText(webGoLinkFeature.clipboardBlockedError)).toBeTruthy(),
    );
  });
});
