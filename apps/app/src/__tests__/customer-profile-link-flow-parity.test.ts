import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The remaining profile placeholder — MyCashBack Unlink — must use the SAME flow as the
// Next.js web app (src/features/profile/component/ProfileDesktopPersonalPanel.tsx):
// toast(t("authFeatureComingSoon")). The same copy is also the fixtures/native fallback for
// the social rows, which are otherwise live now. Locking the exact catalog copy means tc()
// reverse-looks up the same key (so Thai resolves) instead of a bespoke English-only string.
// #1119: MyCashBack link CTA lives on Setup (`ProfileMyCashbackLinkSection`) → /link-mycashback.

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (rel: string): string => fs.readFileSync(path.join(mobileRoot, rel), "utf8");

describe("Profile link sections — same coming-soon flow as the Next.js web app", () => {
  const panel = read("src/components/ProfileInfoPanel.tsx");
  const myCashbackSection = read("src/components/ProfileMyCashbackLinkSection.tsx");
  // Base catalogs live in the shared package since #19 (P4-2); overlays stay app-local.
  const enCatalog = JSON.parse(
    read("../../packages/i18n/messages/en.json"),
  ) as Record<string, string>;
  const comingSoon = enCatalog.authFeatureComingSoon;

  it("link flow > given the remaining placeholders > then fires the web's authFeatureComingSoon toast copy", () => {
    expect(comingSoon).toBeTruthy();
    // Web parity: tc(<exact authFeatureComingSoon value>) → reverse-lookup resolves key + Thai.
    expect(panel).toContain(`tc("${comingSoon}")`);
    expect(myCashbackSection).toContain(`tc("${comingSoon}")`);
    // No bespoke/guessed string that would bypass the catalog and ship English-only.
    expect(panel).not.toContain("This feature is coming soon");
    expect(myCashbackSection).not.toContain("This feature is coming soon");
  });

  // The social rows are no longer placeholders: they run the real link/unlink
  // flow. This pins that they go through the controller (which sends the backend
  // JWT) rather than reverting to a toast-only stub.
  it("social rows > given the section > then Link/Unlink run useSocialLinks, not a toast stub", () => {
    expect(panel).toContain("useSocialLinks");
    expect(panel).toContain("socialLinkFailureCopy");
    expect(panel).toContain("await unlink(provider)");
    expect(panel).toContain("await link(provider)");
  });

  it("link flow > fences the dormant CTA while preserving legacy linked rows", () => {
    expect(myCashbackSection).toContain('href="/link-mycashback"');
    expect(myCashbackSection).toContain(
      "const linkFlowAvailable = isMyCashbackLinkFlowAvailable(accountDataSource)",
    );
    expect(myCashbackSection).toContain("{linkFlowAvailable ? (");
    expect(myCashbackSection).toContain("linkedAccounts.map");
    expect(panel).toContain("isMyCashbackLinkFlowAvailable(accountDataSource)");
  });

  // Issue #411: Link Email / Phone must seed from session identity helpers, not hardcoded mocks.
  it("link contact fields > given Personal Information > then seeds email/phone via profileIdentity (no hardcoded mocks)", () => {
    expect(panel).toContain("resolveProfileEmail");
    expect(panel).toContain("resolveProfilePhone");
    expect(panel).not.toContain('useState("mock.user@gogocash.test")');
    expect(panel).not.toContain('useState("+66123456789")');
  });
});
