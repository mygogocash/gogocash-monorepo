import { createElement, type ReactNode } from "react";
import { render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// designMix.ts reads EXPO_PUBLIC_DESIGN_MIX on use, and only in a dev build.
vi.hoisted(() => {
  process.env.EXPO_PUBLIC_DESIGN_MIX = "appTextRules";
});

import { ShopDirectoryCategoryAside } from "@mobile/screens/discovery/ShopDirectoryCategoryAside";
import { createHomeScreenStyles } from "@mobile/screens/home/customerHomeStyles";
import { HomeScreenThemeProvider, useHomeScreenStyles } from "@mobile/screens/home/homeScreenHooks";
import { getThemeSurfaces } from "@mobile/theme/themeSurfaces";
import { lightColors } from "@mobile/theme/colorPalettes";
import { sectionHeaderStyle } from "@mobile/theme/sectionHeader";
import { typography } from "@mobile/theme/tokens";
import { v2Type } from "@mobile/theme/v2Tokens";

const SECTION_TITLE = { fontSize: 16, fontWeight: "700" };

describe("section titles in the local design mix: 16 Bold everywhere (owner, 2026-10-07)", () => {
  it("locked section header > given the app text rules > then it is 16 Bold", () => {
    expect(sectionHeaderStyle(lightColors)).toMatchObject(SECTION_TITLE);
  });

  it("new-design section style > given the app text rules > then it is 16 Bold", () => {
    expect(v2Type.section).toMatchObject(SECTION_TITLE);
  });

  it("section title size setting > given the app text rules > then it is 16", () => {
    expect(typography.sectionTitle).toBe(16);
  });

  it("Home section titles > given the app text rules > then both sizes are 16 Bold", () => {
    const surfaces = getThemeSurfaces(lightColors, "light");
    const value = { colors: lightColors, styles: createHomeScreenStyles(lightColors, surfaces), surfaces };
    const wrapper = ({ children }: { children: ReactNode }) => createElement(HomeScreenThemeProvider, { value, children });
    const { result } = renderHook(() => useHomeScreenStyles(), { wrapper });
    expect(result.current.sectionTitle).toMatchObject(SECTION_TITLE);
    expect(result.current.sectionTitleSmall).toMatchObject(SECTION_TITLE);
  });

  it("Shops categories title > given the app text rules > then it is 16 Bold", () => {
    render(
      createElement(ShopDirectoryCategoryAside, {
        activeCategory: "All",
        isDesktop: false,
        onSelectCategory: () => undefined,
        width: 390,
      }),
    );
    const title = screen.getByTestId("shop-directory-category-title");
    expect(getComputedStyle(title).fontSize).toBe("16px");
    expect(getComputedStyle(title).fontWeight).toBe("700");
  });
});
