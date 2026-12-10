import type { AdminDesignMixPiece } from "../../src/config/adminDesignMix";

/**
 * The button that opens a page's side panel: the first button in the page area
 * whose accessible name matches, inside a table when `inTable` is set.
 * A page whose table becomes cards below 768px (`stacked`, #5707 S12) leaves
 * `inTable` off: the opener is a card's button at 390 and a row's from 768.
 * `folder` is the `src/redesign` folder that draws the panel, so
 * `adminDesignMix.harnessRoutes.test.ts` can tell a panel no URL opens.
 */
export type PanelOpener = { name: RegExp; folder: string; inTable?: true };

export type HarnessRoute = {
  /** The page's route in `src/app`, route groups dropped. */
  route: string;
  /** The URL the harness opens: the route with mock ids, and its tab. */
  url: string;
  /**
   * The page's `h1` once it has drawn, so a typo, a redirect or an error
   * boundary is never measured under this page's name. Null only when the mock
   * draws nothing but an error (see `mockGaps`).
   */
  heading: string | null;
  /** The design-mix pieces this URL draws. */
  pieces: readonly AdminDesignMixPiece[];
  /** Opens the page's DetailPanel on the mock data, when the page has one. */
  panel?: PanelOpener;
  /**
   * The name of the page's list when it opts into the kit DataTable's stacked
   * cards (#5707 S12): below 768 px the mock's rows are cards (a list of that
   * name, no table), from 768 px they are the table. Set only where the mock
   * draws rows on load.
   */
  stacked?: string;
  /**
   * Reads the mock has no endpoint for (a panel's detail read on
   * `/transactions`), so that part of the page draws an error in place of its
   * data. The harness fails on any other failed mock read, and on a gap listed
   * here that the mock now answers; the baseline lists these pages as partly
   * measured, never as passing. In CI,
   * `adminDesignMix.harnessRoutes.test.ts` fails on a gap the mock no longer
   * answers 404, and the agent-contract sweep excuses only these reads.
   */
  mockGaps?: readonly string[];
  /** The HTTP status the page answers when it is not 2xx (the 404 page). */
  expectStatus?: 404;
  /** Drawn for a signed-out visitor (the sign-in pages). */
  signedOut?: true;
  /** Drawn outside the admin frame (sign-in and full-width error pages). */
  outsideFrame?: true;
  /**
   * After the checks: open `start`, then follow each link in turn (a soft
   * navigation), and after each one the tab title must still start with the
   * page's h1. Next writes the route's metadata title again on a soft
   * navigation that keeps the heading, which a test DOM cannot show
   * (#5705 review round 1, H1).
   */
  softNavigation?: { start: string; links: readonly RegExp[] };
};

/**
 * The design mix every harness run builds with: every piece through `all`,
 * plus the pieces a route turns on only when named (`isAdminDesignMixNamed`),
 * which `all` leaves on the classic page. `edit-quest` is named so the
 * redesigned Edit quest is measured while `all` (preview) keeps the classic
 * editor until its last step lands.
 */
export const HARNESS_DESIGN_MIX = "all,edit-quest";

/**
 * Redesign folders whose side panel no URL here opens, and why. The routes pin
 * fails when a folder starts drawing a DetailPanel without an opener or an
 * entry here.
 */
export const UNTESTED_PANELS: readonly { folder: string; why: string }[] = [
  {
    folder: "brands",
    why: "Add program sits on a brand page (Shopee's, /brands/brand/…b1001/TH), and no opener is set for it yet.",
  },
  {
    folder: "gogopass",
    why: "No button in the mock data opens a panel.",
  },
  {
    folder: "no-offer-brands",
    why: "Link a program is open on load on /brands/parent/[id], so it is measured with the page.",
  },
  {
    folder: "quest-winners",
    why: "No button in the mock data opens a panel.",
  },
  {
    folder: "rank-prizes",
    why: "The mock quest has ended, so no edit is offered.",
  },
];

/** `/withdraw/[id]?section=…`: each member section page and its heading. */
const MEMBER_SECTIONS: readonly (readonly [string, string])[] = [
  ["profile", "Profile details"],
  ["profile-edit", "Edit profile details"],
  ["benefits", "Benefits and scoring"],
  ["wallet", "Wallet and conversions"],
  ["withdrawals", "Withdrawals"],
  ["activity", "Activity"],
  ["login", "Login and tracking history"],
  ["referrals", "Referrals"],
  ["messages", "Messages"],
  ["delete", "Delete personal data"],
  ["merge", "Merge two accounts"],
];

/**
 * Every built admin redesign route, in menu order (redesign/frame/frameNav.ts),
 * then the pages the menu does not list. Ids are the mock's (src/app/api/mock).
 * `adminDesignMix.harnessRoutes.test.ts` fails when a page starts or stops
 * switching on the design mix without a matching change here, when a URL
 * opens another route than the one it names, and when a redesign panel has
 * neither an opener nor an `UNTESTED_PANELS` entry. The agent-contract sweep
 * (`src/redesign/testing/builtPages.ts`, #5708) renders this same list, so a
 * new page is added here once.
 */
export const WIDTH_HARNESS_ROUTES: readonly HarnessRoute[] = [
  // Home
  {
    route: "/dashboard",
    url: "/dashboard",
    heading: "Platform dashboard",
    pieces: ["dashboard"],
    stacked: "Top brands",
  },
  {
    route: "/executive",
    url: "/executive",
    heading: "Executive overview",
    pieces: ["executive-overview"],
    stacked: "Top brands by sales",
  },
  {
    route: "/activity",
    url: "/activity",
    heading: "Platform activity",
    pieces: ["platform-activity"],
    panel: { name: /^Open /, folder: "platform-activity" },
  },
  // Inbox
  {
    route: "/inbox",
    url: "/inbox",
    heading: "Inbox overview",
    pieces: ["section-overview"],
  },
  {
    route: "/customer-inbox",
    url: "/customer-inbox",
    heading: "Customer inbox",
    pieces: ["customer-inbox"],
  },
  // Money
  {
    route: "/money",
    url: "/money",
    heading: "Money overview",
    pieces: ["section-overview"],
  },
  {
    route: "/withdraw",
    url: "/withdraw",
    heading: "Withdraw requests",
    pieces: ["withdraw"],
    stacked: "All requests",
    panel: { name: /^Review request from /, folder: "withdraw" },
    // Withdraw > Pending, then its tabs: only the query changes, the heading
    // stays "Pending", and the tab once fell back to "Withdraw requests".
    softNavigation: {
      start: "/withdraw?view=pending&tab=review",
      links: [/^Awaiting member details/, /^To review/, /^Back to /],
    },
  },
  {
    route: "/referral-payouts",
    url: "/referral-payouts",
    heading: "Referral payouts",
    pieces: ["referral-payouts"],
    stacked: "Paid bonuses",
    panel: { name: /^View bonus for conversion /, folder: "referral-payouts" },
  },
  {
    route: "/reward",
    url: "/reward",
    heading: "Rewards and compensation",
    pieces: ["rewards"],
  },
  {
    route: "/users/mycashback/contested",
    url: "/users/mycashback/contested",
    heading: "MyCashback contested",
    pieces: ["contested"],
    stacked: "MyCashback accounts",
  },
  {
    route: "/transactions",
    url: "/transactions",
    heading: "Transactions",
    pieces: ["transactions"],
    stacked: "Transactions",
    panel: { name: /^View transaction /, folder: "transactions" },
    // The panel's detail read.
    mockGaps: ["GET /admin/transactions/665f0c0ffee0000000000c01"],
  },
  { route: "/fee", url: "/fee", heading: "Fee structure", pieces: ["fee"] },
  // Conversions
  {
    route: "/conversion/held",
    url: "/conversion/held",
    heading: "Held conversions",
    pieces: ["held"],
    stacked: "Held conversions",
    panel: { name: /^Review held conversion /, folder: "held" },
  },
  {
    route: "/missing-orders",
    url: "/missing-orders",
    heading: "Missing conversions",
    pieces: ["missing"],
    stacked: "Claims",
    panel: { name: /^Review claim for order /, folder: "missing" },
  },
  {
    route: "/conversion/unclaimed",
    url: "/conversion/unclaimed",
    heading: "Unclaimed orders",
    pieces: ["unclaimed"],
    stacked: "Unclaimed orders",
    panel: { name: /^Attach unclaimed order /, folder: "unclaimed" },
  },
  {
    route: "/conversion/shop-orders-watch",
    url: "/conversion/shop-orders-watch",
    heading: "Shop orders watch",
    pieces: ["shop-orders-watch"],
    stacked: "Runs",
  },
  {
    route: "/conversion/test-orders",
    url: "/conversion/test-orders",
    heading: "Test orders",
    pieces: ["test-orders"],
    stacked: "Test orders",
    panel: { name: /^Set result of the test order at /, folder: "test-orders" },
  },
  {
    route: "/conversion/add",
    url: "/conversion/add",
    heading: "Add conversion",
    pieces: ["add-conversion"],
  },
  {
    route: "/conversion/untagged",
    url: "/conversion/untagged",
    heading: "Untagged orders",
    pieces: ["untagged"],
  },
  {
    route: "/conversion/rejection-notes",
    url: "/conversion/rejection-notes",
    heading: "Rejection notes",
    pieces: ["rejection-notes"],
  },
  {
    route: "/conversion",
    url: "/conversion",
    heading: "Conversion lists",
    pieces: ["conversions"],
    stacked: "Conversions",
    panel: { name: /^View conversion /, folder: "conversions" },
  },
  {
    route: "/conversion",
    url: "/conversion?tab=created",
    heading: "Created conversions",
    pieces: ["created-conversions"],
    stacked: "Created conversions",
  },
  {
    route: "/conversion/refresh",
    url: "/conversion/refresh",
    heading: "Refresh from partner",
    pieces: ["refresh"],
  },
  {
    route: "/ops-search",
    url: "/ops-search",
    heading: "Find linked records",
    pieces: ["linked-records"],
  },
  // Members
  {
    // The classic list inside the frame (#5707 stopgap): one H1, no second
    // breadcrumb or tab row, ggc tokens.
    route: "/users",
    url: "/users",
    heading: "GoGoCash users",
    pieces: ["frame"],
  },
  {
    // Deletion requests (founder, 10 Dec 2026): a redesign page with no
    // classic version, so it switches only the frame around it, as `/users`.
    // Its table opts into stacked cards; `stacked` is left off because the
    // check reads the piece's folder, and this page is not a piece.
    route: "/users/deletion-requests",
    url: "/users/deletion-requests",
    heading: "Deletion requests",
    pieces: ["frame"],
  },
  {
    route: "/users/mycashback",
    url: "/users/mycashback",
    heading: "MyCashback users",
    pieces: ["mycashback-users"],
    stacked: "MyCashback users",
    panel: { name: /^View MyCashback account of /, folder: "mycashback-users" },
  },
  {
    route: "/credit-score",
    url: "/credit-score",
    heading: "Credit score",
    pieces: ["credit-score"],
    panel: { name: /^View /, folder: "credit-score" },
  },
  {
    route: "/membership",
    url: "/membership",
    heading: "Membership",
    pieces: ["membership"],
    panel: { name: /^View /, folder: "membership" },
  },
  {
    route: "/subscription",
    url: "/subscription",
    heading: "Subscription",
    pieces: ["subscription"],
    panel: { name: /^View /, folder: "subscription" },
  },
  {
    route: "/gogopass",
    url: "/gogopass",
    heading: "GoGoPass",
    pieces: ["gogopass"],
  },
  // No `stacked`: the mock draws no allowlist rows on load (#5780).
  {
    route: "/product-access",
    url: "/product-access",
    heading: "Product access",
    pieces: ["product-access"],
  },
  // Brands
  { route: "/brands", url: "/brands", heading: "Brands", pieces: ["brands"] },
  {
    route: "/brands/create-brand",
    url: "/brands/create-brand",
    heading: "Create brand",
    pieces: ["create-brand"],
  },
  {
    route: "/brands/grouping",
    url: "/brands/grouping",
    heading: "Group links into a brand",
    pieces: ["create-brand"],
  },
  {
    route: "/brands/parents",
    url: "/brands/parents",
    heading: "No-offer brands",
    pieces: ["no-offer-brands"],
  },
  {
    route: "/brands",
    url: "/brands?tab=top-brands",
    heading: "Top brands",
    pieces: ["top-brands"],
    panel: { name: /^Add a brand$/, folder: "top-brands" },
  },
  {
    route: "/brands",
    url: "/brands?tab=landing-rails",
    heading: "Landing rails",
    pieces: ["landing-rails"],
    panel: { name: /^Add a rail$/, folder: "landing-rails" },
  },
  {
    route: "/category",
    url: "/category",
    heading: "Category",
    pieces: ["category"],
    panel: { name: /^Add a category$/, folder: "category" },
  },
  {
    route: "/search-config",
    url: "/search-config",
    heading: "Search",
    pieces: ["search-rules"],
    panel: { name: /^Add a rule$/, folder: "search-rules" },
  },
  // Partners
  {
    route: "/brands",
    url: "/brands?tab=commission",
    heading: "Commission",
    pieces: ["commission"],
    stacked: "Partner networks",
  },
  {
    route: "/brands/programme-rules",
    url: "/brands/programme-rules",
    heading: "Program rules",
    pieces: ["program-rules"],
  },
  {
    route: "/brands",
    url: "/brands?tab=policy",
    heading: "Terms by category",
    pieces: ["terms"],
  },
  {
    route: "/shops",
    url: "/shops",
    heading: "Marketplace shops",
    pieces: ["marketplace-shops"],
    panel: { name: /^Edit /, folder: "marketplace-shops" },
  },
  {
    route: "/brands",
    url: "/brands?tab=deeplink",
    heading: "User tracking links",
    pieces: ["tracking-links"],
    panel: { name: /^View$/, folder: "tracking-links" },
  },
  {
    route: "/stuck-reservations",
    url: "/stuck-reservations",
    heading: "Stuck tracking links",
    pieces: ["stuck-links"],
    stacked: "Stuck tracking links",
  },
  {
    route: "/brands/tracking-liveness",
    url: "/brands/tracking-liveness",
    heading: "Tracking liveness",
    pieces: ["tracking-liveness"],
  },
  {
    route: "/brands/bulk-attach-tracking",
    url: "/brands/bulk-attach-tracking",
    heading: "Bulk attach Impact links",
    pieces: ["bulk-attach"],
  },
  // Marketing
  {
    route: "/referral",
    url: "/referral",
    heading: "Referral program",
    pieces: ["referral-program"],
    panel: { name: /^View referral of /, folder: "referral-program" },
  },
  {
    route: "/referral-programme",
    url: "/referral-programme",
    heading: "Referral offer",
    pieces: ["referral-offer"],
  },
  {
    route: "/invite-funnel",
    url: "/invite-funnel",
    heading: "Invite funnel",
    pieces: ["invite-funnel"],
    panel: { name: /^Search an invite code$/, folder: "invite-funnel" },
  },
  {
    route: "/invite-claims",
    url: "/invite-claims",
    heading: "Invite claims",
    pieces: ["invite-claims"],
    panel: { name: /^Review claim from /, folder: "invite-claims" },
  },
  {
    route: "/coupon",
    url: "/coupon",
    heading: "Coupons",
    pieces: ["coupons"],
    panel: { name: /^View /, folder: "coupons" },
  },
  {
    route: "/coupon/[couponId]/insight",
    url: "/coupon/cp1/insight",
    heading: "Coupon insight",
    pieces: ["coupon-insight"],
    stacked: "Confirmed redemptions",
  },
  {
    route: "/coupon/withdraw-fee",
    url: "/coupon/withdraw-fee",
    heading: "Withdraw fee coupons",
    pieces: ["fee-coupons"],
    panel: { name: /^Edit$/, folder: "fee-coupons" },
  },
  {
    route: "/notifications",
    url: "/notifications",
    heading: "Campaigns and email",
    pieces: ["campaigns"],
    panel: { name: /^New campaign$/, folder: "campaigns" },
  },
  {
    route: "/banner/flash-sale",
    url: "/banner/flash-sale",
    heading: "Flash sale",
    pieces: ["flash-sale"],
    panel: { name: /^New flash sale$/, folder: "flash-sale" },
  },
  {
    route: "/banner",
    url: "/banner",
    heading: "Home page banner",
    pieces: ["home-banner"],
    panel: { name: /^Edit Top carousel slide /, folder: "home-banner" },
  },
  {
    route: "/banner/all-brand-page",
    url: "/banner/all-brand-page",
    heading: "Page banners",
    pieces: ["page-banners"],
    panel: { name: /^Edit$/, folder: "page-banners", inTable: true },
  },
  {
    route: "/banner/modal-popups",
    url: "/banner/modal-popups",
    heading: "Modal pop-ups",
    pieces: ["popups"],
    panel: { name: /^Add a pop-up$/, folder: "popups" },
  },
  {
    route: "/banner/popup-history",
    url: "/banner/popup-history",
    heading: "Pop-up status",
    pieces: ["popup-status"],
  },
  {
    route: "/banner/floating-widget",
    url: "/banner/floating-widget",
    heading: "Floating widget",
    pieces: ["floating-widget"],
    panel: { name: /^Add a bubble$/, folder: "floating-widget" },
  },
  // Quest
  {
    route: "/quest/home",
    url: "/quest/home",
    heading: "Quest home",
    pieces: ["quest-home"],
  },
  {
    route: "/quest",
    url: "/quest",
    heading: "Quest list",
    pieces: ["quest-list"],
  },
  {
    route: "/quest/create",
    url: "/quest/create",
    heading: "Create quest",
    pieces: ["create-quest"],
  },
  {
    // Turned on by name only (`HARNESS_DESIGN_MIX`), not through `all`.
    route: "/quest/[questId]/edit",
    url: "/quest/q_open_2026_06/edit",
    heading: "Edit quest",
    pieces: ["edit-quest"],
  },
  {
    route: "/quest/tasks",
    url: "/quest/tasks",
    heading: "Quest tasks",
    pieces: ["quest-tasks"],
    panel: { name: /\d+ points/, folder: "quest-tasks" },
  },
  {
    route: "/quest/winners",
    url: "/quest/winners",
    heading: "Winners",
    pieces: ["quest-winners"],
  },
  {
    route: "/quest/rank-prizes",
    url: "/quest/rank-prizes",
    heading: "Rank prizes",
    pieces: ["rank-prizes"],
  },
  {
    route: "/points",
    url: "/points",
    heading: "Give points",
    pieces: ["give-points"],
  },
  {
    route: "/sponsors",
    url: "/sponsors",
    heading: "Sponsors",
    pieces: ["sponsors"],
    panel: { name: /^Add a campaign$/, folder: "sponsors" },
  },
  // Store
  {
    route: "/catalog",
    url: "/catalog",
    heading: "Store overview",
    pieces: ["store-overview"],
    stacked: "Orders to do",
  },
  {
    route: "/catalog/banners",
    url: "/catalog/banners",
    heading: "Store banners",
    pieces: ["store-banners"],
    panel: { name: /^Edit /, folder: "store-banners" },
    stacked: "Store banners",
  },
  {
    route: "/catalog/shops",
    url: "/catalog/shops",
    heading: "Shops",
    pieces: ["store-shops"],
    panel: { name: /^Edit /, folder: "store-shops" },
    stacked: "Shops",
  },
  {
    route: "/catalog/products",
    url: "/catalog/products",
    heading: "Products",
    pieces: ["store-products"],
    stacked: "Products",
  },
  {
    route: "/catalog/inventory",
    url: "/catalog/inventory",
    heading: "Inventory",
    pieces: ["store-inventory"],
    stacked: "Inventory",
  },
  {
    route: "/catalog/orders",
    url: "/catalog/orders",
    heading: "Store orders",
    pieces: ["store-orders"],
    panel: { name: /^Open /, folder: "store-orders" },
    stacked: "Store orders",
  },
  // Settings
  {
    route: "/markets",
    url: "/markets",
    heading: "Markets",
    pieces: ["markets"],
    panel: { name: /^Add a country$/, folder: "markets" },
  },
  {
    route: "/auth-providers",
    url: "/auth-providers",
    heading: "Sign-in options",
    pieces: ["sign-in-options"],
  },
  {
    route: "/legal",
    url: "/legal",
    heading: "Legal",
    pieces: ["legal"],
    panel: { name: /^Open$/, folder: "legal" },
  },
  {
    route: "/feature-status",
    url: "/feature-status",
    heading: "Feature status",
    pieces: ["feature-status"],
  },
  {
    route: "/partners",
    url: "/partners",
    heading: "Partner apps",
    pieces: ["partner-apps"],
  },
  {
    route: "/admin-users",
    url: "/admin-users",
    heading: "Admin users",
    pieces: ["admin-users"],
    // Below 768 px the harness also opens each card's "More for" menu (#5789
    // review round 1, M1).
    stacked: "Admin users",
    panel: { name: /^Invite an admin$/, folder: "admin-users" },
  },
  {
    route: "/roles",
    url: "/roles",
    heading: "Roles",
    pieces: ["roles"],
    // A built-in role's "Built in" pill sits in its card's action group and
    // must not stretch (#5707).
    stacked: "Roles",
    panel: { name: /^Editor$/, folder: "roles" },
  },
  {
    route: "/notifications",
    url: "/notifications?tab=ops",
    heading: "Alert routing",
    pieces: ["alert-routing"],
    stacked: "Alerts",
  },
  {
    route: "/notifications",
    url: "/notifications?tab=catalog",
    heading: "Transactional emails",
    pieces: ["transactional-emails"],
    panel: { name: /^Payout details needed/, folder: "transactional-emails" },
    stacked: "Last 30 days",
  },
  {
    route: "/support",
    url: "/support",
    heading: "Admin guide",
    pieces: ["admin-guide"],
    panel: { name: /^Review a held conversion/, folder: "admin-guide" },
  },
  // Pages the menu does not list: records opened from a list, the account
  // pages, and the error pages.
  {
    route: "/withdraw/[id]",
    url: "/withdraw/u1",
    heading: "Alice Smith",
    pieces: ["member"],
  },
  // The member's section pages: each is its own page, opened from a hub card.
  ...MEMBER_SECTIONS.map(([section, heading]): HarnessRoute => ({
    route: "/withdraw/[id]",
    url: `/withdraw/u1?section=${section}`,
    heading,
    // `merge` is its own design-mix piece, drawn only at this section.
    pieces: section === "merge" ? ["merge"] : ["member"],
    ...(section === "withdrawals"
      ? {
          panel: {
            name: /^(Update|View)$/,
            folder: "member",
          },
        }
      : {}),
    // #5723 slice 2.4: the mock's u1 has messages, drawn on load.
    ...(section === "messages" ? { stacked: "Message log" } : {}),
  })),
  {
    route: "/brands/[id]",
    url: "/brands/o1",
    heading: "Banana IT (TH)",
    pieces: ["brands"],
  },
  {
    route: "/brands/brand/[brandId]/[country]",
    // Shopee, whose brand page the mock serves (mockBrandProgramOrder.ts).
    url: "/brands/brand/665f0c0ffee00000000b1001/TH",
    heading: "Shopee",
    pieces: ["brands"],
  },
  {
    route: "/brands/parent/[id]",
    // Aisle, a brand with no program yet (mockAdminV2BrandsMarketing.ts), so
    // its Link a program step is open on load.
    url: "/brands/parent/665f0c0ffee00000000b1007",
    heading: "No-offer brands",
    pieces: ["no-offer-brands"],
  },
  {
    route: "/brands/pending/[id]",
    url: "/brands/pending/o38",
    heading: "AirAsia Travel - CPS #38",
    pieces: ["create-brand"],
  },
  {
    route: "/markets/[iso2]",
    url: "/markets/TH",
    heading: "🇹🇭 Thailand",
    pieces: ["markets"],
  },
  {
    route: "/partners/[key]",
    url: "/partners/minipay",
    heading: "MiniPay",
    pieces: ["partner-apps"],
  },
  {
    route: "/account-settings",
    url: "/account-settings",
    heading: "Account settings",
    pieces: ["account"],
  },
  {
    route: "/profile",
    url: "/profile",
    heading: "Profile",
    pieces: ["account"],
  },
  { route: "/403", url: "/403", heading: "Access denied", pieces: ["errors"] },
  {
    route: "/error-404",
    url: "/error-404",
    heading: "Page not found",
    pieces: ["errors"],
    outsideFrame: true,
  },
  {
    route: "(not-found)",
    url: "/no-such-admin-page",
    heading: "Page not found",
    pieces: ["errors"],
    expectStatus: 404,
  },
  // Signed out
  {
    route: "/signin",
    url: "/signin",
    heading: "Sign in",
    pieces: ["auth"],
    signedOut: true,
    outsideFrame: true,
  },
  {
    route: "/forgot-password",
    url: "/forgot-password",
    heading: "Forgot password",
    pieces: ["auth"],
    signedOut: true,
    outsideFrame: true,
  },
  {
    route: "/reset-password",
    url: "/reset-password",
    heading: "Reset password",
    pieces: ["auth"],
    signedOut: true,
    outsideFrame: true,
  },
  {
    route: "/accept-invite",
    url: "/accept-invite",
    heading: "Accept invite",
    pieces: ["auth"],
    signedOut: true,
    outsideFrame: true,
  },
  {
    route: "/request-access",
    url: "/request-access",
    heading: "Request admin access",
    pieces: [],
    signedOut: true,
    outsideFrame: true,
  },
];
