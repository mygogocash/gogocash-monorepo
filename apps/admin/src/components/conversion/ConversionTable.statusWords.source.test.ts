import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const conversionTable = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "ConversionTable.tsx"),
  "utf8",
);

/**
 * #5456 (founder, 4 Nov 2026): Involve stores a travel booking whose stay has
 * not happened yet as `yet to consume`. The classic list names it in words,
 * the same words as the redesign, and the stored value it filters on stays.
 */
describe("classic conversion table > yet to consume reads as Waiting for the stay", () => {
  it("labels the status option and the filter choice in words", () => {
    expect(conversionTable).toContain(
      '{ value: "yet to consume", label: "Waiting for the stay" }',
    );
    expect(conversionTable).toContain(
      '<option value="yet to consume">Waiting for the stay</option>',
    );
  });

  it("no longer prints the old misspelling", () => {
    expect(conversionTable).not.toContain("Yet to consumed");
  });
});
