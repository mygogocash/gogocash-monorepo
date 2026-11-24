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

  it("Compare's card uses ProductAccessGrantPicker (no raw Mongo-id input), and no Spend card is left", () => {
    const panel = fs.readFileSync(
      path.join(dir, "ProductAccessPanel.tsx"),
      "utf8",
    );
    const picker = fs.readFileSync(
      path.join(dir, "ProductAccessGrantPicker.tsx"),
      "utf8",
    );
    expect(panel).toContain("ProductAccessGrantPicker");
    expect(panel).not.toContain('product="spend"');
    expect(panel).toContain('product="compare"');
    expect(panel).not.toContain("Mongo user id");
    expect(panel.match(/<ProductAccessGrantPicker/g)?.length).toBe(1);
    expect(picker).toContain("getUsers");
    expect(picker).toContain("Search email, phone, or name");
    expect(picker).toContain("Add grant");
  });
});
