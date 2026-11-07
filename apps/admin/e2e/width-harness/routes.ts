import type { AdminDesignMixPiece } from "../../src/config/adminDesignMix";

/**
 * The button that opens a page's side panel: the first button in the page area
 * whose accessible name matches, inside a table when `inTable` is set.
 */
export type PanelOpener = { name: RegExp; inTable?: true };

export type HarnessRoute = {
  /** The page's route in `src/app`, route groups dropped. */
  route: string;
  /** The URL the harness opens: the route with mock ids, and its tab. */
  url: string;
  /** The design-mix pieces this URL draws. */
  pieces: readonly AdminDesignMixPiece[];
  /** Opens the page's DetailPanel on the mock data, when the page has one. */
  panel?: PanelOpener;
  /** Drawn for a signed-out visitor (the sign-in pages). */
  signedOut?: true;
  /** Drawn outside the admin frame (sign-in and full-width error pages). */
  outsideFrame?: true;
};

/**
 * Every built admin redesign route, in menu order (redesign/frame/frameNav.ts),
 * then the pages the menu does not list. Ids are the mock's (src/app/api/mock).
 * `adminDesignMix.harnessRoutes.test.ts` fails when a page starts or stops
 * switching on the design mix without a matching change here.
 *
 * A few pages draw a side panel in code but list no opener: their mock data
 * offers no way in (Rank prizes and Winners on an ended quest, GoGoPass), the
 * mock has no endpoint for the page (a brand page draws its error state), or
 * the panel is open on load (Link a program on `/brands/parent/[id]`, measured
 * with the page).
 */
export const WIDTH_HARNESS_ROUTES: readonly HarnessRoute[] = [
  // Home
  { route: "/dashboard", url: "/dashboard", pieces: ["dashboard"] },
  {
    route: "/executive",
    url: "/executive",
    pieces: ["executive-overview"],
  },
  {
    route: "/activity",
    url: "/activity",
    pieces: ["platform-activity"],
    panel: { name: /^Open / },
  },
  // Inbox
  {
    route: "/customer-inbox",
    url: "/customer-inbox",
    pieces: ["customer-inbox"],
  },
  // Money
  {
    route: "/withdraw",
    url: "/withdraw",
    pieces: ["withdraw"],
    panel: { name: /^Review request from / },
  },
  {
    route: "/referral-payouts",
    url: "/referral-payouts",
    pieces: ["referral-payouts"],
    panel: { name: /^View bonus for conversion / },
  },
  { route: "/reward", url: "/reward", pieces: ["rewards"] },
  {
    route: "/users/mycashback/contested",
    url: "/users/mycashback/contested",
    pieces: ["contested"],
  },
  {
    route: "/transactions",
    url: "/transactions",
    pieces: ["transactions"],
    panel: { name: /^View transaction / },
  },
  { route: "/fee", url: "/fee", pieces: ["fee"] },
  // Conversions
  {
    route: "/conversion/held",
    url: "/conversion/held",
    pieces: ["held"],
    panel: { name: /^Review held conversion / },
  },
  {
    route: "/missing-orders",
    url: "/missing-orders",
    pieces: ["missing"],
    panel: { name: /^Review claim for order / },
  },
  {
    route: "/conversion/untagged",
    url: "/conversion/untagged",
    pieces: ["untagged"],
  },
  {
    route: "/conversion/rejection-notes",
    url: "/conversion/rejection-notes",
    pieces: ["rejection-notes"],
  },
  {
    route: "/conversion",
    url: "/conversion",
    pieces: ["conversions"],
    panel: { name: /^View conversion / },
  },
  {
    route: "/conversion",
    url: "/conversion?tab=created",
    pieces: ["created-conversions"],
  },
  {
    route: "/conversion/refresh",
    url: "/conversion/refresh",
    pieces: ["refresh"],
  },
  { route: "/ops-search", url: "/ops-search", pieces: ["linked-records"] },
  // Members
  {
    route: "/users/mycashback",
    url: "/users/mycashback",
    pieces: ["mycashback-users"],
    panel: { name: /^View MyCashback account of / },
  },
  {
    route: "/credit-score",
    url: "/credit-score",
    pieces: ["credit-score"],
    panel: { name: /^View /, inTable: true },
  },
  {
    route: "/membership",
    url: "/membership",
    pieces: ["membership"],
    panel: { name: /^View /, inTable: true },
  },
  {
    route: "/subscription",
    url: "/subscription",
    pieces: ["subscription"],
    panel: { name: /^View /, inTable: true },
  },
  { route: "/gogopass", url: "/gogopass", pieces: ["gogopass"] },
  {
    route: "/product-access",
    url: "/product-access",
    pieces: ["product-access"],
  },
  // Brands
  { route: "/brands", url: "/brands", pieces: ["brands"] },
  {
    route: "/brands/create-brand",
    url: "/brands/create-brand",
    pieces: ["create-brand"],
  },
  {
    route: "/brands/grouping",
    url: "/brands/grouping",
    pieces: ["create-brand"],
  },
  {
    route: "/brands/parents",
    url: "/brands/parents",
    pieces: ["no-offer-brands"],
  },
  {
    route: "/brands",
    url: "/brands?tab=top-brands",
    pieces: ["top-brands"],
    panel: { name: /^Add a brand$/ },
  },
  {
    route: "/brands",
    url: "/brands?tab=landing-rails",
    pieces: ["landing-rails"],
    panel: { name: /^Add a rail$/ },
  },
  {
    route: "/category",
    url: "/category",
    pieces: ["category"],
    panel: { name: /^Add a category$/ },
  },
  {
    route: "/search-config",
    url: "/search-config",
    pieces: ["search-rules"],
    panel: { name: /^Add a rule$/ },
  },
  // Partners
  {
    route: "/brands",
    url: "/brands?tab=commission",
    pieces: ["commission"],
  },
  {
    route: "/brands/programme-rules",
    url: "/brands/programme-rules",
    pieces: ["program-rules"],
  },
  { route: "/brands", url: "/brands?tab=policy", pieces: ["terms"] },
  {
    route: "/shops",
    url: "/shops",
    pieces: ["marketplace-shops"],
    panel: { name: /^Edit /, inTable: true },
  },
  {
    route: "/brands",
    url: "/brands?tab=deeplink",
    pieces: ["tracking-links"],
    panel: { name: /^View$/, inTable: true },
  },
  {
    route: "/stuck-reservations",
    url: "/stuck-reservations",
    pieces: ["stuck-links"],
  },
  {
    route: "/brands/tracking-liveness",
    url: "/brands/tracking-liveness",
    pieces: ["tracking-liveness"],
  },
  {
    route: "/brands/bulk-attach-tracking",
    url: "/brands/bulk-attach-tracking",
    pieces: ["bulk-attach"],
  },
  // Marketing
  {
    route: "/referral",
    url: "/referral",
    pieces: ["referral-program"],
    panel: { name: /^View referral of / },
  },
  {
    route: "/referral-programme",
    url: "/referral-programme",
    pieces: ["referral-offer"],
  },
  {
    route: "/invite-funnel",
    url: "/invite-funnel",
    pieces: ["invite-funnel"],
    panel: { name: /^Search an invite code$/ },
  },
  {
    route: "/invite-claims",
    url: "/invite-claims",
    pieces: ["invite-claims"],
    panel: { name: /^Review claim from / },
  },
  {
    route: "/coupon",
    url: "/coupon",
    pieces: ["coupons"],
    panel: { name: /^View /, inTable: true },
  },
  {
    route: "/coupon/withdraw-fee",
    url: "/coupon/withdraw-fee",
    pieces: ["fee-coupons"],
    panel: { name: /^Edit$/, inTable: true },
  },
  {
    route: "/notifications",
    url: "/notifications",
    pieces: ["campaigns"],
    panel: { name: /^New campaign$/ },
  },
  {
    route: "/banner/flash-sale",
    url: "/banner/flash-sale",
    pieces: ["flash-sale"],
    panel: { name: /^New flash sale$/ },
  },
  {
    route: "/banner",
    url: "/banner",
    pieces: ["home-banner"],
    panel: { name: /^Edit Top carousel slide / },
  },
  {
    route: "/banner/all-brand-page",
    url: "/banner/all-brand-page",
    pieces: ["page-banners"],
    panel: { name: /^Edit$/, inTable: true },
  },
  {
    route: "/banner/modal-popups",
    url: "/banner/modal-popups",
    pieces: ["popups"],
    panel: { name: /^Add a pop-up$/ },
  },
  {
    route: "/banner/popup-history",
    url: "/banner/popup-history",
    pieces: ["popup-status"],
  },
  {
    route: "/banner/floating-widget",
    url: "/banner/floating-widget",
    pieces: ["floating-widget"],
    panel: { name: /^Add a bubble$/ },
  },
  // Quest
  { route: "/quest/home", url: "/quest/home", pieces: ["quest-home"] },
  { route: "/quest", url: "/quest", pieces: ["quest-list"] },
  { route: "/quest/create", url: "/quest/create", pieces: ["create-quest"] },
  {
    route: "/quest/tasks",
    url: "/quest/tasks",
    pieces: ["quest-tasks"],
    panel: { name: /\d+ points/ },
  },
  {
    route: "/quest/winners",
    url: "/quest/winners",
    pieces: ["quest-winners"],
  },
  {
    route: "/quest/rank-prizes",
    url: "/quest/rank-prizes",
    pieces: ["rank-prizes"],
  },
  { route: "/points", url: "/points", pieces: ["give-points"] },
  {
    route: "/sponsors",
    url: "/sponsors",
    pieces: ["sponsors"],
    panel: { name: /^Add a campaign$/ },
  },
  // Store
  { route: "/catalog", url: "/catalog", pieces: ["store-overview"] },
  {
    route: "/catalog/banners",
    url: "/catalog/banners",
    pieces: ["store-banners"],
    panel: { name: /^Edit /, inTable: true },
  },
  {
    route: "/catalog/shops",
    url: "/catalog/shops",
    pieces: ["store-shops"],
    panel: { name: /^Edit /, inTable: true },
  },
  {
    route: "/catalog/products",
    url: "/catalog/products",
    pieces: ["store-products"],
  },
  {
    route: "/catalog/inventory",
    url: "/catalog/inventory",
    pieces: ["store-inventory"],
  },
  {
    route: "/catalog/orders",
    url: "/catalog/orders",
    pieces: ["store-orders"],
    panel: { name: /^Open /, inTable: true },
  },
  // Settings
  {
    route: "/markets",
    url: "/markets",
    pieces: ["markets"],
    panel: { name: /^Add a country$/ },
  },
  {
    route: "/auth-providers",
    url: "/auth-providers",
    pieces: ["sign-in-options"],
  },
  {
    route: "/legal",
    url: "/legal",
    pieces: ["legal"],
    panel: { name: /^Open$/, inTable: true },
  },
  {
    route: "/feature-status",
    url: "/feature-status",
    pieces: ["feature-status"],
  },
  { route: "/partners", url: "/partners", pieces: ["partner-apps"] },
  {
    route: "/admin-users",
    url: "/admin-users",
    pieces: ["admin-users"],
    panel: { name: /^Invite an admin$/ },
  },
  {
    route: "/roles",
    url: "/roles",
    pieces: ["roles"],
    panel: { name: /^Editor$/, inTable: true },
  },
  {
    route: "/notifications",
    url: "/notifications?tab=ops",
    pieces: ["alert-routing"],
  },
  {
    route: "/notifications",
    url: "/notifications?tab=catalog",
    pieces: ["transactional-emails"],
    panel: { name: /^Payout details needed/ },
  },
  {
    route: "/support",
    url: "/support",
    pieces: ["admin-guide"],
    panel: { name: /^Review a held conversion/ },
  },
  // Pages the menu does not list: records opened from a list, the account
  // pages, and the error pages.
  {
    route: "/withdraw/[id]",
    url: "/withdraw/u1",
    pieces: ["member", "merge"],
  },
  {
    route: "/brands/[id]",
    url: "/brands/o1",
    pieces: ["brands"],
  },
  {
    route: "/brands/brand/[brandId]/[country]",
    url: "/brands/brand/665f0c0ffee00000000b1003/TH",
    pieces: ["brands"],
  },
  {
    route: "/brands/parent/[id]",
    url: "/brands/parent/665f0c0ffee00000000b1003",
    pieces: ["no-offer-brands"],
  },
  {
    route: "/brands/pending/[id]",
    url: "/brands/pending/o38",
    pieces: ["create-brand"],
  },
  { route: "/markets/[iso2]", url: "/markets/TH", pieces: ["markets"] },
  {
    route: "/partners/[key]",
    url: "/partners/minipay",
    pieces: ["partner-apps"],
  },
  {
    route: "/account-settings",
    url: "/account-settings",
    pieces: ["account"],
  },
  { route: "/profile", url: "/profile", pieces: ["account"] },
  { route: "/403", url: "/403", pieces: ["errors"] },
  {
    route: "/error-404",
    url: "/error-404",
    pieces: ["errors"],
    outsideFrame: true,
  },
  {
    route: "(not-found)",
    url: "/no-such-admin-page",
    pieces: ["errors"],
  },
  // Signed out
  {
    route: "/signin",
    url: "/signin",
    pieces: ["auth"],
    signedOut: true,
    outsideFrame: true,
  },
  {
    route: "/forgot-password",
    url: "/forgot-password",
    pieces: ["auth"],
    signedOut: true,
    outsideFrame: true,
  },
  {
    route: "/reset-password",
    url: "/reset-password",
    pieces: ["auth"],
    signedOut: true,
    outsideFrame: true,
  },
  {
    route: "/accept-invite",
    url: "/accept-invite",
    pieces: ["auth"],
    signedOut: true,
    outsideFrame: true,
  },
];
