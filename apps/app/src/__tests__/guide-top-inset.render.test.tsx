import { createElement } from "react";
import { View } from "react-native";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Design-mix pages draw edge to edge (AccountPageShell's `contentEdgeToEdge`
 * adds no top padding), so each page top owns the status-bar inset. These
 * three started at a fixed 16 (or 0) instead: on an iPhone the page title sat
 * under the clock and the Dynamic Island, and iOS blurred it. The design gap
 * goes BELOW the inset, never instead of it (see search-header-top-inset).
 */

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const inset = vi.hoisted(() => ({ top: 0 }));
vi.mock("react-native-safe-area-context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-safe-area-context")>();
  return { ...actual, useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0, top: inset.top }) };
});

import { GuideTintTop } from "@mobile/design/guide/GuideBlocks";
import { QuestBand } from "@mobile/screens/guide/quest/QuestGuideParts";
import { SettingsHeader } from "@mobile/screens/guide/settings/SettingsGuideParts";

const DYNAMIC_ISLAND = 59;

afterEach(() => {
  inset.top = 0;
});

function paddingTop(element: HTMLElement | null): number {
  return Number.parseFloat(element?.style.paddingTop ?? "") || 0;
}

describe("design-mix page tops clear the status bar", () => {
  it("Wallet and Profile (GuideTintTop) > the tint band starts its header below the inset", () => {
    inset.top = DYNAMIC_ISLAND;
    render(
      createElement(GuideTintTop, {
        card: createElement(View, { testID: "card" }),
        header: createElement(View, { testID: "header" }),
      }),
    );
    expect(paddingTop(screen.getByTestId("header").parentElement)).toBe(DYNAMIC_ISLAND + 16);
  });

  it("Quest, Leaderboard and History (QuestBand) > the band starts its content below the inset", () => {
    inset.top = DYNAMIC_ISLAND;
    render(createElement(QuestBand, null, createElement(View, { testID: "band-child" })));
    expect(paddingTop(screen.getByTestId("band-child").parentElement)).toBe(DYNAMIC_ISLAND + 16);
  });

  it("Account Settings and Delete account (SettingsHeader) > the bar starts below the inset", () => {
    inset.top = DYNAMIC_ISLAND;
    render(createElement(SettingsHeader, { onBack: () => {}, title: "Account Settings" }));
    expect(paddingTop(screen.getByTestId("settings-guide-header"))).toBe(DYNAMIC_ISLAND);
  });

  it("web and no inset > the pages keep their drawn gaps", () => {
    render(
      createElement(GuideTintTop, {
        card: createElement(View, { testID: "card" }),
        header: createElement(View, { testID: "header" }),
      }),
    );
    expect(paddingTop(screen.getByTestId("header").parentElement)).toBe(16);
  });
});

/*
 * #5923: the money card hangs 96 below the tint band, and the 96 spacer that
 * reserves that room comes AFTER the band. On the web every View is
 * `position: relative; z-index: 0`, so the later sibling paints over the
 * card's bottom 96, where the Withdraw button sits, and takes every tap. The
 * native app was unaffected. The spacer only reserves room, so taps pass it.
 */
describe("GuideTintTop > the money card's button takes the tap", () => {
  it("given the spacer under the hanging card > then it lets taps through to the card (#5923)", () => {
    render(
      createElement(GuideTintTop, {
        card: createElement(View, { testID: "card" }),
        header: createElement(View, { testID: "header" }),
      }),
    );
    const band = screen.getByTestId("header").parentElement;
    const spacer = band?.nextElementSibling as HTMLElement | null;
    expect(spacer?.style.height).toBe("96px");
    expect(spacer?.style.pointerEvents).toBe("none");
  });
});
