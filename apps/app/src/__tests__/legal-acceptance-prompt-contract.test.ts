import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(resolve(srcRoot, rel), "utf8");

/**
 * #1398 — the two legal-acceptance channels answer different questions, and the
 * difference is only enforceable at the call sites.
 *
 *  - `requestLegalAcceptanceRecheck` = "acceptance may have just become
 *    required". Automatic. The API client fires it on every authenticated 428.
 *  - `requestLegalAcceptancePrompt` = "the member asked to see the Terms
 *    prompt". Member-initiated ONLY, because it is the one thing allowed to
 *    clear the dismissal #1361 deliberately made sticky.
 *
 * Wiring the prompt channel into the client's 428 handler would look like a
 * one-line improvement and would quietly revert #1361 into a reminder that
 * re-opens on every guarded request. This is the cheapest permanent fence.
 */
describe("legal acceptance prompt channel is member-initiated only (#1398)", () => {
  const clientSource = read("api/client.ts");

  it("the API client never fires the prompt channel from its 428 path", () => {
    expect(clientSource).not.toContain("requestLegalAcceptancePrompt");
  });

  it("the API client still fires the automatic recheck channel on a 428", () => {
    expect(clientSource).toContain("requestLegalAcceptanceRecheck()");
    expect(clientSource).toContain("response.status === 428 && token");
  });

  it("the only caller is the member-tapped mint-wall handler", () => {
    const shopDetail = read("screens/CustomerShopDetailScreen.tsx");
    expect(shopDetail).toContain("requestLegalAcceptancePrompt()");
    // Tear the wall down before presenting: the overlay is zIndex 100 and the
    // notice layer is zIndex 80, so an overlay left standing hides the remedy.
    expect(shopDetail).toContain(
      "cancelFailedRedirect();\n    requestLegalAcceptancePrompt();",
    );
  });

  it("no automatic, timer, or AppState path fires the prompt channel", () => {
    const offenders = [
      "api/client.ts",
      "api/affiliateDeeplink.ts",
      "legal/legalAcceptance.ts",
      "legal/useRuntimeLegalDocument.ts",
    ].filter((rel) => read(rel).includes("requestLegalAcceptancePrompt"));

    expect(offenders).toEqual([]);
  });
});
