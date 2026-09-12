import fs from "node:fs";
import path from "node:path";

/**
 * Shared between spend-tabular-figures.test.ts and
 * spend-figures-stay-monochrome.test.ts: both read the same set of figure
 * styles out of spendStyles.ts with the same indentation-backreference regex.
 * Duplicated logic like that drifts — one copy gets fixed and the other does
 * not — so it lives once here, the same standard this branch already applies
 * to colourDarkening.ts.
 */
export const FIGURE_STYLES = [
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

export function readSpendStylesSource(mobileRoot: string): string {
  return fs.readFileSync(
    path.join(mobileRoot, "src/spend/spendStyles.ts"),
    "utf8",
  );
}

/** The body of one named style block (e.g. `amountCurrency: { ... }`) from `styles`. */
export function styleBody(styles: string, name: string): string {
  const match = styles.match(
    new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`),
  );
  if (!match) throw new Error(`no ${name} style in spendStyles`);
  return match[2];
}
