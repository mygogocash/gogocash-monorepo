import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  webContactSupport,
  webLineOfficialFab,
  webMissingOrdersPage,
} from "@mobile/design/webDesignParity";

/*
 * Founder call 2026-08-14: Contact Support takes the shortcut-card design everywhere it
 * appears — My Wallet (loading and loaded) and Missing Orders — with the same function it
 * always had: open the LINE official account.
 *
 * It is changed in ONE place. The row was already extracted into a shared component
 * (#1343), so the three call sites are untouched and cannot drift apart.
 *
 * Missing Orders drops its "Contact Team Support" quick card in the same step: it carried
 * the same artwork and the same meaning, and would have sat directly above this one.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

const SUPPORT = "src/components/ContactSupportSection.tsx";
const CARD = "src/components/ShortcutCard.tsx";
const MISSING_ORDERS = "src/screens/CustomerMissingOrdersScreen.tsx";

describe("Contact Support on the shortcut card", () => {
  it("renders the shared card, not its own hand-rolled row", () => {
    const support = read(SUPPORT);

    expect(support).toContain("<ShortcutCard");
    // The row it replaced: a bordered strip with a headphones glyph and a stacked pair of
    // labels. Asserted as absences so it cannot creep back beside the card.
    expect(support).not.toContain("HeadphonesIcon");
    expect(support).not.toMatch(/minHeight: 56/);
  });

  it("keeps the function it had — it still opens the LINE account", () => {
    const support = read(SUPPORT);

    expect(support).toContain("openExternalUrl(webLineOfficialFab.href)");
    expect(webLineOfficialFab.href).toBe("https://lin.ee/7om5sAr");
  });

  it("keeps its own words, and stays one named control for a screen reader", () => {
    const support = read(SUPPORT);

    expect(webContactSupport.title).toBe("Contact Support");
    expect(webContactSupport.subtitle).toBe("Chat with us on LINE");
    expect(support).toContain("title={tc(webContactSupport.title)}");
    expect(support).toContain("accent={tc(webContactSupport.subtitle)}");
    expect(support).toContain("accessibilityLabel");
  });

  it("all three call sites get it, because the change is in the shared component", () => {
    for (const [file, expected] of [
      ["src/screens/CustomerWalletScreen.tsx", 2],
      [MISSING_ORDERS, 1],
    ] as const) {
      expect(
        read(file).match(/<ContactSupportSection\s*\/>/g)?.length ?? 0,
        file,
      ).toBe(expected);
    }
  });

  it("Missing Orders drops the quick card that duplicated it", () => {
    const screen = read(MISSING_ORDERS);

    // The catalog keeps all three (it is the web page's data); the SCREEN renders the two
    // that are not the support topic.
    expect(webMissingOrdersPage.quickCards).toHaveLength(3);
    expect(screen).toContain("SHORTCUT_CARD_TOPICS");
    expect(screen).not.toMatch(/support: \w*[Ss]hortcutArt/);
  });

  it("a long accent line shrinks to fit rather than running under the arrow", () => {
    const card = read(CARD);

    // "Chat with us on LINE" is ~946 units at the reference's 86, against the 784 between
    // the copy and the CTA icon. Svg text cannot wrap or ellipsize, so it would simply
    // overrun. Short accents ("Cashback", "User Guide") are untouched by this.
    expect(card).toContain("ACCENT_MAX_WIDTH");
    expect(card).toMatch(/Math\.min\(\s*ACCENT_FONT_SIZE/);
  });
});
