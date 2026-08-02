import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = fs.readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    "LegalReacceptanceGate.tsx",
  ),
  "utf8",
);

describe("legal reacceptance gate operations", () => {
  it("rechecks open authenticated sessions on a bounded timer and app resume", () => {
    expect(source).toContain("setInterval(retry, 60_000)");
    expect(source).toContain('AppState.addEventListener("change"');
    expect(source).toContain('nextState === "active"');
  });

  it("offers logout with authoritative session, query, identity, and route cleanup", () => {
    expect(source).toContain("clearMobileAppSession");
    expect(source).toContain("didClearAuthoritativeMobileSession");
    expect(source).toContain("queryClient.clear()");
    expect(source).toContain("resetObservabilityIdentity()");
    expect(source).toContain('router.replace("/login"');
    expect(source).toContain("Log out");
  });
});
