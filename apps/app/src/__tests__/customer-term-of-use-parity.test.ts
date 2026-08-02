import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Source-signal parity for Terms of Use (/term-of-use), following the same
// contract shape as customer-privacy-policy-parity.test.ts.
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => readFileSync(resolve(mobileRoot, relativePath), "utf8");
const screenSource = read("src/screens/CustomerTermOfUseScreen.tsx");
const designSource = read("src/design/webDesignParity.ts");
const routeSource = read("app/term-of-use.tsx");

describe("Terms of Use page parity (/term-of-use)", () => {
  it("draws its legal copy from the shared parity module + markdown source (not inline strings)", () => {
    expect(screenSource).toContain("webTermOfUsePage");
    expect(screenSource).toContain("currentTermOfUseMarkdown");
    expect(screenSource).toContain("parseLegalMarkdown");
  });

  it("renders inside the standard app shell (header + bottom nav + scrollable article)", () => {
    expect(screenSource).toContain("CustomerDesktopHeader");
    expect(screenSource).toContain("CustomerMobileBottomNav");
    expect(screenSource).toContain("ScrollView");
  });

  it("renders inside the profile rail when opened from the profile on desktop while logged in", () => {
    expect(screenSource).toContain("useMobileSessionSnapshot");
    expect(screenSource).toContain("AccountPageShell");
    expect(screenSource).toContain("showProfileRail");
  });

  it("keeps the Terms of Use metadata in webDesignParity", () => {
    expect(designSource).toContain('title: "Terms of Use"');
    expect(designSource).toContain('articleLabel: "Terms of Use"');
    expect(designSource).toContain('effectiveDate: "Effective Date: 2 August 2026"');
    expect(designSource).toContain('version: "Version: 2.2"');
  });

  it("mounts the screen through the Expo Router entry", () => {
    expect(routeSource).toContain("CustomerTermOfUseScreen");
  });

  it("uses the shared legalMarkdown renderer (not a private copy)", () => {
    expect(screenSource).toContain("LegalMarkdownBlockView");
    expect(screenSource).toContain("@mobile/legal/legalMarkdown");
  });

  it("carries the accessibility article label matching webDesignParity", () => {
    expect(screenSource).toContain('testID="term-of-use-article"');
  });
});
