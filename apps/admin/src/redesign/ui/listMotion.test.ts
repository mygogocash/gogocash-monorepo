/**
 * #5709 M4: list and loading motion. The sheen, the slide and the fades are
 * the M1 duration and easing variables. Reduced motion keeps the skeleton
 * still and turns a slide into a short fade. Nothing here animates layout.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  CONTENT_IN,
  FADE_OUT,
  ROW_CASCADE_CAP,
  ROW_CASCADE_STEP_S,
  ROW_ENTER_Y,
  SHIMMER,
  SLIDE_IN,
  rowEnterProps,
} from "./listMotion";
import { DROP_IN } from "./interactiveMotion";
import { DURATION_MS, EASING, cubicBezier } from "./motionTokens";

const ui = (name: string) => readFileSync(resolve(__dirname, name), "utf8");

/** The list-motion block of the app stylesheet, between its markers. */
const globals = readFileSync(
  resolve(__dirname, "../../app/globals.css"),
  "utf8",
);
const LIST_MOTION_CSS = globals.slice(
  globals.indexOf("/* list-motion:start"),
  globals.indexOf("/* list-motion:end */"),
);

function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, selector).not.toBeNull();
  return match![1]!;
}

const reduced = LIST_MOTION_CSS.slice(
  LIST_MOTION_CSS.indexOf("@media (prefers-reduced-motion: reduce)"),
);

describe("list motion classes (#5709 M4)", () => {
  it("names the sheen, the slide, the content fade and the cover fade", () => {
    expect(SHIMMER).toBe("ggc-shimmer");
    expect(SLIDE_IN).toBe("ggc-slide-in");
    expect(CONTENT_IN).toBe("ggc-content-in");
    expect(FADE_OUT).toBe("ggc-fade-out");
  });

  it("sweeps the sheen with a transform on the page duration, not a background position", () => {
    expect(LIST_MOTION_CSS).not.toContain("background-position");
    expect(LIST_MOTION_CSS).toContain("translate3d");
    const sweep = rule(LIST_MOTION_CSS, "@keyframes ggc-shimmer-sweep");
    expect(sweep).toContain("translate3d");
    expect(rule(LIST_MOTION_CSS, ".ggc-shimmer::before")).toContain(
      "calc(var(--duration-ggc-page) * 4)",
    );
  });

  it("slides in on the small duration and the enter curve", () => {
    expect(rule(LIST_MOTION_CSS, ".ggc-slide-in").trim()).toBe(
      "animation: ggc-slide-in var(--duration-ggc-small) var(--easing-ggc-enter) both;",
    );
  });

  it("fades content in on the small duration and the enter curve", () => {
    expect(rule(LIST_MOTION_CSS, ".ggc-content-in").trim()).toBe(
      "animation: ggc-fade-in var(--duration-ggc-small) var(--easing-ggc-enter) both;",
    );
  });

  it("fades the cover out on the small duration and the exit curve", () => {
    expect(rule(LIST_MOTION_CSS, ".ggc-fade-out").trim()).toBe(
      "animation: ggc-fade-out var(--duration-ggc-small) var(--easing-ggc-exit) both;",
    );
  });

  it("stops the sheen when the cover fades", () => {
    const stop = rule(
      LIST_MOTION_CSS,
      ".ggc-fade-out.ggc-shimmer::before,\n.ggc-fade-out .ggc-shimmer::before",
    );
    expect(stop).toContain("animation: none");
    expect(stop).toContain("opacity: 0");
  });

  it("keeps every keyframe to opacity and transform", () => {
    const frames = [
      ...LIST_MOTION_CSS.matchAll(/@keyframes\s+[\w-]+\s*\{([\s\S]*?)\n\}/g),
    ].map((match) => match[1] ?? "");
    expect(frames.length).toBe(6);
    for (const frame of frames) {
      expect(frame).not.toMatch(
        /\b(?:height|width|top|left|right|bottom|margin|padding)\s*:/,
      );
    }
  });

  it("reduced motion holds the sheen still", () => {
    expect(rule(reduced, ".ggc-shimmer::before")).toContain("animation: none");
    expect(rule(reduced, ".ggc-shimmer::before")).toContain("opacity: 0");
  });

  it("reduced motion turns a slide into a short linear fade", () => {
    const slide = rule(reduced, ".ggc-slide-in");
    expect(slide).toContain("animation-name: ggc-fade-in");
    expect(slide).toContain("animation-duration: var(--duration-ggc-micro)");
    expect(slide).toContain("animation-timing-function: linear");
    expect(slide).not.toContain("ggc-slide-in");
  });

  it("reduced motion shortens the content fade and keeps it a fade", () => {
    const content = rule(reduced, ".ggc-content-in");
    expect(content).toContain("animation-duration: var(--duration-ggc-micro)");
    expect(content).toContain("animation-timing-function: linear");
    expect(content).not.toContain("animation-name");
  });

  it("reduced motion shortens the cover fade and keeps the fade-out name", () => {
    const fade = rule(reduced, ".ggc-fade-out");
    expect(fade).toContain("animation-name: ggc-fade-out");
    expect(fade).toContain("animation-duration: var(--duration-ggc-micro)");
    expect(fade).toContain("animation-timing-function: linear");
  });
});

describe("row enter (#5709 M4)", () => {
  // Owner's pick of 14 Nov 2026, "Like the app": rows rise 10px and settle in
  // a soft wave on duration-glide and ease-glide.
  it("rises 10px on duration-glide and ease-glide, and the cascade stops at the fifth row", () => {
    const first = rowEnterProps(false, 0);
    expect(first.initial).toEqual({ opacity: 0, y: ROW_ENTER_Y });
    expect(ROW_ENTER_Y).toBe(10);
    expect(first.animate).toEqual({ opacity: 1, y: 0 });
    expect(first.transition).toEqual({
      duration: DURATION_MS.glide / 1000,
      ease: cubicBezier(EASING.glide),
      delay: 0,
    });
    expect(rowEnterProps(false, 4).transition).toHaveProperty(
      "delay",
      ROW_CASCADE_CAP * ROW_CASCADE_STEP_S,
    );
    expect(rowEnterProps(false, 9).transition).toHaveProperty(
      "delay",
      ROW_CASCADE_CAP * ROW_CASCADE_STEP_S,
    );
    expect(ROW_CASCADE_CAP * ROW_CASCADE_STEP_S).toBeCloseTo(0.16);
  });

  it("reduced motion fades opacity only, on the micro duration, with no rise and no delay", () => {
    const enter = rowEnterProps(true, 9);
    expect(enter.initial).toEqual({ opacity: 0 });
    expect(enter.animate).toEqual({ opacity: 1 });
    expect(enter.initial).not.toHaveProperty("y");
    expect(enter.transition).toEqual({
      duration: DURATION_MS.micro / 1000,
      ease: "linear",
    });
    expect(enter.transition).not.toHaveProperty("delay");
  });
});

describe("list motion wiring (#5709 M4)", () => {
  it("the table enters on motion elements and never animates a row out", () => {
    const source = ui("DataTable.tsx");
    expect(source).toContain("<m.tr");
    expect(source).toContain("<m.li");
    expect(source).toContain("useRowMotion");
    expect(source).toContain("showSkeleton ? [] :");
    expect(source).not.toContain("AnimatePresence");
    expect(source).not.toContain("exit={");
    expect(source).not.toContain("layoutId");
    expect(source).not.toMatch(/<m\.(?:tr|li)[^>]*\blayout=/);
  });

  it("a toast drops in from above on the app's settle curve, and the waiting line slides in", () => {
    const source = ui("ToastStack.tsx");
    const box = source.slice(
      source.indexOf("const BOX"),
      source.indexOf("function useHeldTimer"),
    );
    expect(box).toContain("DROP_IN");
    const waiting = source.slice(
      source.indexOf("waiting > 0"),
      source.indexOf('role="status"'),
    );
    expect(waiting).toContain("SLIDE_IN");
    expect(ui("Toast.tsx")).toContain("DROP_IN");
  });

  it("drops a toast 14px on duration-drop and ease-settle, and reduced motion only fades it", () => {
    expect(DROP_IN).toBe("ggc-drop-in");
    const drop = rule(LIST_MOTION_CSS, "@keyframes ggc-drop-in");
    expect(drop).toContain("translateY(-14px)");
    const use = rule(LIST_MOTION_CSS, ".ggc-drop-in");
    expect(use).toContain("var(--duration-ggc-drop)");
    expect(use).toContain("var(--easing-ggc-settle)");
    expect(rule(reduced, ".ggc-drop-in")).toContain("ggc-fade-in");
  });

  it("lives in the app stylesheet, never in a style tag a page would read as text", () => {
    expect(LIST_MOTION_CSS).toContain("@keyframes ggc-shimmer-sweep");
    for (const file of [
      "DataTable.tsx",
      "StateBlock.tsx",
      "ToastStack.tsx",
      "ErrorLine.tsx",
      "listMotion.tsx",
    ]) {
      expect(ui(file), file).not.toMatch(/<style\b/);
    }
  });

  it("the wait line slides in and a decision line does not", () => {
    const source = ui("ErrorLine.tsx");
    const wait = source.slice(
      source.indexOf("function WaitLine"),
      source.indexOf("function AboutWords"),
    );
    const decision = source.slice(
      source.indexOf("function DecisionLine"),
      source.indexOf("export default function ErrorLine"),
    );
    expect(wait).toContain("${SLIDE_IN}");
    expect(decision).not.toContain("SLIDE_IN");
  });
});
