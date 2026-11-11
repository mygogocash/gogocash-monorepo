/**
 * Editorial source for generated public agent resources.
 *
 * XML sitemap paths, RSS entries, and English copy live here so
 * `generate-web-metadata.mjs` can stamp environment-specific URLs at export
 * time. Do not commit the generated files — they follow EXPO_PUBLIC_FRONTEND_URL.
 *
 * Authoring: add a public page to XML_SITEMAP_PATHS only when it is a concrete
 * unauthenticated customer route. Add RSS rows only for verified documentation
 * or public product announcements. Keep ids and publishedAt stable.
 */

/**
 * Per-page <head> copy for the crawlable routes. The web export is a single
 * Expo SPA shell, so without this every route shipped the homepage's title,
 * description and canonical — which told Google that `/shops` IS the homepage
 * and folded all of them into one result ("Alternate page with proper canonical
 * tag"). finalize-web-routes.mjs stamps one prerendered shell per entry.
 *
 * Keys MUST equal XML_SITEMAP_PATHS exactly: a sitemap entry with no copy would
 * fall back to the shared shell and re-create the duplicate, and copy for a
 * path we do not submit would ship a page nothing links to. Pinned by
 * web-route-html.test.ts.
 *
 * Titles stay English to match the shell and the OG cards even though the apex
 * targets Thai SERPs (see app.config.js `web.lang`). Aim for <=60 characters of
 * title and 120-160 of description so neither is truncated in results.
 */
export const PUBLIC_PAGE_METADATA = Object.freeze({
  "/": {
    title: "GoGoCash \u2014 Earn Cashback on Every Spend",
    description:
      "Cashback on shopping at Shopee, Lazada, Agoda and more. Save and earn rewards in Thailand and SEA.",
  },
  "/brand": {
    title: "Cashback Brands A to Z | GoGoCash",
    description:
      "Every brand paying cashback through GoGoCash, listed alphabetically. Find a brand, check its current rate, and open a tracked link before checkout.",
  },
  "/category": {
    title: "Shop Cashback by Category | GoGoCash",
    description:
      "Fashion, electronics, travel, beauty and groceries. Browse cashback rates by category to find the best rate before you shop in Thailand and SEA.",
  },
  "/shops": {
    title: "Cashback Shops \u2014 Shopee, Lazada, Agoda | GoGoCash",
    description:
      "Browse every shop paying cashback through GoGoCash. Compare current rates across Shopee, Lazada, Agoda and hundreds more before you buy.",
  },
  "/discover": {
    title: "Discover Today's Cashback Deals | GoGoCash",
    description:
      "Today's highest cashback rates, new partner shops and limited-time boosts, updated as offers change. Find a deal worth shopping before it ends.",
  },
  "/quest": {
    title: "Quests and Rewards | GoGoCash",
    description:
      "Complete quests to earn bonus rewards on top of your cashback. See what is open now, what it pays, and how close you are to finishing each one.",
  },
  "/golink": {
    title: "GoGoLink \u2014 Cashback on Any Shop Link | GoGoCash",
    description:
      "Paste a product link and GoGoLink turns it into a tracked link that earns cashback. Works for shops you find anywhere, not just from our catalog.",
  },
  "/legal": {
    title: "Legal Center | GoGoCash",
    description:
      "Policies and agreements that govern GoGoCash: terms of service, privacy, cashback rules and the disclosures behind how tracked shopping works.",
  },
  "/privacy-notice": {
    title: "Privacy Notice | GoGoCash",
    description:
      "How GoGoCash collects, uses, stores and shares your personal data, the choices you have over it, and how to reach us about a privacy request.",
  },
  "/terms-of-service": {
    title: "Terms of Service | GoGoCash",
    description:
      "The terms you agree to when you use GoGoCash: account rules, how cashback is earned and paid, withdrawal conditions, and our mutual obligations.",
  },
});

/**
 * The clip a chat app that plays og:video shows in a link preview; the others
 * draw og:image. finalize-web-routes.mjs stamps it into index.html alone, the
 * file nginx answers for `/`, for the invite links members share
 * (`/?ref=<code>`, legacy `/?referral_id=<id>`) and for every route without a
 * shell of its own, `/referral` included. The sitemap routes keep the still card.
 *
 * PLACEHOLDER until Fronk picks the mascot clip style: nothing is uploaded at
 * this key yet (it answers 404), so do not ship it to production as is. To
 * ship the clip, upload a 1200x630 H.264 MP4 (Content-Type video/mp4) to the
 * media bucket (Cloudflare R2 behind media.gogocash.co) under a new name,
 * because chat apps cache a preview by URL, then point `url` at it.
 *
 * One clip for every visitor: never a member's name, id or referral code.
 */
export const LINK_PREVIEW_VIDEO = Object.freeze({
  url: "https://media.gogocash.co/link-preview/placeholder-mascot-1200x630.mp4",
  type: "video/mp4",
  width: 1200,
  height: 630,
});

export const XML_SITEMAP_PATHS = Object.freeze([
  "/",
  "/brand",
  "/category",
  "/shops",
  "/discover",
  "/quest",
  "/golink",
  "/legal",
  "/privacy-notice",
  "/terms-of-service",
]);

/**
 * Prefix rules for production robots.txt. Google treats these as character
 * prefixes, so `/go/` is required — `/go` would also hide `/golink`.
 * Auth and member shells stay out of the index; catalog and legal stay in.
 */
export const ROBOTS_DISALLOW_PATHS = Object.freeze([
  "/login",
  "/register",
  "/account-setup",
  "/onboarding",
  "/auth/",
  "/wallet",
  "/activity",
  "/notifications",
  "/profile",
  "/withdraw",
  "/method",
  "/billing",
  "/subscription",
  "/pricing",
  "/membership",
  "/credit-score",
  "/missing-orders",
  "/gototrack",
  "/link-mycashback",
  "/spend",
  "/favorite",
  "/referral",
  "/quest/history",
  "/faqs",
  "/age-verification",
  "/privacy-center",
  "/language",
  "/go/",
]);

export const DOCS_HREF = "https://docs.gogocash.co/";
export const HELP_CENTER_HREF = "https://lin.ee/7om5sAr";
export const SYSTEM_STATUS_HREF = "https://status.gogocash.co/";
export const BUSINESS_INQUIRIES_HREF = "mailto:info@gogocash.co";

export const PRIMARY_JOURNEY =
  "The primary journey is choose a shop, sign in, generate a tracking link, then open the tracked shop before checkout.";

export const GOLINK_ROLE =
  "GoGoLink is an additional shopping entry for pasting a merchant URL.";

export const MISSING_ORDERS_ROLE =
  "Missing Orders is a recovery flow after a shop, not a first-shop path.";

export const TERMS_DISCLOSURE =
  "Quote the shop page for current cashback terms. This file does not freeze rates, fees, or balances, and it does not promise earnings.";

export const PUBLIC_MARKDOWN_LINKS = Object.freeze([
  { path: "/", label: "Home" },
  { path: "/shops", label: "Shops" },
  { path: "/brand", label: "Brands" },
  { path: "/category", label: "Categories" },
  { path: "/discover", label: "Discover" },
  { path: "/quest", label: "Quest" },
  { path: "/golink", label: "GoGoLink (additional shopping entry)" },
  { path: "/legal", label: "Legal" },
  { path: "/privacy-notice", label: "Privacy Notice" },
  { path: "/terms-of-service", label: "Terms of Service" },
  { path: "/login", label: "Sign in" },
  { path: "/privacy-center", label: "Cookie Settings" },
]);

export const MEMBER_MARKDOWN_LINKS = Object.freeze([
  { path: "/wallet", label: "Wallet" },
  { path: "/profile", label: "Profile" },
  { path: "/missing-orders", label: "Missing Orders (recovery)" },
  { path: "/gototrack", label: "GoGoTrack" },
]);

export const AGENT_RESOURCE_LINKS = Object.freeze([
  { path: "/sitemap.md", label: "Markdown sitemap" },
  { path: "/llms.txt", label: "llms.txt" },
  { path: "/skills.md", label: "Skills" },
  { path: "/rss.xml", label: "RSS" },
  { path: "/sitemap.xml", label: "XML sitemap" },
]);

export const RSS_FEED_ENTRIES = Object.freeze([
  {
    id: "urn:gogocash:docs:agent-resources-2026-09-05",
    category: "Documentation",
    title: "Public agent resources: sitemap.md, llms.txt, skills.md, and RSS",
    summary:
      "GoGoCash now publishes curated public guidance for agents and crawlers at /sitemap.md, /llms.txt, /skills.md, and /rss.xml. These describe the live product. They do not export internal runbooks. Current cashback terms stay on each shop page.",
    destinationPath: "/llms.txt",
    publishedAt: "2026-09-05T00:00:00.000Z",
  },
]);
