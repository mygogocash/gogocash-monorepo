import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Expressive colour, on a screen full of money, is only safe under one rule:
 * it attaches to SURFACES and CATEGORIES, never to the figures. A gradient on a
 * balance reads as a promo rather than as money.
 *
 * This guard passes the day it is written. That is the point — it exists to
 * fail later, when someone reaches for a category hue on a figure because it
 * looked good in isolation.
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

/**
 * The only colours a figure may take. SEMANTIC, never categorical.
 *
 * `primary` and `primaryDark` are here because green-means-positive is a
 * meaning, not a decoration — `deltaDown` and `cashbackValue` already carry it.
 * What the rule bars is a CATEGORY hue or a gradient reaching a figure.
 */
const ALLOWED = [
  "colors.ink",
  "colors.muted",
  "colors.primary",
  "colors.primaryDark",
  "colors.danger",
  "colors.textSoft",
  "pickThemed(",
];

function styleBody(name: string): string {
  const match = styles.match(
    new RegExp(`\\n(\\s*)${name}: \\{([\\s\\S]*?)\\n\\1\\},`),
  );
  if (!match) throw new Error(`no ${name} style in spendStyles`);
  return match[2];
}

describe("figures stay monochrome", () => {
  it.each(FIGURE_STYLES)("%s takes no category hue or gradient", (name) => {
    const body = styleBody(name);
    // No raw hex: a category hue reaching a figure arrives as a literal.
    expect(body).not.toMatch(/color:\s*"#[0-9a-fA-F]{6}"/);
    expect(body).not.toContain("spendCategoryPaint");
    expect(body).not.toContain("spendCategoryLine");
    expect(body).not.toContain("Gradient");
  });

  it.each(FIGURE_STYLES)("%s takes its colour from the allowed set", (name) => {
    const body = styleBody(name);
    const colour = /color:\s*([^,\n]+)/.exec(body);
    if (!colour) return; // a figure that inherits its colour is fine
    expect(ALLOWED.some((token) => colour[1].includes(token))).toBe(true);
  });
});
