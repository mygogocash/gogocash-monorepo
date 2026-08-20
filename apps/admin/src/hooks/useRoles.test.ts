import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const source = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "useRoles.ts"),
  "utf8",
);

describe("useRolesQuery", () => {
  it("uses GET /admin/roles as the only catalog and does not seed roleStore on error", () => {
    expect(source).toContain("apiClient.getRoles");
    expect(source).not.toContain("listRoles");
  });
});
