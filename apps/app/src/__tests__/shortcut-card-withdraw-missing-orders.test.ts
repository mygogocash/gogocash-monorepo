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
 * The second and third cards from the owner's 2026-08-15 set: "bring user to withdraw
 * page" and "bring user to missing order submission". The fourth — Invite Friends — is
 * NOT here: it has no artwork yet, and a card with no picture is not a card.
 *
 * Placement, from the plan the owner approved and extended:
 *   · Withdraw       → Referral
 *   · Missing Orders → My Wallet, Withdraw
 *   · Terms          → Account Settings (the owner's own addition)
 *
 * `shortcut-card-destinations` owns the rule that no card ships without a destination.
 * This suite owns these three placements and the two new catalog entries.
 */
describe("withdraw + missing-orders shortcut cards", () => {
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
    },
  );

  const PLACEMENTS = [
    { page: "Referral", file: "src/screens/CustomerReferralScreen.tsx", cards: ["withdraw"] },
    { page: "My Wallet", file: "src/screens/CustomerWalletScreen.tsx", cards: ["missingOrders"] },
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

  it("invite friends > given no artwork exists > then no half-built card ships", () => {
    /*
     * The fourth card the owner asked for. Blocked on artwork, and deliberately absent
     * rather than shipped with a placeholder: #1435 already shipped cards that drew a
     * link arrow and did nothing, which is what `shortcut-card-destinations` exists for.
     *
     * When the art lands, this expectation is what should fail first.
     */
    const hasArt = fs
      .readdirSync(path.join(mobileRoot, "assets"))
      .some((f) => /^shortcut-card-(invite|referral|friend)/.test(f));
    expect(
      "inviteFriends" in shortcutCardCatalog,
      hasArt
        ? "artwork has landed — wire the invite-friends card and delete this guard"
        : "no invite-friends card until its artwork exists",
    ).toBe(hasArt);
  });
});
