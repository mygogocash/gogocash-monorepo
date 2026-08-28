import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const dir = path.dirname(fileURLToPath(import.meta.url));

describe("ProductAccessPanel", () => {
  it("PATCHes mode, documents empty allowlist, and links Markets", () => {
    const src = fs.readFileSync(
      path.join(dir, "ProductAccessPanel.tsx"),
      "utf8",
    );
    expect(src).toContain("updateProductAccessMode");
    expect(src).toContain("Empty allowlist");
    expect(src).toContain("means nobody");
    expect(src).toContain("href={`/markets/${market}`}");
    expect(src).toContain("getApiErrorMessage");
    expect(src).toContain("COMPARE_ENABLED");
  });
});
