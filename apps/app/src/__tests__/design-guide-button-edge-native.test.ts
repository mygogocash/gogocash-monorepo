import { describe, expect, it, vi } from "vitest";

// On a phone the icon edge must be a native shadow: iPhone ignores a CSS drop-shadow filter
// (React Native draws it only behind an experimental flag), so the white icon would lose the
// soft edge its words keep (owner pick 1, 2026-10-15).
vi.mock("react-native", () => ({
  Platform: { OS: "ios", select: <T>(spec: { ios?: T; native?: T; default?: T }) => spec.ios ?? spec.native ?? spec.default },
}));

import { guideButtonIcon, guideButtonWords } from "@mobile/design/guide/guideTokens";

describe("design guide > button edges on iPhone (owner, 2026-10-15)", () => {
  it("button icon edge > given an iPhone > then the icon's wrapper draws a soft deep-green shadow, not a CSS filter", () => {
    const edge = guideButtonIcon() as Record<string, unknown>;
    expect(edge.filter).toBeUndefined();
    expect(edge).toMatchObject({ shadowColor: "rgba(0, 93, 70, 0.48)", shadowOffset: { height: 0, width: 0 }, shadowOpacity: 1, shadowRadius: 1.5 });
  });

  it("button words edge > given an iPhone > then the words keep their native text shadow", () => {
    expect(guideButtonWords()).toMatchObject({ textShadowColor: "rgba(0, 93, 70, 0.48)", textShadowRadius: 1.5 });
  });
});
