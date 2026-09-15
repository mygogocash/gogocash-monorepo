import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * `tc()` resolves by the English string itself, so a line with no catalog entry
 * does not fail — it silently renders English to a Thai or Vietnamese member.
 * The coupon browse (#2611) is a new screen and no existing coverage suite
 * reads it, so its copy is pinned here, the same way the date picker's is.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(
  path.resolve(
    testDir,
    "../screens/discovery/CustomerCouponDirectoryScreen.tsx",
  ),
  "utf8",
);

/** Every `tc("…")` the screen actually renders, read from its own source. */
function screenCopy(): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(/tc\(\s*"((?:[^"\\]|\\.)*)"/g)) {
    found.add(match[1].replace(/\\"/g, '"'));
  }
  for (const match of source.matchAll(
    /tc\(\s*\n\s*"((?:[^"\\]|\\.)*)",?\s*\n\s*\)/g,
  )) {
    found.add(match[1].replace(/\\"/g, '"'));
  }
  return [...found];
}

describe("the coupon browse speaks every language", () => {
  it("renders at least the lines this suite expects to guard", () => {
    // Guards the reader itself: a regex that silently matched nothing would
    // make every assertion below vacuously true.
    expect(screenCopy().length).toBeGreaterThanOrEqual(3);
  });

  it("guards the title and the empty state a member sees on an empty catalogue", () => {
    expect(screenCopy()).toEqual(
      expect.arrayContaining([
        "Coupons",
        "No coupons right now",
        "Check back soon for new deals from your favourite brands.",
      ]),
    );
  });

  it.each(["th", "vi"] as const)(
    "locale %s > no line falls back to English",
    (locale) => {
      const untranslated = screenCopy().filter(
        (line) => translateCopy(line, locale) === line,
      );
      expect(untranslated).toEqual([]);
    },
  );
});

/*
 * The entry point lives on the Discover screen, not on the browse screen, so
 * the reader above cannot see it. Without a link nothing reaches /coupons at
 * all, which is the whole complaint in #2611 — so it is pinned separately.
 */
describe("the Discover entry into the coupon catalogue", () => {
  const discoverSource = fs.readFileSync(
    path.resolve(
      testDir,
      "../screens/discovery/CustomerProductDiscoveryScreen.tsx",
    ),
    "utf8",
  );

  it("renders a link that actually navigates to the browse route", () => {
    expect(discoverSource).toContain('router.push("/coupons")');
    expect(discoverSource).toContain('tc("Browse coupons")');
  });

  it.each(["th", "vi"] as const)(
    "locale %s > the link is translated",
    (locale) => {
      expect(translateCopy("Browse coupons", locale)).not.toBe(
        "Browse coupons",
      );
    },
  );
});
