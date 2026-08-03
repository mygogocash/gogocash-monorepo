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

  it("keeps the app mounted and presents a non-modal dismissible notice", () => {
    expect(source).toContain("{children}");
    expect(source).toContain('pointerEvents: "box-none"');
    expect(source).toContain('testID="legal-reacceptance-notice"');
    expect(source).toContain("Not now");
    expect(source).not.toContain("accessibilityViewIsModal");
    expect(source).not.toContain("CustomerRouteState");
  });

  it("retains exact-revision acceptance and server-side error observability", () => {
    expect(source).toContain("canAcceptTermsRevision");
    expect(source).toContain("acceptCurrentTerms");
    expect(source).toContain('step: "acceptance-status"');
    expect(source).toContain('step: "record-acceptance"');
  });

  it("localizes decision progress and failure states", () => {
    expect(source).toContain("const tc = useCopy()");
    expect(source).toContain('tc("Recording choice…")');
    expect(source).toContain(
      'tc("We could not record your choice. Please try again.")',
    );
  });
});
