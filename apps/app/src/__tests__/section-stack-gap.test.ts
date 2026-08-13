import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { spacing } from "@mobile/theme/tokens";

/*
 * Founder call 2026-08-13: My Wallet takes Account Settings' spacing between sections.
 *
 * Settings carried a bare `gap: 40`. Rather than the wallet growing a second literal of
 * the same number, both now read one token — the same shape `homeStackGap` already
 * establishes for a named layout rhythm. Two copies of 40 is exactly how the two pages
 * would drift apart the next time one is retuned.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

describe("section stack gap", () => {
  it("is one token, not a number copied per screen", () => {
    expect(spacing.sectionStackGap).toBe(40);
  });

  it("Account Settings reads the token instead of its old literal", () => {
    const settings = read("src/screens/CustomerAccountSettingsScreen.tsx");

    expect(settings).toContain("gap: spacing.sectionStackGap,");
    expect(settings).not.toMatch(/\n\s*gap: 40,/);
  });

  it("My Wallet reads the same token", () => {
    const wallet = read("src/screens/CustomerWalletScreen.tsx");

    expect(wallet).toContain("gap: spacing.sectionStackGap,");
  });

  it("the wallet still supplies its own padding with the gap", () => {
    // `contentStyle` REPLACES the frame's defaultContent rather than merging into it,
    // so a page that passes only a gap silently loses the 16pt page padding.
    const wallet = read("src/screens/CustomerWalletScreen.tsx");
    const contentStyle = wallet.match(
      /walletContent: \{([\s\S]*?)\n\s*\},/,
    )?.[1];

    expect(contentStyle).toBeDefined();
    expect(contentStyle).toContain("gap: spacing.sectionStackGap,");
    expect(contentStyle).toContain("padding: spacing.md,");
  });

  it("both wallet branches pass it, so loading does not sit tighter than loaded", () => {
    const wallet = read("src/screens/CustomerWalletScreen.tsx");

    expect(
      wallet.match(/contentStyle=\{styles\.walletContent\}/g),
    ).toHaveLength(2);
  });
});
