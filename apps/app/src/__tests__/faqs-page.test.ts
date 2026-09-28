import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  customerFaqGroups,
  MEMBERSHIP_FAQ_ITEMS,
  membershipFaqItemsForPlatform,
} from "@mobile/design/faqCatalog";
import {
  profileHubMenuItems,
  shortcutCardCatalog,
  webMissingOrdersPage,
  webReferralPage,
} from "@mobile/design/webDesignParity";
import { EN_VALUE_TO_KEY, MESSAGES, translateCopy } from "@mobile/i18n/messages";
import { mobileParityRoutes } from "@mobile/navigation/routes";

/*
 * Owner call 2026-08-17: one FAQs page that carries every FAQ in the app.
 *
 * The three sets it gathers stay on their own pages too — the owner asked for a
 * duplicate, not a move, because a member reading Missing Orders wants the answer
 * where the question came up rather than a trip to a menu.
 *
 * A duplicate of the TEXT is the thing to avoid: this page references the same
 * objects the three pages render, so a reworded question changes in both places at
 * once. It also keeps Thai working — tc() resolves Thai BY the English string, so a
 * second, separately-typed copy would silently fall back to English the day one of
 * them was edited.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const SCREEN = "src/screens/CustomerFaqsScreen.tsx";

function screenCode(): string {
  const source = fs.readFileSync(path.join(mobileRoot, SCREEN), "utf8");
  // Line comments first — a `/*` inside one would open a fake block comment and
  // swallow the code behind it.
  return source.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
}

describe("FAQs page — the catalogue behind it", () => {
  it("groups > all three sets are present, in page order", () => {
    const groups = customerFaqGroups();

    expect(groups.map((group) => group.heading)).toEqual([
      webMissingOrdersPage.faqTitle,
      webReferralPage.faq.title,
      "Billing & membership FAQ",
    ]);
    // Three referral answers were dropped with the ฿20 reward and two written to
    // replace them, so the referral set is one shorter than the parity list.
    // +1 for #2625 wallet currency conversion FAQ on the cashback help set.
    expect(groups.flatMap((group) => group.items)).toHaveLength(11);
  });

  it("groups > carries the SAME item objects the three pages render", () => {
    // Identity, not deep equality: a copy would pass a value check and still drift the
    // moment one side is reworded.
    const groups = customerFaqGroups();

    expect(groups[0]!.items).toBe(webMissingOrdersPage.faqs);
    expect(groups[2]!.items).toBe(MEMBERSHIP_FAQ_ITEMS);
    // The referral set is filtered, so it is a new array of the same objects.
    for (const item of groups[1]!.items) {
      expect(webReferralPage.faq.items).toContain(item);
    }
  });

  it("groups > never re-promises the deleted ฿20 reward on a page of its own", () => {
    // This page renders the same referral answers the Referral screen does. Three
    // of them presupposed a reward that no longer exists in any build.
    const referral = customerFaqGroups()[1]!;

    expect(referral.items.map((item) => item.question)).toEqual([
      "When do I get paid?",
      "How long does my friend have to shop?",
      "Tracking Disclaimers",
    ]);
  });

  it("groups > every question and answer reaches Thai", () => {
    const untranslated = customerFaqGroups()
      .flatMap((group) => [group.heading, ...group.items.flatMap((i) => [i.question, i.answer])])
      .filter((english) => {
        const key = EN_VALUE_TO_KEY.get(english);
        return key === undefined || MESSAGES.th[key] === undefined;
      });

    expect(untranslated).toEqual([]);
  });
});

describe("FAQs page — how a member reaches it", () => {
  it("menu > the Profile menu carries a FAQs row pointing at /faqs", () => {
    const row = profileHubMenuItems.find((item) => item.label === "FAQs");

    expect(row).toBeDefined();
    expect(row).toMatchObject({ href: "/faqs", activePrefix: "/faqs" });
  });

  it("menu > the row's icon is its OWN, shared with no other row", () => {
    // Read as text: importing the icon map pulls in react-native-svg, which the source
    // suite has no renderer for.
    const icons = fs.readFileSync(
      path.join(mobileRoot, "src/components/profileMenuIcons.ts"),
      "utf8",
    );
    const map = icons.slice(
      icons.indexOf("const PROFILE_MENU_ICONS"),
      icons.indexOf("export function getProfileMenuIcon"),
    );

    // Owner call 2026-08-17: FAQs takes the question mark — the same glyph its own
    // accordion puts beside every question — and Help Center takes the book.
    expect(map).toMatch(/^\s*FAQs: HelpIcon,$/m);
    expect(map).toMatch(/^\s*"Help Center": BookOpenIcon,$/m);
    // Neither glyph may land on a third row: one mark on two rows tells a member
    // nothing about which one does what.
    expect(map.match(/HelpIcon/g)).toHaveLength(1);
    expect(map.match(/BookOpenIcon/g)).toHaveLength(1);
  });

  it("menu > the label reaches Thai", () => {
    const key = EN_VALUE_TO_KEY.get("FAQs");

    expect(key, '"FAQs" is not in the catalog').toBeDefined();
    expect(MESSAGES.th[key!]).toBe("คำถามที่พบบ่อย");
  });

  it("route > /faqs is registered, and is guarded like the menu it hangs off", () => {
    const route = mobileParityRoutes.find((candidate) => candidate.id === "faqs");

    expect(route).toBeDefined();
    expect(route).toMatchObject({ webPath: "/faqs", nativePath: "/faqs" });
    // Every other row of the Profile menu requires auth; a public page here would widen
    // that rule for no one, since the menu is the only way in.
    expect(route!.requiresAuth).toBe(true);
  });

  it("route > the Expo route file exists", () => {
    expect(fs.existsSync(path.join(mobileRoot, "app/faqs.tsx"))).toBe(true);
  });
});

describe("FAQs page — on the locked sub-page layout", () => {
  it("frame > renders ProfileSubPageFrame rather than a hand-rolled shell and bar", () => {
    const code = screenCode();

    expect(code).toContain("<ProfileSubPageFrame");
    expect(code).not.toContain("<AccountPageShell");
    expect(code).not.toMatch(/function \w*TopBar\(/);
  });

  it("rhythm > declares none of its own", () => {
    expect(screenCode()).not.toContain("contentStyle=");
  });

  it("frame > given the page was reached from anywhere > then back returns there", () => {
    // The route is public and reachable from a support link, so the frame's fixed
    // link to /profile would send a signed-out reader at the auth guard.
    const code = screenCode();

    expect(code).toContain("onBackPress");
    expect(code).toContain("router.canGoBack()");
  });

  it("list > reuses the shared accordion instead of a fourth copy of it", () => {
    expect(screenCode()).toContain("<CustomerFaqAccordion");
  });
});

describe("FAQs page — the shortcut cards under the answers", () => {
  /*
   * Owner call 2026-08-17: the page ends with somewhere to go when an answer was not
   * enough. LINE leads — it is the fallback for "none of this helped" — and the four
   * app destinations follow.
   */
  const CARD_ORDER = [
    "support",
    "cashback",
    "missingOrders",
    "withdraw",
    "terms",
  ] as const;

  it("cards > the page opts into the shared group rather than hand-rolling five cards", () => {
    const code = screenCode();

    expect(code).toContain("<ShortcutCardGroup");
    expect(code).toContain(
      `cards={[${CARD_ORDER.map((id) => `"${id}"`).join(", ")}]}`,
    );
  });

  it("cards > they sit BELOW the answers, not above them", () => {
    const code = screenCode();

    expect(code.indexOf("<CustomerFaqAccordion")).toBeLessThan(
      code.indexOf("<ShortcutCardGroup"),
    );
  });

  it("group > carries every id this page names", () => {
    const group = fs.readFileSync(
      path.join(mobileRoot, "src/components/ShortcutCardGroup.tsx"),
      "utf8",
    );

    for (const id of CARD_ORDER) {
      expect(group, `the group has no "${id}" card`).toContain(id);
    }
  });

  it("group > the LINE card is the shared Contact Support component, not a fifth copy of it", () => {
    // One control, one destination — the LINE official account. A second hand-built
    // version is exactly what #1343 collapsed.
    const group = fs.readFileSync(
      path.join(mobileRoot, "src/components/ShortcutCardGroup.tsx"),
      "utf8",
    );

    expect(group).toContain("<ContactSupportSection");
    expect(group).not.toContain("openExternalUrl");
  });

  it("group > the cashback card opens the Learn Center INSIDE the app", () => {
    // Owner decision 2026-08-15: a guide opens in the viewer rather than handing the
    // member to a browser mid-task.
    const group = fs.readFileSync(
      path.join(mobileRoot, "src/components/ShortcutCardGroup.tsx"),
      "utf8",
    );

    expect(group).toContain("LearnCenterViewer");
    expect(group).toContain("learnCenterGuideLinks.shopping");
  });

  it("cashback card > its copy is defined once, in the shared catalog", () => {
    // The terms card proved a retyped card drifts the moment one page is reworded, so
    // Missing Orders' own quick-card list references the catalog instead of restating it.
    const catalog = shortcutCardCatalog as Record<
      string,
      { accent: string; title: string }
    >;

    expect(catalog.cashback).toEqual({
      title: "How to get",
      accent: "Cashback",
      icon: "shopping",
    });
    expect(webMissingOrdersPage.quickCards).toContain(catalog.cashback);
  });

  it("cards > every line on them reaches Thai", () => {
    const catalog = shortcutCardCatalog as Record<
      string,
      { accent: string; title: string }
    >;
    const lines = ["cashback", "missingOrders", "withdraw", "terms", "inviteFriends"].flatMap((id) => [
      catalog[id]!.title,
      catalog[id]!.accent,
    ]);

    expect(lines.filter((line) => translateCopy(line, "th") === line)).toEqual([]);
  });
});

describe("GoGoPass paywall FAQ — no steering on native (brief section 4)", () => {
  it.each(["ios", "android"])("%s drops the answer that names web subscription billing", (os) => {
    const items = membershipFaqItemsForPlatform(os);
    expect(items.map((item) => `${item.question} ${item.answer}`).join(" ")).not.toMatch(/\bweb\b/i);
    // Only that one answer goes; the rest are the same shared objects.
    expect(items).toHaveLength(MEMBERSHIP_FAQ_ITEMS.length - 1);
    for (const item of items) expect(MEMBERSHIP_FAQ_ITEMS).toContain(item);
  });

  it("the web keeps every answer, as the same list", () => {
    expect(membershipFaqItemsForPlatform("web")).toBe(MEMBERSHIP_FAQ_ITEMS);
  });

  /*
   * Verify-review finding: /faqs gathered the unfiltered GoGoPass list, so the
   * native FAQs page still named web subscription billing.
   */
  const membershipText = (os: string) =>
    customerFaqGroups({ os })
      .find((group) => group.id === "membership")!
      .items.map((item) => `${item.question} ${item.answer}`)
      .join(" ");

  it.each(["ios", "android"])("the /faqs GoGoPass group on %s drops the web-billing answer", (os) => {
    expect(membershipText(os)).not.toMatch(/\bweb\b/i);
    expect(customerFaqGroups({ os }).find((group) => group.id === "membership")!.items).toEqual(
      membershipFaqItemsForPlatform(os),
    );
  });

  it("the /faqs GoGoPass group on the web keeps the web-billing answer", () => {
    expect(membershipText("web")).toMatch(/web subscription billing/);
    expect(customerFaqGroups({ os: "web" }).find((group) => group.id === "membership")!.items).toBe(
      MEMBERSHIP_FAQ_ITEMS,
    );
  });

  it("the FAQs screen passes this platform to the catalogue", () => {
    expect(screenCode()).toMatch(/customerFaqGroups\(\{[^}]*\bos: Platform\.OS\b/);
  });
});

describe("FAQs page — the pages it was gathered from keep theirs", () => {
  it.each([
    ["src/screens/CustomerMissingOrdersScreen.tsx", "<CustomerFaqAccordion"],
    ["src/screens/CustomerReferralScreen.tsx", "<CustomerFaqAccordion"],
    // The v2 GoGoPass paywall renders the shared accordion over the shared data.
    ["src/screens/v2/membership/MembershipV2Screen.tsx", "<CustomerFaqAccordion"],
    ["src/screens/v2/membership/MembershipV2Screen.tsx", "membershipFaqItemsForPlatform"],
  ])("%s still renders its own FAQ list", (screen, marker) => {
    expect(fs.readFileSync(path.join(mobileRoot, screen), "utf8")).toContain(marker);
  });
});
