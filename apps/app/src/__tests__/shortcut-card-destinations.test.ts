import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  shortcutCardCatalog,
  webMissingOrdersPage,
} from "@mobile/design/webDesignParity";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

/**
 * Every shortcut card names a destination, and every destination is reachable.
 *
 * #1435 shipped these cards with artwork and copy but no `onPress` at all — three
 * cards drawing an external-link arrow while doing nothing. This suite exists so a
 * card can never again ship without somewhere to go.
 *
 * Owner decision 2026-08-15: the "Step by step / User Guide" card became
 * "Read our / Terms & Conditions", pointing at the in-app Terms page rather than
 * the public docs, because the app serves the real accepted document from the API.
 */
describe("shortcut card destinations", () => {
  const cardFor = (accent: string) =>
    webMissingOrdersPage.quickCards.find((card) => card.accent === accent);

  it("terms card > given the quick card set > then it replaced the user guide card", () => {
    // The accent names the DOCUMENT it opens, not the legal menu group. Owner call
    // 2026-08-15 after seeing a card headed "Terms & Conditions" open a page headed
    // "Terms of Service": one idea, one name, in both languages.
    expect(cardFor("Terms of Service")).toEqual({
      title: "Read our",
      accent: "Terms of Service",
      icon: "terms",
    });
    expect(cardFor("User Guide")).toBeUndefined();
    expect(cardFor("Terms & Conditions")).toBeUndefined();
  });

  it("terms card > given a member taps it > then it opens the in-app terms route", () => {
    const screen = readMobileFile("src/screens/CustomerMissingOrdersScreen.tsx");

    // The canonical customer T&C destination: the same route the sign-in consent
    // and the legal re-acceptance gate link to, served from the legal-documents API.
    expect(screen).toMatch(/terms:\s*"\/terms-of-service"/);
    // Route pushes, not the external Learn Center viewer.
    expect(screen).toMatch(/router\.push\(/);
  });

  it("cashback card > given the same set > then it still opens the Learn Center viewer", () => {
    const screen = readMobileFile("src/screens/CustomerMissingOrdersScreen.tsx");

    expect(cardFor("Cashback")?.icon).toBe("shopping");
    expect(screen).toMatch(/shopping:\s*learnCenterGuideLinks\.shopping/);
    expect(screen).toContain("LearnCenterViewer");
  });

  it("terms card > given its artwork > then the asset is named for what it now shows", () => {
    const screen = readMobileFile("src/screens/CustomerMissingOrdersScreen.tsx");

    expect(
      fs.existsSync(path.join(mobileRoot, "assets/shortcut-card-terms.png")),
      "assets/shortcut-card-terms.png exists",
    ).toBe(true);
    expect(
      fs.existsSync(path.join(mobileRoot, "assets/shortcut-card-user-guide.png")),
      "the old user-guide asset name is retired",
    ).toBe(false);
    expect(screen).toContain("shortcut-card-terms.png");
  });

  it("shared catalog > given the terms card renders on several pages > then its copy is defined once", () => {
    const parity = readMobileFile("src/design/webDesignParity.ts");

    // The Missing Orders list REFERENCES the catalog entry instead of retyping it,
    // so rewording the card cannot leave one page saying something else.
    expect(parity).toMatch(/quickCards:\s*\[[\s\S]*?shortcutCardCatalog\.terms/);
    expect(shortcutCardCatalog.terms).toEqual({
      title: "Read our",
      accent: "Terms of Service",
      icon: "terms",
    });
  });

  it("shared group > given a page opts in > then the group routes each card by id", () => {
    const group = readMobileFile("src/components/ShortcutCardGroup.tsx");

    expect(group).toMatch(/terms:\s*"\/terms-of-service"/);
    expect(group).toContain("shortcutCardCatalog");
    expect(group).toContain("ShortcutCard");
  });

  it("personal information > given the owner's placement > then it carries the terms card", () => {
    const detail = readMobileFile("src/screens/CustomerProfileDetailScreen.tsx");

    expect(detail).toContain("ShortcutCardGroup");
    expect(detail).toMatch(/cards=\{\[[^\]]*"terms"/);
  });

  it("terms card > given a Thai member > then both copy lines are translated", () => {
    // tc() reverse-looks-up Thai BY the English string, so new English copy without a
    // catalog entry silently renders English to Thai members. Both lines must resolve.
    expect(translateCopy("Read our", "th")).not.toBe("Read our");
    // The same Thai the Terms page itself is titled with, so the pair matches in Thai too.
    expect(translateCopy("Terms of Service", "th")).toBe("เงื่อนไขการให้บริการ");
  });
});
