import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { isAdminWebMcpEnabled } from "./flag";

describe("isAdminWebMcpEnabled", () => {
  it("enables only on the exact string 1", () => {
    expect(isAdminWebMcpEnabled("1")).toBe(true);
  });

  it("fails closed on anything else, including unset", () => {
    for (const value of ["true", "TRUE", "yes", "0", "", " 1", "1 ", "on"]) {
      expect(isAdminWebMcpEnabled(value)).toBe(false);
    }
    expect(isAdminWebMcpEnabled(undefined)).toBe(false);
  });

  // Next inlines NEXT_PUBLIC_* only where the literal `process.env.X`
  // expression appears. Reading it through an `env` object would compile to an
  // always-undefined lookup in the browser bundle and silently keep the
  // feature off everywhere — or, worse, make a later "fix" look like it works
  // in tests while doing nothing in the build.
  it("reads the literal process.env expression so Next inlines it", () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "flag.ts"),
      "utf8",
    );
    expect(source).toContain("process.env.NEXT_PUBLIC_ENABLE_WEBMCP");
  });
});
