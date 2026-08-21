import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "SearchConfigManagement.tsx",
  ),
  "utf8",
);

describe("SearchConfigManagement selected-brands table", () => {
  it("stays a 3-column table (already fits a phone) instead of cards", () => {
    expect(source).not.toContain("useAdminCardList");
    expect(source).not.toContain("AdminListCard");
    expect(source).toContain("Selected Brands");
  });
});
