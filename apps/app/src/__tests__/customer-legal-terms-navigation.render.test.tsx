import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

/*
 * #1423 — the Legal group page had no way back.
 *
 * Every sibling account sub-page (Personal Information, Withdraw Method,
 * Missing Orders) renders a mobile top bar linking to /profile. This one did
 * not, so a member who tapped in was left with only the OS back gesture — and on
 * web there is no gesture at all.
 *
 * Asserted from source rather than by mounting: the screen pulls
 * AccountPageShell -> CustomerDesktopHeader -> LocaleProvider, and the value
 * here is the navigation contract, not the render tree. Kept narrow enough that
 * it fails if the back row is dropped, not merely restyled.
 */
const legalTermsSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../screens/CustomerLegalTermsScreen.tsx",
  ),
  "utf8",
);

describe("CustomerLegalTermsScreen navigation (#1423)", () => {
  it("gives mobile a back row to /profile", () => {
    expect(legalTermsSource).toContain("LegalTermsTopBar");
    expect(legalTermsSource).toContain('href="/profile"');
    expect(legalTermsSource).toContain("ChevronLeftIcon");
  });

  it("hides that row on desktop, where the shell already provides navigation", () => {
    expect(legalTermsSource).toContain(
      "{isDesktop ? null : <LegalTermsTopBar />}",
    );
    expect(legalTermsSource).toContain(
      "width >= mobileShellLayout.desktopBreakpoint",
    );
  });

  it("titles the row with the same label as the page", () => {
    // Not a new string: LEGAL_GROUP_LABEL is what the shell already shows, so
    // the bar cannot drift from the page it belongs to.
    expect(legalTermsSource).toContain("{tc(LEGAL_GROUP_LABEL)}");
  });
});
