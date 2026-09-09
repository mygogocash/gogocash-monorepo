import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const homeSource = readFileSync(
  resolve(srcRoot, "screens/CustomerHomeScreen.tsx"),
  "utf8",
);
const modalSource = readFileSync(
  resolve(srcRoot, "components/AppOpenPopupModal.tsx"),
  "utf8",
);

function occurrences(haystack: string, needle: string): number[] {
  const found: number[] = [];
  let cursor = haystack.indexOf(needle);
  while (cursor !== -1) {
    found.push(cursor);
    cursor = haystack.indexOf(needle, cursor + 1);
  }
  return found;
}

describe("CustomerHomeScreen > app-open popup wiring", () => {
  it("given the home screen > then it imports the popup modal", () => {
    expect(homeSource).toContain(
      'import { AppOpenPopupModal } from "@mobile/components/AppOpenPopupModal";',
    );
  });

  it("given the desktop and mobile branches > then the popup is mounted in BOTH", () => {
    const popup = occurrences(homeSource, "<AppOpenPopupModal />");
    expect(popup).toHaveLength(2);
  });

  it("given the retired hardcoded intro (#1116) > then IntroAfterLoginModal is gone", () => {
    expect(homeSource).not.toContain("IntroAfterLoginModal");
    expect(homeSource).not.toContain("introModalSession");
  });
});

describe("AppOpenPopupModal > artwork-shaped card", () => {
  it("given the card > then its size comes from the shared layout helper", () => {
    expect(modalSource).toContain("appOpenPopupCardFrame({");
    expect(modalSource).toContain("height: cardFrame.height");
    expect(modalSource).toContain("width: cardFrame.width");
  });

  it("given the retired fixed frame > then no aspect ratio is pinned on the card", () => {
    expect(modalSource).not.toContain("aspectRatio");
    expect(modalSource).not.toContain("maxWidth");
  });

  it("given the artwork > then it reports its own pixels back to the card", () => {
    expect(modalSource).toContain("onLoad={handleImageLoad}");
    expect(modalSource).toContain(
      "setImageRatio(appOpenPopupImageRatio(event))",
    );
  });

  // expo-image 57 hands the load payload over FLAT on web; `nativeEvent` only
  // exists on native (and is deprecated there). Reading through it would work
  // on a phone and silently leave the web card unsized.
  it("given the load payload > then it is read flat, never through nativeEvent", () => {
    expect(modalSource).not.toContain("nativeEvent");
  });

  // Crossing the desktop breakpoint swaps the artwork under the same popup id.
  it("given the measured ratio > then it is discarded per artwork URI", () => {
    expect(modalSource).toContain("setImageRatio(null);");
    expect(modalSource).toContain("}, [imageUri]);");
  });

  // The card resizes around its centre, so the close control moves when the
  // artwork lands and the promo link takes over the corner it left.
  it("given a tap right after the card resizes > then it cannot open the link", () => {
    expect(modalSource).toContain("appOpenPopupTapFollowsResize(");
    expect(modalSource).toContain("cardResizedAt.current = Date.now();");
  });

  // Size and glyph differ by tier, so they cannot live in the themed sheet —
  // it never sees the viewport. Same source the height floor reserves against.
  it("given the close control > then its size and glyph come from the layout module", () => {
    expect(modalSource).toContain("appOpenPopupCloseControl(viewportWidth)");
    expect(modalSource).toContain("height: closeControl.size");
    expect(modalSource).toContain("fontSize: closeControl.glyph");
    expect(modalSource).toContain("hitSlop={closeControl.hitSlop}");
    expect(modalSource).toContain("top: APP_OPEN_POPUP_CLOSE_INSET");
  });
});

describe("AppOpenPopupModal > motion contract", () => {
  it("given the entrance animation > then it drives only opacity and transform", () => {
    expect(modalSource).toContain("opacity: entrance");
    expect(modalSource).toContain("scale: entrance.interpolate(");
    expect(modalSource).not.toMatch(
      /(width|height|top|left|right|bottom|margin\w*|padding\w*|backgroundColor|borderRadius|fontSize)\s*:\s*entrance/,
    );
  });

  it("given the reduce-motion preference > then the component reads it", () => {
    expect(modalSource).toContain("useReducedMotion");
    expect(modalSource).toContain("entrance.setValue(1)");
  });

  it("given the animation timing > then it comes from the shared motion tokens", () => {
    expect(modalSource).toContain("motion.duration.base");
    expect(modalSource).toContain("useNativeDriver: motion.useNativeDriver");
  });

  it("given the retired intro overlay (#1116) > then the popup no longer yields to it", () => {
    expect(modalSource).not.toContain("isIntroModalOnScreen");
    expect(modalSource).not.toContain("subscribeIntroModal");
    expect(modalSource).not.toContain("introModalSession");
  });
});
