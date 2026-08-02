import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Source-signal parity for the Privacy Notice legal page (/privacy-notice), which previously
// had NO test. A full render-mount isn't practical under the happy-dom render harness — the
// markdown legal chain pulls in RN internals (EventEmitter) not available there — but the
// screen IS verified live (desktop + mobile). These assertions lock that its legal copy +
// dates come from the shared parity sources (webPrivacyNoticePage + privacyNoticeMarkdown)
// and that it renders inside the standard app shell, matching the Next.js privacy-policy page.
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => readFileSync(resolve(mobileRoot, relativePath), "utf8");
const screenSource = read("src/screens/CustomerPrivacyNoticeScreen.tsx");
const designSource = read("src/design/webDesignParity.ts");

describe("Privacy Notice page parity (/privacy-notice)", () => {
  it("draws its legal copy from the shared parity module + markdown source (not inline strings)", () => {
    expect(screenSource).toContain("webPrivacyNoticePage");
    expect(screenSource).toContain("currentPrivacyNoticeMarkdown");
  });

  it("renders inside the standard app shell (header + bottom nav + scrollable article)", () => {
    expect(screenSource).toContain("CustomerDesktopHeader");
    expect(screenSource).toContain("CustomerMobileBottomNav");
    expect(screenSource).toContain("ScrollView");
  });

  it("renders inside the profile rail when opened from the profile on desktop while logged in", () => {
    // Authenticated desktop entry from the profile rail shows it as a profile subpage (rail visible);
    // logged-out / public / mobile keep the standalone public legal page.
    expect(screenSource).toContain("useMobileSessionSnapshot");
    expect(screenSource).toContain("AccountPageShell");
    expect(screenSource).toContain("showProfileRail");
  });

  it("keeps the PDPA legal metadata in webDesignParity", () => {
    expect(designSource).toContain('articleLabel: "Privacy Notice"');
    expect(designSource).toContain('effectiveDate: "Effective Date: 2 August 2026"');
    expect(designSource).toContain('lastUpdated: "Last Updated: 2 August 2026"');
    expect(designSource).toContain('openingCompany: "GOGO HOLDING Thailand Limited Partnership"');
    expect(designSource).toContain(
      'intentIntro: \'This Privacy Notice ("Notice") explains how\'',
    );
  });
});
