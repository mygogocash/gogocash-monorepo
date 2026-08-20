import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const sidebarSource = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "AppSidebarContent.tsx"),
  "utf8",
);

describe("Brands Management leftover merchandising nav", () => {
  it("lists Category and Discover under brands:view", () => {
    expect(sidebarSource).toMatch(
      /name:\s*"Category",\s*path:\s*"\/category",\s*pro:\s*false,\s*permission:\s*"brands:view"/,
    );
    expect(sidebarSource).toMatch(
      /name:\s*"Discover",\s*path:\s*"\/discover",\s*pro:\s*false,\s*permission:\s*"brands:view"/,
    );
  });
});
