import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * #5707 UX audit item 22: one Tabs, one Pager and one way out of a filtered
 * empty list, checked over every redesign source file.
 *
 * - Tabs: the underline tab look (`-mb-px`) is drawn in ui/Tabs.tsx only.
 * - Pager: every paged list can change its page size, starts at the kit's
 *   DEFAULT_PAGE_SIZE and offers the kit's PAGE_SIZE_OPTIONS.
 * - Empty: a list that can be filtered and comes up empty offers
 *   "Clear filters" (StateBlock `onClearFilters`).
 */
const REDESIGN = resolve(process.cwd(), "src/redesign");

function sources(dir = REDESIGN): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    if (!/\.tsx?$/.test(entry.name) || /\.test\.tsx?$/.test(entry.name)) {
      return [];
    }
    return [path];
  });
}

const FILES = sources().map((path) => ({
  name: relative(REDESIGN, path),
  text: readFileSync(path, "utf8"),
}));

/**
 * Paged lists that take no page-size choice: Give points draws a greyed
 * placeholder pager (no rows to page), and the Members table passes the
 * Membership page's own pager through.
 */
const NO_SIZE_CHOICE = [
  "give-points/GivePointsPage.tsx",
  "membership/MembersTable.tsx",
];

/** Pages whose list can be filtered or searched and can come up empty. */
const FILTERED_EMPTY_PAGES = [
  "brands/BrandsListPage.tsx",
  "brands/brandPage/ProgramsSection.tsx",
  "category/CategoryPage.tsx",
  "fee-coupons/FeeCouponsPage.tsx",
  "flash-sale/FlashSalePage.tsx",
  "marketplace-shops/MarketplaceShopsPage.tsx",
  "member/MemberActivityPage.tsx",
  "member/MemberBenefitsPage.tsx",
  "member/MemberConversions.tsx",
  "member/MemberReferralsPage.tsx",
  "member/MemberWithdrawalsPage.tsx",
  "missing/MissingConversionsPage.tsx",
  "rewards/GivenRewards.tsx",
  "search-rules/SearchRulesPage.tsx",
  "tracking-links/TrackingLinksPage.tsx",
  "tracking-liveness/TrackingLivenessPage.tsx",
  "withdraw/WithdrawPage.tsx",
];

/**
 * A list that keeps the last answer on screen while the next loads
 * (`placeholderData: keepPreviousData`) must never draw its empty words from
 * that answer: it belongs to the last filters, tab or size (#5812 review r3,
 * M1). Every such file pairs `isPlaceholderData` with an emptiness check
 * (`isPlaceholderData && rows.length === 0`, either way round), so a check
 * kept only for Export or a page past the end (`!q.isPlaceholderData && ...`)
 * does not count. A data hook's check lives in the page that draws its list.
 */
const PLACEHOLDER_EMPTY_CHECK =
  /(?<![!\w.])[\w.]*isPlaceholderData\s*&&\s*[\w.?]+\s*===\s*0|[\w.?)]+\s*===\s*0\s*&&\s*[\w.]*isPlaceholderData/;
const PLACEHOLDER_CHECKED_IN: Record<string, string> = {
  "withdraw/useWithdrawData.ts": "withdraw/WithdrawPage.tsx",
  "referral-program/useReferralProgramData.ts":
    "referral-program/ReferralsTable.tsx",
};

/** Reads that keep the last answer and draw no "nothing here yet" words. */
const PLACEHOLDER_NO_EMPTY_WORDS = [
  // Search pickers inside an editor: the no-match line names the search typed.
  "flash-sale/FlashSaleEditor.tsx",
  "landing-rails/LandingRailsEditor.tsx",
  "top-brands/TopBrandsAddPanel.tsx",
  // Edit quest's brand picker: a select whose options stay while the next
  // search loads ("Searching…"); it draws no empty words.
  "edit-quest/EditQuestTasks.tsx",
  // The inbox's counts, not a list.
  "customer-inbox/useInboxData.ts",
  // One list with no filter: every page of it reads the same total.
  "created-conversions/CreatedConversionsPage.tsx",
];

describe("tabs, pagers and empty states (#5707 item 22)", () => {
  it("checks isPlaceholderData wherever a list keeps the last answer while the next loads (#5812 review r3, M1)", () => {
    const strays = FILES.filter(
      (file) =>
        /placeholderData:\s*keepPreviousData/.test(file.text) &&
        !PLACEHOLDER_NO_EMPTY_WORDS.includes(file.name),
    )
      .filter((file) => {
        const drawer = PLACEHOLDER_CHECKED_IN[file.name] ?? file.name;
        const drawn = FILES.find((candidate) => candidate.name === drawer);
        return !drawn || !PLACEHOLDER_EMPTY_CHECK.test(drawn.text);
      })
      .map((file) => file.name);
    expect(strays).toEqual([]);
  });

  it("draws the underline tab look in the kit Tabs only", () => {
    const strays = FILES.filter(
      (file) => file.name !== "ui/Tabs.tsx" && file.text.includes("-mb-px"),
    ).map((file) => file.name);
    expect(strays).toEqual([]);
  });

  it("gives every paged list a page-size choice", () => {
    const strays = FILES.filter(
      (file) =>
        /\bpager(=\{|:)/.test(file.text) &&
        !file.text.includes("onPageSizeChange") &&
        !NO_SIZE_CHOICE.includes(file.name) &&
        !file.name.startsWith("ui/"),
    ).map((file) => file.name);
    expect(strays).toEqual([]);
  });

  it("starts every paged list at the kit's default and offers the kit's sizes", () => {
    const strays = FILES.filter(
      (file) =>
        file.name !== "ui/Pager.tsx" &&
        /\b(?:[A-Z_]*PAGE_SIZE|PAGE_SIZES)\s*(?::[^=]+)?=\s*(?:\d|\[)/.test(
          file.text,
        ),
    ).map((file) => file.name);
    expect(strays).toEqual([]);
  });

  /**
   * #5812 review round 1, M1: eight lists kept `useState(10)` for their page
   * size, which the constant check above cannot see. Any page-size state
   * (`pageSize`, `resultsPageSize`, ...) starts at DEFAULT_PAGE_SIZE, and a
   * pager is never handed a literal size.
   */
  it("starts every page-size state at DEFAULT_PAGE_SIZE, never a number", () => {
    const strays = FILES.filter((file) => !file.name.startsWith("ui/")).flatMap(
      (file) => {
        const states = [
          ...file.text.matchAll(
            /\[\s*(\w*[pP]ageSize)\s*,\s*set\w*\s*\]\s*=\s*useState(?:<[^>]+>)?\(\s*([^)]*)\)/g,
          ),
        ]
          .filter((match) => match[2].trim() !== "DEFAULT_PAGE_SIZE")
          .map((match) => `${file.name}: ${match[1]} = ${match[2].trim()}`);
        const literals = [
          ...file.text.matchAll(/\bpageSize(?::|=\{)\s*\d+/g),
        ].map((match) => `${file.name}: ${match[0]}`);
        return [...states, ...literals];
      },
    );
    expect(strays).toEqual([]);
  });

  it("offers Clear filters in every filtered empty list", () => {
    const missing = FILTERED_EMPTY_PAGES.filter((name) => {
      const file = FILES.find((candidate) => candidate.name === name);
      return !file || !/onClearFilters|Clear filters/.test(file.text);
    });
    expect(missing).toEqual([]);
  });
});
