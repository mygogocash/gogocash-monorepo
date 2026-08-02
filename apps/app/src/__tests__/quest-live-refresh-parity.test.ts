import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const source = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../quest/useQuestRouteRefreshActive.ts",
  ),
  "utf8",
);

describe("Quest live refresh visibility wiring", () => {
  it("requires both Expo Router focus and visible app state", () => {
    expect(source).toContain("useFocusEffect");
    expect(source).toContain("routeFocused && appVisible");
    expect(source).toContain('nextState === "active"');
  });

  it("stops web polling for hidden documents and restores it on visibility", () => {
    expect(source).toContain('document.visibilityState === "visible"');
    expect(source).toContain('addEventListener("visibilitychange"');
    expect(source).toContain('removeEventListener("visibilitychange"');
  });
});
