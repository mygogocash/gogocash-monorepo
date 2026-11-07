import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("root layout > stale chunk ErrorBoundary wiring (#5673)", () => {
  it("exports StaleChunkRouteErrorBoundary as ErrorBoundary", () => {
    const source = fs.readFileSync(path.join(appRoot, "app/_layout.tsx"), "utf8");
    expect(source).toContain(
      'import { StaleChunkRouteErrorBoundary } from "@mobile/navigation/StaleChunkRouteErrorBoundary";',
    );
    expect(source).toContain(
      "export { StaleChunkRouteErrorBoundary as ErrorBoundary }",
    );
  });

  it("keeps recovery web-scoped (no native OTA / money-path imports)", () => {
    const recovery = fs.readFileSync(
      path.join(appRoot, "src/navigation/staleChunkRecovery.ts"),
      "utf8",
    );
    const boundary = fs.readFileSync(
      path.join(appRoot, "src/navigation/StaleChunkRouteErrorBoundary.tsx"),
      "utf8",
    );
    for (const source of [recovery, boundary]) {
      expect(source).not.toMatch(/withdraw|referral|reward|ledger|postback/i);
      expect(source).not.toMatch(/expo-updates|Updates\./);
    }
  });
});
