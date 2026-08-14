import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * The wallet hero's fade has to render on the PHONE, not only in the browser.
 *
 * THE DEFECT: the panel's gradient was applied through `backgroundImage`, which is a
 * react-native-web property. React Native itself has no CSS gradients, so on iOS and Android
 * the style is dropped and the panel falls back to its flat `backgroundColor` — the file said
 * as much in a comment ("native ignores backgroundImage") without treating it as a bug.
 *
 * The founder saw it as "you made the colour flat everywhere": the local browser build showed
 * the fade, the shipped app did not, from the same source.
 *
 * THE FIX: paint it with react-native-svg, which is what every other gradient in this app
 * already uses (the notch strip a few lines below it, the quest rank card, the payout method
 * card). One surface, both platforms, no fallback to explain.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const shell = fs.readFileSync(
  path.resolve(testDir, "../components/AccountPageShell.tsx"),
  "utf8",
);
/* Line comments stripped FIRST — a `/*` inside one opens a fake block comment and swallows
   the code behind it. Needed because the file explains why `backgroundImage` was dropped,
   and prose about a property must not read as a use of it. */
const code = shell
  .replace(/\/\/.*$/gm, "")
  .replace(/\/\*[\s\S]*?\*\//g, "");

describe("the wallet hero panel's fade", () => {
  it("is not applied through a web-only property", () => {
    expect(code).not.toContain("backgroundImage");
  });

  it("is painted with react-native-svg, so the phone gets it too", () => {
    expect(shell).toContain("WALLET_HERO_PANEL_GRADIENT");
    expect(shell).toMatch(/<LinearGradient[\s\S]{0,400}WALLET_HERO_PANEL_GRADIENT/);
  });

  it("keeps both palettes' stops, rather than collapsing to one fade", () => {
    // The light fade deliberately stops in mint (#EDF6F1) instead of the page background,
    // or the card's bottom edge dissolves into the page — owner call 2026-08-12, option B.
    expect(shell).toContain("#EDF6F1");
    expect(shell).toContain("#A9DBC6");
  });

  it("keeps a flat colour underneath, so a failed paint is never a blank card", () => {
    expect(shell).toMatch(/backgroundColor: pickThemed\(colors, "#E4F1EA", "#EDF3EF"\)/);
  });

  it("draws the fade BEHIND the notch, or the dip would be painted over", () => {
    const panelStart = shell.indexOf("styles.walletHeroPanelBody");

    expect(shell.indexOf("WALLET_HERO_PANEL_GRADIENT", panelStart)).toBeLessThan(
      shell.indexOf("WALLET_HERO_NOTCH_VIEWBOX", panelStart),
    );
  });
});

describe("the notch dip", () => {
  /*
   * Founder call: dead centre. It measured 209.8 against a card centre of 210 — a fifth of a
   * pixel, invisible — but the SOURCE was asymmetric: 112.974 units of gap on the left against
   * 113.427 on the right. Pinned here so the geometry is exact rather than near enough.
   */
  it("has equal gaps either side, in the source not just on screen", () => {
    const viewBox = shell.match(/WALLET_HERO_NOTCH_VIEWBOX = "([^"]+)"/)?.[1];
    const path_ = shell.match(/WALLET_HERO_NOTCH_PATH =\s*\n?\s*"([^"]+)"/)?.[1];

    expect(viewBox, "viewBox is not declared").toBeDefined();
    expect(path_, "path is not declared").toBeDefined();

    const [minX, , width] = viewBox!.split(" ").map(Number);
    /*
     * Parsed per command rather than by taking every other number: this path mixes `C`
     * (three x/y pairs) with `H` (an x on its own), so the coordinates do NOT simply
     * alternate. Reading them as pairs finds 113.3 as both the leftmost and rightmost point
     * and calls a 126-unit-wide notch symmetric.
     */
    const xs: number[] = [];
    for (const [, command, body] of path_!.matchAll(/([MLCH])([^MLCHZ]*)/g)) {
      const nums = (body.match(/-?[\d.]+/g) ?? []).map(Number);
      if (command === "H") xs.push(...nums);
      else nums.forEach((value, index) => index % 2 === 0 && xs.push(value));
    }
    const left = Math.min(...xs);
    const right = Math.max(...xs);

    expect(right - left, "the notch should be ~126 units wide").toBeGreaterThan(100);

    expect(left - minX).toBeCloseTo(minX + width - right, 3);
  });
});
