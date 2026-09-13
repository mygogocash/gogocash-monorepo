import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Every gradient must render on the PHONE, not only in the browser.
 *
 * Same defect wallet-hero-gradient-native.test.ts locked down for one surface:
 * `backgroundImage` is a react-native-web property, React Native has no CSS
 * gradients, so the shipped app silently paints the flat fallback while the
 * browser shows the fade — "you made the colour flat everywhere". Six more
 * surfaces carried the same pattern, each with its own apologetic comment.
 * This suite retires the pattern repo-wide instead of one file at a time.
 *
 * The one legitimate holder of a CSS gradient string is webDesignParity.ts —
 * DATA quoting the web build for reference, byte-locked to it, never applied
 * as a style. Everything else paints with react-native-svg, the only gradient
 * mechanism this app has (see the quest suite's identical assertion).
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

/* Line comments stripped FIRST — a `/*` inside one opens a fake block comment
   and swallows the code behind it (same guard as the referral suites). */
const stripComments = (source: string) =>
  source.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");

/** The six surfaces converted off `backgroundImage` on 2026-08-15. */
const CONVERTED = [
  "src/screens/home/homeAssets.ts",
  "src/screens/home/MobileTabletHomeHeader.tsx",
  "src/screens/home/DesktopGoLinkBanner.tsx",
  "src/screens/CustomerCreditScoreScreen.tsx",
  "src/components/CustomerProfileBar.tsx",
  "src/components/CustomerProfileMenu.tsx",
  "src/components/ProfileHeroCard.tsx",
];

describe("native gradient parity — no web-only gradient styles anywhere", () => {
  it.each(CONVERTED)(
    "%s > given native has no CSS gradients > then it does not use backgroundImage",
    (file) => {
      expect(stripComments(read(file))).not.toContain("backgroundImage");
    },
  );

  it("no OTHER source file quietly reintroduces the pattern", () => {
    // Repo-wide walk so the next web-only gradient fails here by name instead
    // of shipping another flat surface. webDesignParity.ts is the one allowed
    // holder (reference data, not style); test files may quote the property.
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(path.join(mobileRoot, dir), {
        withFileTypes: true,
      })) {
        const relative = `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
          if (entry.name !== "__tests__" && entry.name !== "node_modules") {
            walk(relative);
          }
          continue;
        }
        if (!/\.(ts|tsx)$/.test(entry.name)) continue;
        if (/\.(test|spec)\.tsx?$/.test(entry.name)) continue;
        if (relative === "src/design/webDesignParity.ts") continue;
        if (stripComments(read(relative)).includes("backgroundImage")) {
          offenders.push(relative);
        }
      }
    };
    walk("src");

    expect(offenders).toEqual([]);
  });

  it.each([
    // Each converted surface paints with react-native-svg instead.
    ["src/screens/home/MobileTabletHomeHeader.tsx"],
    ["src/screens/home/DesktopGoLinkBanner.tsx"],
    ["src/screens/CustomerCreditScoreScreen.tsx"],
    ["src/components/CustomerProfileBar.tsx"],
    ["src/components/CustomerProfileMenu.tsx"],
    ["src/components/ProfileHeroCard.tsx"],
  ])("%s > paints its gradient with react-native-svg", (file) => {
    const source = read(file);
    expect(
      source.includes('from "react-native-svg"') ||
        source.includes('from "@mobile/components/GradientFill"'),
    ).toBe(true);
  });
});

/*
 * The referral "Refer & Earn" capsule painted its fade with a percentage-sized
 * Svg (`LinearGradientFill` with no `size`), which measures against a box that
 * is still growing: the gradient rendered narrower than the capsule and
 * vertically offset, so its square edges showed against the green band instead
 * of filling it. `overflow: "hidden"` could not help — the fill was smaller
 * than the clip, not larger.
 *
 * The remedy is the one MobileTabletHomeHeader already uses for the same
 * symptom: measure the box with onLayout and hand the fill real numbers.
 */
describe("referral earn capsule gradient", () => {
  const screen = read("src/screens/CustomerReferralScreen.tsx");

  it("measures the capsule instead of trusting a percentage box", () => {
    expect(screen).toMatch(/onLayout=\{/);
    expect(screen).toMatch(/size=\{earnPanelSize \?\? undefined\}/);
  });

  it("remounts the fill when the measured box changes", () => {
    // Without a size-keyed remount the Svg keeps its first viewBox and the
    // fade stops covering as soon as the capsule reflows (a longer invite link
    // or a translated label is enough).
    expect(screen).toMatch(/key=\{earnPanelSize/);
  });
});
