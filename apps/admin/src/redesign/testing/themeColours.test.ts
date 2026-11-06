// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import {
  contrastRatio,
  drawnColour,
  ggcColour,
  luminance,
} from "./themeColours";

function el(className: string): Element {
  const node = document.createElement("span");
  node.className = className;
  return node;
}

describe("themeColours (#5705)", () => {
  it("given black and white > then WCAG's 21:1, and 1:1 for a colour on itself", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#1a1f1d", "#1a1f1d")).toBe(1);
    expect(luminance("#000000")).toBe(0);
    expect(luminance("#ffffff")).toBeCloseTo(1, 10);
  });

  it("given a ggc colour > then tokens.json's value per theme, aliases followed", () => {
    expect(ggcColour("info", "light")).toBe("#2457c5");
    expect(ggcColour("info", "dark")).toBe("#9bb8ff");
    expect(ggcColour("focus", "dark")).toBe(ggcColour("accent", "dark"));
    expect(() => ggcColour("nope", "dark")).toThrow(/no ggc colour/);
  });

  it("given a raw hex with no dark twin > then dark keeps the light value, the residue", () => {
    const tile = el("bg-[#EAF0FB] text-ggc-info");
    expect(drawnColour(tile, "bg", "dark")).toBe("#eaf0fb");
    expect(drawnColour(tile, "text", "dark")).toBe("#9bb8ff");
  });

  it("given a dark twin > then it wins in dark and is ignored in light", () => {
    const tile = el("bg-[#EAF0FB] dark:bg-ggc-info-soft text-ggc-info");
    expect(drawnColour(tile, "bg", "light")).toBe("#eaf0fb");
    expect(drawnColour(tile, "bg", "dark")).toBe("#1f2a40");
  });

  it("given a color-mix of two ggc colours > then each channel blended in sRGB, as the browser does", () => {
    const line = el(
      "border dark:border-[color-mix(in_srgb,var(--color-ggc-danger)_60%,var(--color-ggc-surface))]",
    );
    // 0.6 x #ff9b78 + 0.4 x #1a1f1d, channel by channel.
    expect(drawnColour(line, "border", "dark")).toBe("#a36954");
  });

  it("given classes that are not colours or are states > then they are skipped", () => {
    const button = el(
      "border-2 text-ggc-body hover:bg-ggc-line disabled:text-ggc-ink-disabled bg-ggc-surface text-ggc-danger border-ggc-line",
    );
    expect(drawnColour(button, "bg", "light")).toBe("#ffffff");
    expect(drawnColour(button, "text", "light")).toBe("#c2410c");
    expect(drawnColour(button, "border", "dark")).toBe("#2a322f");
  });

  it("given a class it cannot read, two colours for one part, or none > then it throws rather than guess", () => {
    expect(() => drawnColour(el("bg-[rgb(0,0,0)]"), "bg", "dark")).toThrow(
      /cannot read/,
    );
    expect(() => drawnColour(el("bg-ggc-ink/55"), "bg", "dark")).toThrow(
      /alpha/,
    );
    expect(() =>
      drawnColour(el("bg-ggc-surface bg-[#ffffff]"), "bg", "light"),
    ).toThrow(/more than one/);
    expect(() => drawnColour(el("rounded-ggc-md"), "bg", "dark")).toThrow(
      /no bg colour/,
    );
  });
});
