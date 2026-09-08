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

export const XML_SITEMAP_PATHS = Object.freeze([
  "/",
  "/brand",
  "/category",
  "/shops",
  "/discover",
  "/quest",
  "/golink",
  "/compare",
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
  "/auth/",
  "/wallet",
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
  { path: "/compare", label: "Compare" },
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
