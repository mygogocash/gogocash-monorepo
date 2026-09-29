import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  figureColour,
  styleBlocks,
  styleExpression,
  textElements,
} from "../test-support/spendFigureStyles";
import { readCustomerMoneyActionSources } from "../test-support/customerMoneyActionSource";

/*
 * The withdraw path carries the same rule the spend screens carry: colour
 * attaches to SURFACES and CATEGORIES, never to the figures.
 *
 * `receiveValue` — the "you receive" total a member reads immediately before
 * confirming a payout — shipped painted `colors.primary`. That breaks the rule
 * twice over: colour on a figure, and the brand mint used outside Cashback.
 * It is also the least legible choice available; #00CC99 against white is
 * 2.08:1, which the spend guard already documents as below even AA Large.
 *
 * The spend scanner could not have caught this. Its money-call pattern is
 * `format*Baht`, and this screen formats through `formatThb` — so the subjects
 * are derived here from THIS file's own formatter rather than from a list, on
 * the same principle: a style is a figure style because the source says so.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
// The screen plus the sections, styles and copy split out of it
// (src/screens/customerMoneyAction/): the figures render in the sections.
const source = readCustomerMoneyActionSources(mobileRoot);
const styles = styleBlocks(source);

/** How this screen turns minor units into baht on screen. */
const MONEY_CALL = /\bformatThb\s*\(/;

/**
 * The only colours a figure may take. SEMANTIC, never brand.
 * `colors.primary` is absent, and its absence is the point.
 */
const FIGURE_SAFE = new Set([
  "colors.ink",
  "colors.muted",
  "colors.textSoft",
  "colors.primaryDark",
  "colors.accentSoft",
  "colors.danger",
]);

/** Style names applied to a Text/TextInput that renders a baht amount. */
function figureStyleNames(): Set<string> {
  const names = new Set<string>();
  for (const element of textElements(source)) {
    if (!MONEY_CALL.test(element.children)) continue;
    const expression = styleExpression(element.attrs);
    if (expression === null) continue;
    for (const match of expression.matchAll(/styles\.(\w+)/g)) {
      names.add(match[1]);
    }
  }
  return names;
}

const figures = figureStyleNames();

describe("money action figures", () => {
  it("finds the screen's figure styles from its own formatter", () => {
    // Without this the suite below can pass by scanning nothing at all.
    expect(figures.size).toBeGreaterThan(0);
    expect(figures.has("receiveValue")).toBe(true);
  });

  it("resolves a body for every figure it named", () => {
    /*
     * The colour check used to `continue` on a style it could not find, so a
     * figure the scanner failed to return was a figure nothing checked — and
     * the scanner did lose styles, silently, wherever a single-line block sat
     * above them. Naming a style and then not reading it must fail here rather
     * than pass quietly.
     */
    const unreadable = [...figures].filter((name) => !styles.has(name));
    expect(unreadable).toEqual([]);
  });

  it("paints every figure a semantic colour, never the brand mint", () => {
    const offenders: string[] = [];
    for (const name of figures) {
      const body = styles.get(name);
      // Unreadable styles are a failure of their own, asserted above; treating
      // one as "no violation" here is how the hole stayed invisible.
      if (body === undefined) continue;
      const colour = figureColour(body);
      if (colour !== null && !FIGURE_SAFE.has(colour)) {
        offenders.push(`${name}: ${colour}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
