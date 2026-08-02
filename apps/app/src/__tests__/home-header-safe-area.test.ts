import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { resolveMobileTabletHomeHeaderPaddingTop } from "@mobile/screens/home/homeHeaderSafeArea";

describe("home header safe area", () => {
  it("resolveMobileTabletHomeHeaderPaddingTop > given zero inset > then keeps the designed content padding", () => {
    expect(
      resolveMobileTabletHomeHeaderPaddingTop(0, { isTabletFrame: false }),
    ).toBe(28);
    expect(
      resolveMobileTabletHomeHeaderPaddingTop(0, { isTabletFrame: true }),
    ).toBe(42);
  });

  it("resolveMobileTabletHomeHeaderPaddingTop > given an iOS status-bar inset > then clears the OS system bar", () => {
    // Dynamic Island / notch status bar is typically ~47–59pt.
    expect(
      resolveMobileTabletHomeHeaderPaddingTop(59, { isTabletFrame: false }),
    ).toBe(87);
    expect(
      resolveMobileTabletHomeHeaderPaddingTop(47, { isTabletFrame: true }),
    ).toBe(89);
  });

  it("MobileTabletHomeHeader > given the home chrome > then applies safe-area padding via the resolver", () => {
    const source = readFileSync(
      path.resolve(
        __dirname,
        "../screens/home/MobileTabletHomeHeader.tsx",
      ),
      "utf8",
    );

    expect(source).toContain('from "react-native-safe-area-context"');
    expect(source).toContain("useSafeAreaInsets");
    expect(source).toContain("resolveMobileTabletHomeHeaderPaddingTop");
    expect(source).toContain("paddingTop:");
  });
});
