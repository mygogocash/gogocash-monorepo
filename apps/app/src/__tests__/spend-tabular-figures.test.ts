import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  FIGURE_STYLES,
  readSpendStylesSource,
  styleBody,
} from "../test-support/spendFigureStyles";

/*
 * Proportional digits drift. Down a column of money — which is exactly what a
 * spend diary is — the decimal points stop lining up and the figures stop
 * being comparable at a glance.
 *
 * The app already knows this: `tabular-nums` ships on the records page and the
 * MyCashback screens. It was simply missing from the figures people compare
 * most.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "..", "..");
const styles = readSpendStylesSource(mobileRoot);

describe("every spend figure uses tabular digits", () => {
  it.each(FIGURE_STYLES)("%s", (name) => {
    expect(styleBody(styles, name)).toContain('fontVariant: ["tabular-nums"]');
  });
});
