import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const tableSource = readFileSync(
  resolve(__dirname, "ConversionTable.tsx"),
  "utf8",
);

describe("ConversionTable row actions (#2521)", () => {
  it("does not render a Delete item — conversions are ledger records with no delete route", () => {
    expect(tableSource).not.toMatch(/key:\s*"delete"/);
    expect(tableSource).not.toMatch(/label:\s*"Delete"/);
  });

  it("keeps View on the shared row menu", () => {
    expect(tableSource).toContain('key: "view"');
    expect(tableSource).toContain("setViewConversion");
  });
});
