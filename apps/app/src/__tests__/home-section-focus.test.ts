import { Platform } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  HOME_TOP_BRANDS_HREF,
  HOME_TOP_BRANDS_SECTION,
  isHomeTopBrandsSection,
  scrollHomeTopBrandsIntoView,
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

describe("scrolling to Top Brands", () => {
  const originalOS = Platform.OS;

  afterEach(() => {
    Platform.OS = originalOS;
    vi.unstubAllGlobals();
  });

  /** A document holding one element with `testID` (RN Web → data-testid). */
  function documentWith(testID: string | null) {
    const scrollIntoView = vi.fn();
    vi.stubGlobal("document", {
      querySelector: (selectors: string) =>
        testID !== null &&
        selectors
          .split(",")
          .some((selector) => selector.trim() === `[data-testid="${testID}"]`)
          ? { scrollIntoView }
          : null,
    });
    return scrollIntoView;
  }

  it.each(["home-top-brands", "home-v2-top-brands"])(
    "scrolls the %s block into view on web",
    (testID) => {
      Platform.OS = "web";
      const scrollIntoView = documentWith(testID);
      const onNativeScroll = vi.fn();
      scrollHomeTopBrandsIntoView(onNativeScroll);
      expect(scrollIntoView).toHaveBeenCalledWith({
        behavior: "smooth",
        block: "start",
      });
      expect(onNativeScroll).not.toHaveBeenCalled();
    },
  );

  it("never runs the native fallback on web, where findNodeHandle throws", () => {
    Platform.OS = "web";
    documentWith(null);
    const onNativeScroll = vi.fn(() => {
      throw new Error("findNodeHandle is not supported on web");
    });
    expect(() => scrollHomeTopBrandsIntoView(onNativeScroll)).not.toThrow();
    expect(onNativeScroll).not.toHaveBeenCalled();
  });

  it("uses the native scroll on iOS and Android", () => {
    Platform.OS = "ios";
    const onNativeScroll = vi.fn();
    scrollHomeTopBrandsIntoView(onNativeScroll);
    expect(onNativeScroll).toHaveBeenCalledTimes(1);
  });
});
