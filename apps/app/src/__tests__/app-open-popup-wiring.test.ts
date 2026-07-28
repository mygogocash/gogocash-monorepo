import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const homeSource = readFileSync(resolve(srcRoot, "screens/CustomerHomeScreen.tsx"), "utf8");
const modalSource = readFileSync(resolve(srcRoot, "components/AppOpenPopupModal.tsx"), "utf8");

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
