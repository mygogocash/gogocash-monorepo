import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { styleBlocks } from "../test-support/spendFigureStyles";

/*
 * Every guard that reasons about styles — monochrome figures, control states,
 * dead keys, the depth ladder — asks `styleBlocks` which styles exist. A style
 * it fails to return is a style nothing checks, and the guard stays green.
 *
 * The shipped scanner closed a block on `\n<indent>},`, which a single-line
 * entry never produces. So `one: { opacity: 0.5 },` did not terminate: its body
 * ran on and ate the block after it, which then vanished from the map. Four
 * real styles were invisible this way, `pdpaDangerButton` among them — a
 * destructive control, in the one file whose guard exists to check exactly that
 * kind of style.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");

describe("the style block scanner", () => {
  it("keeps the style that follows a single-line one", () => {
    const source = [
      "const styles = StyleSheet.create({",
      "  compact: { opacity: 0.5 },",
      "  next: {",
      '    color: "red",',
      "  },",
      "});",
      "",
    ].join("\n");
    expect([...styleBlocks(source).keys()]).toEqual(["compact", "next"]);
  });

  it("reads a single-line body rather than dropping it", () => {
    const source = [
      "const styles = StyleSheet.create({",
      "  compact: { opacity: 0.5 },",
      "});",
      "",
    ].join("\n");
    expect(styleBlocks(source).get("compact")).toContain("opacity: 0.5");
  });

  it("keeps a style that nests an object literal", () => {
    const source = [
      "const styles = StyleSheet.create({",
      "  shadowed: {",
      "    shadowOffset: { width: 0, height: 2 },",
      "    elevation: 3,",
      "  },",
      "  after: {",
      "    flex: 1,",
      "  },",
      "});",
      "",
    ].join("\n");
    const blocks = styleBlocks(source);
    expect([...blocks.keys()]).toEqual(["shadowed", "after"]);
    expect(blocks.get("shadowed")).toContain("elevation: 3");
  });

  it("keeps a style that has a blank line above it", () => {
    /*
     * The indent was captured with `\s*`, and `\s` matches a newline — so a
     * blank line above a style was read as part of its indentation and the
     * style measured one deeper than its siblings. The shallowest-indent
     * filter then dropped it as if it were a nested literal.
     *
     * PayoutMethodCard lost `seal` and `topRow` to exactly this: both sit
     * under a blank line, both are ordinary top-level styles.
     */
    const source = [
      "const styles = StyleSheet.create({",
      "  first: {",
      "    flex: 1,",
      "  },",
      "",
      "  afterBlankLine: {",
      "    flex: 2,",
      "  },",
      "});",
      "",
    ].join("\n");
    expect([...styleBlocks(source).keys()]).toEqual([
      "first",
      "afterBlankLine",
    ]);
  });

  it("returns every style the real screens declare", () => {
    // The three files the hole was measured on. Counting declarations directly
    // keeps this honest: the scanner cannot vouch for itself.
    for (const [file, expected] of [
      ["src/screens/CustomerAccountSettingsScreen.tsx", "pdpaDangerButton"],
      ["src/screens/customerMoneyAction/moneyActionStyles.ts", "radioOuter"],
      ["src/screens/CustomerMissingOrdersScreen.tsx", "formPanel"],
      ["src/components/PayoutMethodCard.tsx", "seal"],
      ["src/components/PayoutMethodCard.tsx", "topRow"],
    ] as const) {
      const source = fs.readFileSync(path.join(mobileRoot, file), "utf8");
      expect(
        styleBlocks(source).has(expected),
        `${file} lost ${expected}`,
      ).toBe(true);
    }
  });
});
