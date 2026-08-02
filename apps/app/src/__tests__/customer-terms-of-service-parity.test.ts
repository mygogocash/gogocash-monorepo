import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

// Source-signal parity for the sole canonical Terms of Service page.
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) => readFileSync(resolve(mobileRoot, relativePath), "utf8");
const screenSource = read("src/screens/CustomerTermsOfServiceScreen.tsx");
const designSource = read("src/design/webDesignParity.ts");
const routeSource = read("app/terms-of-service.tsx");

describe("Terms of Service page parity (/terms-of-service)", () => {
  it("uses the canonical Terms of Service markdown source", () => {
    expect(screenSource).toContain("currentTermsOfServiceMarkdown");
    expect(screenSource).toContain("parseLegalMarkdown");
  });

  it("uses its own display metadata (Terms of Service title)", () => {
    expect(screenSource).toContain("webTermsOfServicePage");
    expect(designSource).toContain('title: "Terms of Service"');
    expect(designSource).toContain('articleLabel: "Terms of Service"');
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

  it("mounts the screen through the Expo Router entry", () => {
    expect(routeSource).toContain("CustomerTermsOfServiceScreen");
  });

  it("uses the shared legalMarkdown renderer (not a private copy)", () => {
    expect(screenSource).toContain("LegalMarkdownBlockView");
    expect(screenSource).toContain("@mobile/legal/legalMarkdown");
  });

  it("carries the canonical accessibility and e2e article id", () => {
    expect(screenSource).toContain('testID="terms-of-service-article"');
  });
});
