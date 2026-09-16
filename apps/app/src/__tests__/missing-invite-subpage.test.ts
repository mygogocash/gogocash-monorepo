import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { shortcutCardCatalog } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";

const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

/**
 * The missing-invite claim as a sub-page (owner call 2026-09-16).
 *
 * It began as a form in the middle of the Referral page and came off it for the
 * reason the missing-orders claim is not on the Wallet page: that page is
 * share-and-earn, and the very large majority have nothing to report.
 */
describe("the missing-invite sub-page", () => {
  it("given the Referral page > then the claim form is no longer inline on it", () => {
    const source = read("src/screens/CustomerReferralScreen.tsx");

    expect(source).not.toContain("MissingInviterClaimCard");
  });

  it("given the Referral page > then it offers the claim as a shortcut card", () => {
    const source = read("src/screens/CustomerReferralScreen.tsx");

    expect(source).toContain('cards={["withdraw", "missingInvite"]}');
  });

  it("given the card > then it opens the sub-page that holds the form", () => {
    const group = read("src/components/ShortcutCardGroup.tsx");
    const route = read("app/missing-invite.tsx");

    expect(group).toContain('missingInvite: "/missing-invite"');
    expect(route).toContain("CustomerMissingInviteScreen");
  });

  it("given the sub-page > then it is the only place the form now lives", () => {
    const screen = read("src/screens/CustomerMissingInviteScreen.tsx");

    expect(screen).toContain("MissingInviterClaimCard");
  });

  /*
   * The house rule every shortcut card follows: the card's accent names the
   * page it opens. A card headed one thing that opens a page headed another is
   * the exact defect the terms card was corrected for.
   *
   * The same string is also the heading inside the page — the shape Missing
   * Orders set, which renders its own title in its back bar and above its
   * intro from one source.
   */
  it("given the card's accent > then it is the sub-page's own title", async () => {
    const { webReferralPage } = await import("@mobile/design/webDesignParity");

    expect(shortcutCardCatalog.missingInvite.accent).toBe(
      webReferralPage.claim.title,
    );
  });

  it("given Thai > then both the card and the page title are translated", () => {
    const untranslated = [
      shortcutCardCatalog.missingInvite.title,
      shortcutCardCatalog.missingInvite.accent,
    ].filter((line) => translateCopy(line, "th") === line);

    expect(untranslated).toEqual([]);
  });
});
