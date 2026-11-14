/**
 * #5709 M3: the press, hover and selected recipes are transform, opacity or
 * colour on the M1 utilities. A scale sits behind `motion-safe`, so reduced
 * motion drops the movement. None of the strings names a layout property.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  PRESS,
  ROW_COLOR,
  ROW_GROUP,
  ROW_HOVER,
  ROW_HOVER_PIN,
  TURN,
} from "./interactiveMotion";

const RECIPES = [PRESS, TURN, ROW_COLOR, ROW_HOVER, ROW_HOVER_PIN, ROW_GROUP];

/** A class that would animate a layout property, or a raw duration or curve. */
const LAYOUT_OR_RAW =
  /(?:^|[\s:])(?:transition-(?:all|width|height|spacing)|duration-(?!ggc-)|ease-(?!ggc-)|animate-(?:width|height)|(?:top|left|right|bottom|inset|m[trblxy]?|p[trblxy]?|w|h)-)/;

describe("interactive motion recipes (#5709 M3)", () => {
  // Owner's pick of 14 Nov 2026, "Like the app": the press shrinks to 97% the
  // instant it is touched (duration-press, ease-glide) and springs back on the
  // app's press spring (duration-release, ease-settle).
  it("a press shrinks to 97% at once and springs back, and reduced motion and a disabled control never scale", () => {
    expect(PRESS).toBe(
      "transition-ggc duration-ggc-release ease-ggc-settle motion-safe:not-disabled:active:scale-[0.97] active:duration-ggc-press active:ease-ggc-glide",
    );
    const scale = PRESS.split(/\s+/).filter((token) => token.includes("scale"));
    expect(scale).toEqual(["motion-safe:not-disabled:active:scale-[0.97]"]);
  });

  it("a press never lists a shadow, so a toggle's selected shadow snaps while its highlight glides", () => {
    expect(PRESS).not.toContain("shadow");
  });

  it("a fold's arrow turns on duration-medium and ease-glide, the app's accordion arrow", () => {
    expect(TURN).toBe("transition-ggc duration-ggc-medium ease-ggc-glide");
  });

  it("a row eases colour only: hover is subtle, a pin listens to group/row, and a row does not scale", () => {
    expect(ROW_COLOR).toBe("transition-ggc duration-ggc-micro");
    expect(ROW_HOVER).toBe("hover:bg-ggc-subtle");
    expect(ROW_HOVER_PIN).toBe("group-hover/row:bg-ggc-subtle");
    expect(ROW_GROUP).toBe("group/row");
    for (const recipe of [ROW_COLOR, ROW_HOVER, ROW_HOVER_PIN, ROW_GROUP]) {
      expect(recipe).not.toContain("scale");
    }
  });

  it("no recipe transitions a layout property or a raw duration", () => {
    for (const recipe of RECIPES) {
      expect(recipe, recipe).not.toMatch(LAYOUT_OR_RAW);
    }
  });

  it("the dock indicator glides on the kit spring by transform, and reduced motion paints the pill in place", () => {
    const source = readFileSync(
      resolve(__dirname, "../frame/FrameDock.tsx"),
      "utf8",
    );
    expect(source).toContain("animate={{ x:");
    expect(source).toContain("transition={KIT_SPRING}");
    expect(source).toContain("ready && !reduced && currentIndex >= 0");
    expect(source).toContain("initial={false}");
    expect(source).not.toMatch(
      /animate=\{\{[^}]*\b(?:width|height|left|top|margin|padding)\b/,
    );
    expect(source).not.toContain("layoutId");
    expect(source).toContain("${PRESS}");
  });
});
