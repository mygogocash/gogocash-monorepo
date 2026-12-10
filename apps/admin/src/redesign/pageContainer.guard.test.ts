/**
 * #5707 S14: every redesign page takes its width from the one kit container
 * (`ui/PageContainer`), never from a maximum width of its own. A page that
 * wraps itself in `mx-auto w-full max-w-[1040px]` stops short on a wide
 * window and leaves empty space on the right.
 *
 * A "page wrapper" cap is any maximum of 840px or more, however it is written:
 * `max-w-[1040px]`, `max-w-[65rem]`, a named size from `max-w-3xl` up,
 * `max-w-screen-*`, or a width token (`max-w-(--...)`). Dialogs top out at
 * 760px, and the narrower caps are for a paragraph, a field or a picture. The
 * frame's main panel may not cap its content either, and a PageContainer's
 * own `className` never carries a width (review round 1, L5).
 *
 * Which pages are wide and which are reading is pinned file by file below
 * (review round 1, L4): a page that changes width, or drops its container,
 * shows up here.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { frameContentShell } from "./frame/frameNav";
import type { PageWidth } from "./ui/PageContainer";

const REDESIGN = __dirname;
const MAX_W = /max-w-(\[[^\]\s]+\]|\([^)\s]+\)|[\w-]+)/g;
const MIN_PAGE_CAP = 840;
const REM_PX = 16;
/** Tailwind's named container sizes that are page wide (3xl is 768px). */
const NAMED_PAGE_SIZES = new Set(["3xl", "4xl", "5xl", "6xl", "7xl"]);
const KIT = "ui/PageContainer.tsx";

/**
 * Every PageContainer, file by file, in source order (#5707 review round 1).
 * `reading` is for a page that is a form and nothing else: create, edit,
 * settings and account. Every page with a list, a table, a queue or a report
 * is `wide`, as the founder asked ("every admin page"). A new page adds its
 * line here.
 */
const PAGE_WIDTHS: Readonly<Record<string, readonly PageWidth[]>> = {
  "account/AccountSettingsPage.tsx": ["reading"],
  "account/ProfilePage.tsx": ["reading"],
  "add-conversion/AddConversionPage.tsx": ["wide"],
  "admin-guide/AdminGuidePage.tsx": ["wide"],
  "alert-routing/AlertRoutingPage.tsx": ["wide"],
  "bulk-attach/BulkAttachPage.tsx": ["wide"],
  "commission/CommissionPage.tsx": ["wide"],
  "coupon-insight/CouponInsightPage.tsx": ["wide"],
  "create-brand/CreateBrandPage.tsx": ["reading"],
  "create-quest/CreateQuestPage.tsx": ["reading"],
  "edit-quest/EditQuestPage.tsx": ["reading"],
  "created-conversions/CreatedConversionsPage.tsx": ["wide"],
  "dashboard/PlatformDashboard.tsx": ["wide"],
  "deletion-requests/DeletionRequestsPage.tsx": ["wide"],
  "executive-overview/ExecutiveOverview.tsx": ["wide"],
  "feature-status/FeatureStatusPage.tsx": ["wide"],
  "fee/FeeStructurePage.tsx": ["wide"],
  "flash-sale/FlashSalePage.tsx": ["wide"],
  "give-points/GivePointsPage.tsx": ["wide"],
  "home-banner/HomeBannerPage.tsx": ["wide"],
  "legal/LegalPage.tsx": ["wide"],
  "marketplace-shops/MarketplaceShopsPage.tsx": ["wide"],
  "member/MemberActivityPage.tsx": ["wide"],
  "member/MemberBenefitsPage.tsx": ["wide"],
  "member/MemberDeletePage.tsx": ["reading"],
  "member/MemberLoginPage.tsx": ["wide"],
  "member/MemberMessagesPage.tsx": ["wide"],
  "member/MemberProfileEditPage.tsx": ["reading"],
  "member/MemberProfilePage.tsx": ["wide"],
  "member/MemberReferralsPage.tsx": ["wide"],
  "member/MemberWalletPage.tsx": ["wide"],
  "member/MemberWithdrawalsPage.tsx": ["wide"],
  "partner-apps/PartnerAppPage.tsx": ["wide", "wide", "wide"],
  "partner-apps/PartnerAppsPage.tsx": ["wide"],
  "popup-status/PopupStatusPage.tsx": ["wide"],
  "popups/PopupsPage.tsx": ["wide"],
  "product-access/ProductAccessPage.tsx": ["wide"],
  "program-rules/ProgramRulesPage.tsx": ["wide"],
  "quest-home/QuestHomePage.tsx": ["wide"],
  "quest-list/QuestListPage.tsx": ["wide"],
  "referral-offer/ReferralOfferPage.tsx": ["wide"],
  "refresh/RefreshFromPartnerPage.tsx": ["wide"],
  "rejection-notes/RejectionNotesPage.tsx": ["wide", "wide"],
  "rewards/RewardsPage.tsx": ["wide"],
  "search-rules/SearchRulesPage.tsx": ["wide"],
  "section-overview/InboxOverviewPage.tsx": ["wide"],
  "section-overview/MoneyOverviewPage.tsx": ["wide"],
  "shop-orders-watch/ShopOrdersWatchPage.tsx": ["wide", "wide"],
  "sign-in-options/SignInOptionsPage.tsx": ["reading"],
  "store-inventory/InventoryPage.tsx": ["wide"],
  "store-overview/StoreOverviewPage.tsx": ["wide"],
  "store-products/StoreProductEditor.tsx": ["reading"],
  "store-products/StoreProductsPage.tsx": ["wide"],
  "stuck-links/StuckLinksPage.tsx": ["wide"],
  "terms/TermsPage.tsx": ["wide"],
  "test-orders/TestOrdersPage.tsx": ["wide", "wide"],
  "top-brands/TopBrandsPage.tsx": ["wide"],
  "tracking-liveness/TrackingLivenessPage.tsx": ["wide"],
  "transactional-emails/TransactionalEmailsPage.tsx": ["wide"],
  "untagged/UntaggedOrdersPage.tsx": ["wide", "wide"],
};

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

/** Whether one `max-w-` value is page sized (840px or more, or a token). */
function isPageCap(value: string): boolean {
  const arbitrary = /^\[(\d+(?:\.\d+)?)(px|rem|em)\]$/.exec(value);
  if (arbitrary) {
    const size = Number(arbitrary[1]);
    return (arbitrary[2] === "px" ? size : size * REM_PX) >= MIN_PAGE_CAP;
  }
  if (value.startsWith("(--") || value.startsWith("[var(")) return true;
  if (/^screen(?:-|$)/.test(value)) return true;
  return NAMED_PAGE_SIZES.has(value);
}

/** Each page-sized maximum width in the text. */
function pageCaps(text: string): string[] {
  return [...text.matchAll(MAX_W)]
    .filter((match) => isPageCap(match[1]))
    .map((match) => match[0]);
}

/** Each `<PageContainer ...>` opening tag's attributes, in source order. */
function containers(text: string): string[] {
  return [...text.matchAll(/<PageContainer\b([^>]*)>/g)].map((m) => m[1]);
}

/** The width a container names, or its raw attribute when it is not a word. */
function widthOf(attributes: string): string {
  return (
    /\bwidth="(wide|reading)"/.exec(attributes)?.[1] ??
    /\bwidth=(\S+)/.exec(attributes)?.[1] ??
    "(none)"
  );
}

describe("page container pin (#5707 S14)", () => {
  it("finds a page wrapper's cap and lets a small one through", () => {
    expect(
      pageCaps('<div className="mx-auto flex w-full max-w-[1040px]">'),
    ).toEqual(["max-w-[1040px]"]);
    expect(pageCaps('className="max-w-[1100px]"')).toHaveLength(1);
    expect(pageCaps('className="max-w-[760px]"')).toEqual([]);
    expect(pageCaps('className="max-w-[420px]"')).toEqual([]);
  });

  it("finds a page cap however it is written, and lets the small ones through (L5)", () => {
    for (const cap of [
      "max-w-5xl",
      "max-w-3xl",
      "max-w-7xl",
      "max-w-screen-lg",
      "max-w-screen-2xl",
      "max-w-[65rem]",
      "max-w-[52.5rem]",
      "max-w-(--content-max)",
      "max-w-[var(--content-max)]",
    ]) {
      expect(pageCaps(`className="mx-auto ${cap} w-full"`), cap).toEqual([cap]);
    }
    for (const small of [
      "max-w-md",
      "max-w-2xl",
      "max-w-xs",
      "max-w-full",
      "max-w-none",
      "max-w-[75ch]",
      "max-w-[14rem]",
      "max-w-[52rem]",
    ]) {
      expect(pageCaps(`className="${small}"`), small).toEqual([]);
    }
  });

  it("no redesign page wraps itself in a raw page-width max-w; PageContainer owns the one 1040px cap", () => {
    const offenders: string[] = [];
    for (const file of sources(REDESIGN)) {
      const name = relative(REDESIGN, file);
      if (name === KIT) continue;
      for (const cap of pageCaps(readFileSync(file, "utf8"))) {
        offenders.push(`${name}: ${cap}`);
      }
    }
    expect(offenders).toEqual([]);
    expect(pageCaps(readFileSync(join(REDESIGN, KIT), "utf8"))).toEqual([
      "max-w-[1040px]",
    ]);
  });

  it("the frame's main panel puts no maximum width on a page", () => {
    for (const path of [
      "/dashboard",
      "/profile",
      "/withdraw",
      "/withdraw/66f1c2a9e4b07d3a1c5e8f20",
    ]) {
      expect(frameContentShell(path)).not.toMatch(/max-w-/);
    }
  });

  it("a PageContainer's own className never carries a width (L5)", () => {
    const bad: string[] = [];
    for (const file of sources(REDESIGN)) {
      for (const attributes of containers(readFileSync(file, "utf8"))) {
        const className = /\bclassName=(?:"([^"]*)"|\{`([^`]*)`\})/.exec(
          attributes,
        );
        const classes = className?.[1] ?? className?.[2] ?? "";
        if (/(?:^|\s)(?:\S*:)?max-w-/.test(classes)) {
          bad.push(`${relative(REDESIGN, file)}: ${classes}`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it("every page's width is the one pinned for it: wide for lists, tables and reports, reading only for forms (L4, M2)", () => {
    const found: Record<string, string[]> = {};
    for (const file of sources(REDESIGN)) {
      const widths = containers(readFileSync(file, "utf8")).map(widthOf);
      if (widths.length) found[relative(REDESIGN, file)] = widths;
    }
    expect(found).toEqual(PAGE_WIDTHS);
  });

  it("no reading page draws a table: a page with a DataTable is wide (M2)", () => {
    const bad = Object.entries(PAGE_WIDTHS)
      .filter(([, widths]) => widths.includes("reading"))
      .map(([file]) => file)
      .filter((file) =>
        /<DataTable\b/.test(readFileSync(join(REDESIGN, file), "utf8")),
      );
    expect(bad).toEqual([]);
  });

  it("every PageContainer names its width as a word, wide or reading", () => {
    const bad: string[] = [];
    let uses = 0;
    for (const file of sources(REDESIGN)) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(/<PageContainer\b([^>]*)>/g)) {
        uses += 1;
        if (!/\bwidth=(?:"(?:wide|reading)"|\{[^}]*\})/.test(match[1])) {
          bad.push(relative(REDESIGN, file));
        }
      }
    }
    expect(bad).toEqual([]);
    expect(uses).toBeGreaterThan(40);
  });
});
