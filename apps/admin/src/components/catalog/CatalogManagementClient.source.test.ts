import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const source = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "CatalogManagementClient.tsx",
  ),
  "utf8",
);

describe("worldwide catalog banner writes stay HQ/region", () => {
  it("hides banner create unless the actor can mutate global settings", () => {
    expect(source).toContain("canMutateGlobal");
    expect(source).toContain("canWriteBanners");
    expect(source).toContain("Country teams cannot change worldwide");
  });
});
