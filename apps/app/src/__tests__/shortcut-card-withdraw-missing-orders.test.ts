import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { shortcutCardCatalog } from "@mobile/design/webDesignParity";

const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

/**
 * The 2026-08-15 shortcut-card set. Invite Friends was blocked on artwork (#1887);
 * the PNG is now in assets/ so the card is a real destination, not a placeholder.
 *
 * Placement, from the plan the owner approved and extended:
 *   · Withdraw       → Referral
 *   · Missing Orders → My Wallet, Withdraw
 *   · Terms          → Account Settings (the owner's own addition)
 *   · Invite Friends → Personal Information, My Rating Score, Favorite Brands, My Wallet
 *
 * `shortcut-card-destinations` owns the rule that no card ships without a destination.
 * This suite owns these placements and catalog entries.
 */
describe("withdraw + missing-orders + invite-friends shortcut cards", () => {
  const NEW_CARDS = [
    {
      id: "withdraw",
      accent: "Withdraw",
      route: "/withdraw",
      art: "assets/shortcut-card-withdraw.png",
    },
    {
      id: "missingOrders",
      accent: "Missing Orders",
      route: "/missing-orders",
      art: "assets/shortcut-card-track-order.png",
    },
    {
      id: "inviteFriends",
      accent: "Invite Friends",
      route: "/referral",
      art: "assets/shortcut-card-invite-friends.png",
    },
  ] as const;

  it.each(NEW_CARDS)(
    "$id > given the shared catalog > then its copy is defined once, there",
    ({ id, accent }) => {
      // Defined in the catalog rather than at each call site: the terms card proved a
      // retyped card drifts the moment one page is reworded.
      const card = (shortcutCardCatalog as Record<string, { accent: string }>)[id];
      expect(card, `shortcutCardCatalog.${id} exists`).toBeTruthy();
      expect(card.accent).toBe(accent);
    },
  );

  it.each(NEW_CARDS)(
    "$id > given a member taps it > then the group routes it to $route",
    ({ id, route }) => {
      const group = read("src/components/ShortcutCardGroup.tsx");
      if (id === "missingOrders") {
        expect(group).toMatch(
          new RegExp(`${id}:\\s*ORDER_ID_CLAIM_ROUTE`),
        );
        return;
      }
      expect(group).toMatch(new RegExp(`${id}:\\s*"${route}"`));
    },
  );

  it.each(NEW_CARDS)("$id > given its slot > then the artwork exists and is wired", ({ art }) => {
    const file = art.split("/").pop() as string;
    expect(fs.existsSync(path.join(mobileRoot, art)), `${art} exists`).toBe(true);
    expect(read("src/components/ShortcutCardGroup.tsx")).toContain(file);
  });

  it.each(NEW_CARDS)(
    "$id > given a Thai member > then BOTH of its lines resolve to Thai",
    ({ id, accent }) => {
      /*
       * tc() reverse-looks-up Thai BY the English string, so an English line with no
       * catalog entry renders English to a Thai member with nothing failing loudly.
       * Both halves of the card are checked, not just the accent.
       */
      const card = (shortcutCardCatalog as Record<string, { title: string }>)[id];
      expect(translateCopy(accent, "th"), `"${accent}" has Thai`).not.toBe(accent);
      expect(translateCopy(card.title, "th"), `"${card.title}" has Thai`).not.toBe(
        card.title,
      );
      if (id === "inviteFriends") {
        expect(translateCopy("Invite Friends", "th")).toBe("ชวนเพื่อน");
        expect(translateCopy("Share and", "th")).toBe("แชร์แล้ว");
      }
    },
  );

  const PLACEMENTS = [
    { page: "Referral", file: "src/screens/CustomerReferralScreen.tsx", cards: ["withdraw"] },
    {
      page: "My Wallet",
      file: "src/screens/CustomerWalletScreen.tsx",
      cards: ["missingOrders", "inviteFriends"],
    },
    {
      page: "Withdraw",
      file: "src/screens/CustomerMoneyActionScreen.tsx",
      cards: ["missingOrders"],
    },
    {
      page: "Account Settings",
      file: "src/screens/CustomerAccountSettingsScreen.tsx",
      cards: ["terms"],
    },
    {
      page: "Personal Information",
      file: "src/screens/CustomerProfileDetailScreen.tsx",
      cards: ["inviteFriends"],
    },
    {
      page: "My Rating Score",
      file: "src/screens/CustomerCreditScoreScreen.tsx",
      cards: ["inviteFriends"],
    },
    {
      page: "Favorite Brands",
      file: "src/screens/CustomerFavoriteBrandsScreen.tsx",
      cards: ["inviteFriends"],
    },
  ] as const;

  it.each(PLACEMENTS)("$page > given the approved plan > then it carries $cards", ({ file, cards }) => {
    const source = read(file);
    expect(source, "the page opts into the shared group").toContain("ShortcutCardGroup");
    for (const card of cards) {
      expect(source, `${card} is named in this page's group`).toMatch(
        new RegExp(`cards=\\{\\[[^\\]]*"${card}"`),
      );
    }
  });

});
