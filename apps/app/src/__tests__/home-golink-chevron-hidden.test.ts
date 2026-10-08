import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const homeSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../screens/CustomerHomeScreen.tsx"),
  "utf8",
);

describe("CustomerHomeScreen > GoLink sheet chevron (#1122)", () => {
  it("given the mobile content sheet > then the chevron is gated on goLinkMode !== hidden", () => {
    expect(homeSource).toContain('goLinkMode !== "hidden"');
    expect(homeSource).toContain('testID="mobile-tablet-golink-sheet-toggle"');
    // Chevron must not render unconditionally next to homeSections. The local
    // design mix (never in release builds) gives it the main banner to cover instead.
    expect(homeSource).toMatch(
      /\(mixBannerCover \|\| goLinkMode !== "hidden"\) \? \(\s*<MotionPressable[\s\S]*mobile-tablet-golink-sheet-toggle/,
    );
    // The bypass is the mix switch and nothing else, which is always off in release
    // builds (design-mix.test.ts), so #1122 still holds for members.
    expect(homeSource).toContain('const mixBannerCover = isDesignMixOn("homeBannerCover");');
  });
});
