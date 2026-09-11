import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  FIGURE_STYLES,
  readSpendStylesSource,
  styleBody,
} from "../test-support/spendFigureStyles";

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
const mobileRoot = path.resolve(testDir, "..", "..");
const styles = readSpendStylesSource(mobileRoot);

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

describe("figures stay monochrome", () => {
  it.each(FIGURE_STYLES)("%s takes no category hue or gradient", (name) => {
    const body = styleBody(styles, name);
    // No raw hex: a category hue reaching a figure arrives as a literal.
    expect(body).not.toMatch(/color:\s*"#[0-9a-fA-F]{6}"/);
    expect(body).not.toContain("spendCategoryPaint");
    expect(body).not.toContain("spendCategoryLine");
    expect(body).not.toContain("Gradient");
  });

  it.each(FIGURE_STYLES)("%s takes its colour from the allowed set", (name) => {
    const body = styleBody(styles, name);
    // Captures to end of line, not to the first comma: `color:` is always a
    // single-line assignment in this file, but the value itself is often a
    // call with its own internal commas (`pickThemed(colors, a, b)`), and
    // stopping at the first one used to truncate the capture to `pickThemed(colors`
    // — silently hiding every argument after it, hex literals included.
    const colour = /color:\s*(.+)/.exec(body);
    if (!colour) return; // a figure that inherits its colour is fine
    expect(ALLOWED.some((token) => colour[1].includes(token))).toBe(true);
    // `"pickThemed("` in ALLOWED only checks the call NAME — it whitelists the
    // whole call regardless of what is passed to it, so
    // `pickThemed(colors, "#F0A868", "#33D9AD")` would satisfy the check above
    // even though a category hex literal is riding inside it. Guard the whole
    // expression, not just its head, against a hex literal anywhere.
    expect(colour[1]).not.toMatch(/#[0-9a-fA-F]{6}/);
  });
});
