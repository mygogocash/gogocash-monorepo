import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { REFERRAL_MEMBER_TILE, REFERRAL_TILE } from "./referralTableStyle";

/**
 * One source for the referral screens' table chrome and tile frame.
 *
 * The owner pointed at the GoGoCash Users table and the Inviter reward tiles as
 * the reference (2026-09-13). Both referral tables and the three tiles now read
 * their classes from one module, so a change lands on every screen at once
 * instead of on whichever file someone remembered to edit.
 */

const read = (path: string) =>
  readFileSync(resolve(process.cwd(), path), "utf8");

const style = read("src/components/referral/referralTableStyle.ts");
const mainTable = read("src/components/referral/ReferralManagement.tsx");
const userTab = read("src/components/referral/UserReferralsTab.tsx");
const inviterReward = read("src/components/referral/InviterRewardSection.tsx");
const usersTable = read("src/components/user/UsersTable.tsx");

describe("referral table chrome", () => {
  it("given both referral tables > then neither writes its own table classes", () => {
    for (const [name, source] of [
      ["ReferralManagement", mainTable],
      ["UserReferralsTab", userTab],
    ] as const) {
      expect(source, name).toContain("referralTableStyle");
      // The old hand-written chrome, which is what drifted.
      expect(source, name).not.toContain('className="min-w-full text-left');
      expect(source, name).not.toContain("px-3 py-3");
    }
  });

  /*
   * The reference is the Users table, so the shared values have to be the ones
   * it actually uses. Reading them out of that file keeps this honest if it
   * ever changes.
   */
  it("given the Users table as reference > then the shared chrome matches it", () => {
    for (const chrome of [
      "divide-y divide-gray-200 dark:divide-gray-700",
      "divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-900",
      // The column header is asserted in two halves because the referral tables
      // add one class between them — see the test below.
      "px-6 py-3 text-left text-xs font-medium tracking-wider",
      "text-gray-500 uppercase dark:text-gray-400",
      "px-6 py-4 whitespace-nowrap",
      "hover:bg-gray-50 dark:hover:bg-gray-800",
    ]) {
      expect(usersTable, chrome).toContain(chrome);
      expect(style, chrome).toContain(chrome);
    }
  });

  /*
   * The one deliberate departure from the reference. These tables sit in a
   * narrower card than the Users page, and without it "Create Ac." breaks over
   * two lines while the row beneath stays on one. Pinned here so it reads as a
   * decision rather than as the copy having drifted.
   */
  it("given the narrower card > then column headers are kept on one line", () => {
    expect(style).toContain("tracking-wider whitespace-nowrap");
  });
});

describe("referral section headings", () => {
  /*
   * The owner's call, 2026-09-13: one heading style across both Referrals
   * screens. On the member's page that makes it louder than the small capitals
   * its neighbouring tabs use — chosen deliberately, so that the two Referrals
   * screens read as the same thing rather than each matching its own street.
   */
  it("given both Referrals screens > then neither writes its own heading class", () => {
    for (const [name, source] of [
      ["ReferralManagement", mainTable],
      ["UserReferralsTab", userTab],
    ] as const) {
      expect(source, name).toContain("REFERRAL_SECTION_HEADING");
      expect(source, name).not.toContain("text-lg font-semibold");
      expect(source, name).not.toContain(
        "text-sm font-semibold tracking-wider",
      );
    }
  });

  it("given the shared heading > then it uses a design-set role, not a raw size", () => {
    expect(style).toContain(
      'REFERRAL_SECTION_HEADING =\n  "text-head-md font-semibold text-gray-900 dark:text-white"',
    );
  });
});

describe("referral tiles", () => {
  /** The card a tile sits inside. Both referral sections use it. */
  const SECTION_FILL = ["bg-white", "dark:bg-white/[0.03]"];

  it("given both tile kinds > then both read their frame from here", () => {
    expect(inviterReward).toContain("referralTableStyle");
    expect(userTab).toContain("referralTableStyle");
    expect(style).toContain("REFERRAL_TILE =");
    expect(style).toContain("REFERRAL_MEMBER_TILE =");
  });

  it("given both themes > then each tile carries a fill in each", () => {
    for (const tile of [REFERRAL_TILE, REFERRAL_MEMBER_TILE]) {
      const classes = tile.split(" ");
      expect(classes.some((c) => c.startsWith("bg-"))).toBe(true);
      expect(classes.some((c) => c.startsWith("dark:bg-"))).toBe(true);
    }
  });

  /*
   * The owner's call, 2026-09-13, after three rounds of the tiles reading as
   * frames around nothing: a member's tiles get a SOLID fill, deliberately a
   * different colour from the programme's tiles on the main page.
   *
   * A translucent wash cannot do this. Dark-mode surfaces here are thin washes
   * of white that add together, so a tile painted the same way as the card
   * behind it lands a couple of percent apart — measurable, invisible.
   */
  it("given a member's tile > then its fill is solid, not the card's own wash", () => {
    const classes = REFERRAL_MEMBER_TILE.split(" ");
    for (const wash of ["bg-white", "dark:bg-white/[0.03]"]) {
      expect(classes).not.toContain(wash);
    }
    expect(classes).toContain("bg-gray-100");
    expect(classes).toContain("dark:bg-gray-800");
  });

  /*
   * Different colour, same object. The owner asked for the member's tiles to
   * differ from the main page's; everything except the fill still has to match,
   * or they stop being the same component wearing two colours.
   */
  it("given the two tile kinds > then only their fill differs", () => {
    const withoutFill = (tile: string) =>
      tile
        .split(" ")
        .filter((c) => !c.startsWith("bg-") && !c.startsWith("dark:bg-"))
        .join(" ");

    expect(withoutFill(REFERRAL_MEMBER_TILE)).toBe(withoutFill(REFERRAL_TILE));
  });

  /*
   * The bug the owner reported on 2026-09-13: the tiles read as frames around
   * nothing. The cause was depth, not colour. Dark-mode surfaces here are
   * translucent white, so they ADD — the member's card sat inside a tinted
   * wrapper, the tiles sat inside the card, and by the third layer each step
   * was a couple of percent that nobody can see.
   *
   * The Inviter reward card, which the owner pointed at as correct, sits
   * straight on the page and is two layers, not three. This pins the tab to the
   * same depth. Fixing it with a louder tile colour instead would have left the
   * wrapper in place and put a retired colour into new code.
   */
  it("given the member's card > then it sits on the page, not inside a tinted panel", () => {
    for (const tint of SECTION_FILL) {
      expect(
        userTab
          .split("\n")
          .filter((l) => l.includes("space-y-6"))
          .join(),
        tint,
      ).not.toContain(tint);
    }
    expect(userTab).not.toContain("bg-gray-50 p-4 dark:bg-white/[0.02]");
  });

  /*
   * Both Referrals cards are one layer over the page, so a tile inside either
   * lands on the same colour and reads the same. Two different card fills would
   * put the two screens back out of step.
   */
  it("given both Referrals cards > then they paint the same single surface", () => {
    const card = (source: string) =>
      source
        .split("\n")
        .find((line) => line.includes("<section className="))
        ?.trim();

    expect(card(userTab)).toBe(card(inviterReward));
    for (const fill of SECTION_FILL) {
      expect(card(userTab)).toContain(fill);
    }
  });
});
