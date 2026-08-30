import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";

/*
 * `tc()` resolves by the English string itself, so a line with no catalog entry
 * does not fail — it silently renders English to a Thai or Vietnamese member.
 * The sheet is a new component and no existing coverage suite reads it, so its
 * copy is pinned here instead.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(
  path.resolve(testDir, "../components/SpendNewCategorySheet.tsx"),
  "utf8",
);

/** Every `tc("…")` the sheet actually renders, read from its own source. */
function sheetCopy(): string[] {
  const found = new Set<string>();
  for (const match of source.matchAll(/tc\(\s*"((?:[^"\\]|\\.)*)"/g)) {
    found.add(match[1].replace(/\\"/g, '"'));
  }
  // Multi-line calls prettier wrapped onto their own line.
  for (const match of source.matchAll(
    /tc\(\s*\n\s*"((?:[^"\\]|\\.)*)",?\s*\n\s*\)/g,
  )) {
    found.add(match[1].replace(/\\"/g, '"'));
  }
  return [...found];
}

describe("the new-category sheet speaks every language", () => {
  it("renders at least the lines this suite expects to guard", () => {
    // Guards the reader itself: a regex that silently matched nothing would
    // make every assertion below vacuously true.
    expect(sheetCopy().length).toBeGreaterThanOrEqual(6);
  });

  it.each(["th", "vi"] as const)(
    "locale %s > no line falls back to English",
    (locale) => {
      const untranslated = sheetCopy().filter(
        (line) => translateCopy(line, locale) === line,
      );
      expect(untranslated).toEqual([]);
    },
  );
});
