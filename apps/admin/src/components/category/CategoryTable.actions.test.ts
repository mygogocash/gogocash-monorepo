import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const tableSource = readFileSync(
  resolve(__dirname, "CategoryTable.tsx"),
  "utf8",
);

describe("CategoryTable row actions (#2520)", () => {
  it("does not render a Delete item — there is no catalog-category delete API", () => {
    expect(tableSource).not.toMatch(/key:\s*"delete"/);
    expect(tableSource).not.toMatch(/label:\s*"Delete"/);
  });

  it("keeps Edit on the shared row menu for both list variants", () => {
    expect(tableSource).toContain('key: "edit"');
    expect(tableSource).toContain("openCategoryQuickView");
  });
});
