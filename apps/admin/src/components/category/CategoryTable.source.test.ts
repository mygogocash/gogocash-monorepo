import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const tableSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "CategoryTable.tsx"),
  "utf8",
);
const formSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "FormCategory.tsx"),
  "utf8",
);
const discoverSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../discover/DiscoverManagement.tsx",
  ),
  "utf8",
);

describe("worldwide category and discover writes stay HQ/region", () => {
  it("hides category mutations unless the actor can mutate global settings", () => {
    expect(tableSource).toContain("canMutateGlobal");
    expect(tableSource).toContain("mayMutateGlobal");
    expect(formSource).toContain("canMutateGlobal");
    expect(formSource).toContain("Country teams cannot change worldwide");
  });

  it("keeps Discover writes behind the same worldwide bar", () => {
    expect(discoverSource).toContain("canMutateGlobal");
    expect(discoverSource).toContain("Country teams cannot change worldwide");
    expect(discoverSource).toContain("Discover sections");
  });
});
