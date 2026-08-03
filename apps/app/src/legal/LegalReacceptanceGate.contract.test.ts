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

  // #1398 — a member who dismissed the reminder then hit the 428 mint wall had
  // no way back to it: `dismissedRevision` short-circuits to children and only
  // a session change cleared it. The gate now also listens for an explicit
  // member request to see the prompt. It must stay non-modal (asserted above) —
  // re-opening a notice is not permission to block the app.
  it("can re-open a dismissed notice when the member explicitly asks for it", () => {
    // Asserted as the whole subscription body, not as two loose substrings:
    // `setDismissedRevision(null)` already appears in the session-identity
    // effect, so matching it alone would pass with the wiring absent.
    expect(source).toContain(
      "subscribeLegalAcceptancePrompt(() => {\n      setPromptRequested(true);\n      setDismissedRevision(null);\n      retry();\n    });",
    );
    expect(source).toContain("unsubscribePrompt()");
  });

  // #1398 — the member-requested prompt is the one path where the gate's
  // silent `error` fallthrough is wrong: the mint wall is already gone, so
  // resolving to `children` alone means the member tapped a remedy and saw
  // nothing at all. Reached only when `promptRequested` is set, which only the
  // prompt channel does, so the automatic paths stay silent (#1359).
  it("answers a member-requested prompt it cannot produce instead of failing silent", () => {
    expect(source).toContain(
      'if (gateApplies && promptRequested && state.kind === "error") {',
    );
    expect(source).toContain('testID="legal-prompt-unavailable-notice"');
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
