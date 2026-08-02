import { describe, expect, it } from "vitest";

import {
  HOME_TOP_BRANDS_HREF,
  HOME_TOP_BRANDS_SECTION,
  isHomeTopBrandsSection,
} from "@mobile/screens/home/homeSectionFocus";

describe("home section focus", () => {
  it("builds the Top Brands deep link used by the quest tips CTA", () => {
    expect(HOME_TOP_BRANDS_SECTION).toBe("top-brands");
    expect(HOME_TOP_BRANDS_HREF).toBe("/?section=top-brands");
  });

  it("recognizes section=top-brands from expo-router params", () => {
    expect(isHomeTopBrandsSection("top-brands")).toBe(true);
    expect(isHomeTopBrandsSection(["top-brands"])).toBe(true);
    expect(isHomeTopBrandsSection("banner")).toBe(false);
    expect(isHomeTopBrandsSection(undefined)).toBe(false);
  });
});
