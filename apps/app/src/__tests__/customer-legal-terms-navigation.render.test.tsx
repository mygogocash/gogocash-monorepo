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
/*
 * The back row moved into ProfileSubPageFrame on 2026-08-14. #1423 built this page's bar
 * "same shape as those screens rather than a new one"; that shape is now the shared
 * component, so the contract is asserted against the frame. The guarantee is unchanged and
 * still fails if the row is DROPPED — only its address moved.
 */
const frameSource = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../components/ProfileSubPageFrame.tsx",
  ),
  "utf8",
);

describe("CustomerLegalTermsScreen navigation (#1423)", () => {
  it("gives mobile a back row to /profile", () => {
    expect(legalTermsSource).toContain("ProfileSubPageFrame");
    // The page must NOT draw a second one — two links to /profile would mean two back
    // controls announced to a screen reader.
    expect(legalTermsSource).not.toContain('href="/profile"');
    expect(frameSource).toContain('href="/profile"');
    expect(frameSource).toContain("ChevronLeftIcon");
  });

  it("hides that row on desktop, where the shell already provides navigation", () => {
    // #2526 also hides the in-stack bar when the page pins chrome (the bar
    // then lives in the sticky slot). Desktop still short-circuits first.
    expect(frameSource).toContain("isDesktop || pinSticky ? null : (");
    expect(frameSource).toContain(
      "width >= mobileShellLayout.desktopBreakpoint",
    );
  });

  it("titles the row with the same label as the page", () => {
    // Not a new string: LEGAL_GROUP_LABEL is what the shell already shows, so
    // the bar cannot drift from the page it belongs to.
    expect(legalTermsSource).toContain("{tc(LEGAL_GROUP_LABEL)}");
  });
});
