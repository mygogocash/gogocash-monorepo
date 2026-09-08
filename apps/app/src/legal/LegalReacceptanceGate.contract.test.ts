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

  // #2511 / GGC-233 — Linear-mirror of #1361. Re-acceptance is a reminder, not a
  // global navigation wall. Loading / error must still return `{children}`
  // (fail-open). Sensitive money paths stay fail-closed on the API guard.
  it("fails open for navigation while acceptance-status is loading or failed", () => {
    expect(source).toContain('setState({ kind: "loading" })');
    expect(source).toContain('setState({ kind: "error" })');
    expect(source).toContain(
      "if (!gateApplies || state.kind !== \"ready\" || !state.status.required)",
    );
    expect(source).toContain("return <>{children}</>");
    expect(source).toContain(
      "Global navigation must not depend on legal-service availability",
    );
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
      "subscribeLegalAcceptancePrompt(() => {\n      setPromptRequested(true);\n      setPromptCrossesAllowlist(true);\n      setDismissedRevision(null);\n      retry();\n    });",
    );
    expect(source).toContain("unsubscribePrompt()");
  });

  /*
   * #1440 — the allowlist keeps the automatic channel quiet on /wallet,
   * /withdraw, /profile and /legal/*, but guarded operations still 428 there, so
   * the remedy button had nowhere to land and the member was stranded.
   *
   * Two flags, deliberately: `promptRequested` is spent as soon as the status
   * resolves, which is right for the "cannot produce it" notice above and wrong
   * here — the gate needs to still be applying when the notice renders. Asserted
   * as source because the difference between the two is invisible at runtime
   * until it regresses.
   *
   * The clear-on-decision half is the anti-nag half: without it a later revision
   * would ride a spent request into an automatic notice on /profile, which is
   * exactly what #1361 removed.
   */
  it("lets only a member-initiated prompt cross the path allowlist", () => {
    expect(source).toContain(
      "(pathAllowsAutomaticGate || promptCrossesAllowlist);",
    );
    expect(source).toContain(
      "const pathAllowsAutomaticGate = !isLegalReacceptanceAllowedPath(pathname);",
    );
    // Cleared on both decisions and on a session change, so it cannot leak into
    // a later revision as an automatic notice.
    expect(source).toContain("setPromptCrossesAllowlist(false);");
    expect(
      source.match(/setPromptCrossesAllowlist\(false\)/g)?.length,
    ).toBe(3);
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
