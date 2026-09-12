import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  readSpendSources,
  scanSpendFigures,
  styleBlocks,
} from "../test-support/spendFigureStyles";

/*
 * Proportional digits drift. Down a column of money — which is exactly what a
 * spend diary is — the decimal points stop lining up and the figures stop
 * being comparable at a glance.
 *
 * The version of this that shipped checked a hand-kept list against one file,
 * so it never saw the records tab's own amount column or its inline editor.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const sources = readSpendSources(mobileRoot);
const scan = scanSpendFigures(sources);

/** Overlays layer over a base; the base is what sets the digit rendering. */
const bases = [...scan].flatMap(([sheet, found]) =>
  [...found.all]
    .filter((name) => !found.overlays.has(name))
    .sort()
    .map((name) => [sheet, name] as const),
);

/** Styles that paint a FORMATTED baht amount, as opposed to typing or labelling one. */
const amounts = [...scan].flatMap(([sheet, found]) =>
  [...found.money].sort().map((name) => [sheet, name] as const),
);

describe("every spend figure uses tabular digits", () => {
  it("has figures to check", () => {
    expect(bases.length).toBeGreaterThan(15);
  });

  it.each(bases)("%s / %s", (sheet, name) => {
    expect(
      styleBlocks(sources[sheet]).get(name),
      `${sheet} ${name} renders digits without tabular-nums`,
    ).toContain('fontVariant: ["tabular-nums"]');
  });
});

/*
 * A rendered amount needs a line box of its own. #2630: a 36px field with no
 * explicit lineHeight clipped the top of its own digits on iOS — the
 * placeholder nought rendered as a bare "u". happy-dom has NO font metrics, so
 * no render test can ever see this; a source assertion is the only guard there
 * is.
 *
 * Scoped to the amounts, not to every figure. Forcing a line box onto a field
 * whose current leading ships fine is the same class of change that caused
 * #2630, and it would be made blind.
 */
describe("every rendered baht amount has a line box of its own", () => {
  it("has amounts to check", () => {
    expect(amounts.length).toBeGreaterThan(8);
  });

  it.each(amounts)("%s / %s", (sheet, name) => {
    expect(
      styleBlocks(sources[sheet]).get(name),
      `${sheet} ${name} renders an amount with no explicit lineHeight`,
    ).toMatch(/lineHeight:/);
  });
});
