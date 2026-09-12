import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Three comments in GoGoSpend documented something that was not under them.
 * A comment describing a 38pt camera button sat above a menu with no height;
 * a comment describing the intro's spacing sat above a slip-source union in a
 * screen that declares neither.
 *
 * Anchored by adjacency rather than by presence: "the file contains the text"
 * is exactly the assertion that stayed green while the styles moved out from
 * under it.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string): string =>
  fs.readFileSync(path.join(mobileRoot, "src", relativePath), "utf8");

/** The comment must end within `gap` characters of where the symbol begins. */
function sitsAbove(source: string, comment: string, symbol: string, gap = 40) {
  const at = source.indexOf(comment);
  const target = source.indexOf(symbol);
  expect(at, `comment not found: ${comment.slice(0, 40)}…`).toBeGreaterThan(-1);
  expect(target, `symbol not found: ${symbol}`).toBeGreaterThan(-1);
  const distance = target - (at + comment.length);
  expect(
    distance >= 0 && distance <= gap,
    `"${comment.slice(0, 40)}…" is ${distance} characters from ${symbol}`,
  ).toBe(true);
}

describe("a comment sits on the thing it describes", () => {
  it("the 38pt note is above cameraButton, not above slipMenu", () => {
    const styles = read("spend/spendStyles.ts");
    sitsAbove(styles, "instead of a stray icon.\n     */", "cameraButton: {");
  });

  it("the gradient-id note is above the gradient ids", () => {
    const layout = read("spend/spendLayout.ts");
    sitsAbove(
      layout,
      "/** Gradient ids are module constants — see the Quest card for why. */",
      "export const PANEL_BASE_GRADIENT_ID",
    );
  });

  it("the intro rhythm is documented where introPage is declared", () => {
    const screen = read("screens/CustomerSpendScreen.tsx");
    const styles = read("spend/spendStyles.ts");
    // The screen renders no intro and declares no rhythm — SpendIntroScreen
    // does, off spendStyles.ts.
    expect(screen).not.toContain("the first look's rhythm");
    expect(screen).not.toContain("PAIR, and the groups themselves");
    sitsAbove(styles, "why it lives here. */", "introPage: {");
  });
});
