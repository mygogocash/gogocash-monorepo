import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const source = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../auth/firebaseSocialLinkAuth.ts",
  ),
  "utf8",
);

describe("Firebase social-link popup user activation", () => {
  it("initializes in-memory persistence synchronously before opening the popup", () => {
    expect(source).toContain("initializeAuth");
    expect(source).not.toContain("setPersistence");

    const popupIndex = source.indexOf("await signInWithPopup");
    const functionStart = source.indexOf(
      "export async function requestFirebaseSocialLinkToken",
    );
    const beforePopup = source.slice(functionStart, popupIndex);
    expect(beforePopup).not.toMatch(/await\s+(?!deleteApp)/);
  });
});
