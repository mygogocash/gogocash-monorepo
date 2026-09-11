import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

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
const styles = fs.readFileSync(
  path.resolve(testDir, "../spend/spendStyles.ts"),
  "utf8",
);

const FIGURE_STYLES = [
  "amountCurrency",
  "amountInput",
  "amountHint",
  "deltaDown",
  "deltaUp",
  "metric",
  "cashbackValue",
  "frameValue",
  "duoValueIn",
  "duoValueOut",
] as const;

function styleBody(name: string): string {
  const match = styles.match(
    new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`),
  );
  if (!match) throw new Error(`no ${name} style in spendStyles`);
  return match[2];
}

describe("every spend figure uses tabular digits", () => {
  it.each(FIGURE_STYLES)("%s", (name) => {
    expect(styleBody(name)).toContain('fontVariant: ["tabular-nums"]');
  });
});
