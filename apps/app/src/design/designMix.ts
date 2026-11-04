import { isGoGoTrackEnabled } from "@mobile/config/featureFlags";

/**
 * Design mix (the style-guide design, #3409).
 *
 * The old (legacy) design is the base and the new (v2) design is borrowed
 * piece by piece. `EXPO_PUBLIC_DESIGN_MIX` lists those pieces ("all", or a
 * comma list). Owner, 2026-10-23: the new design is the default for every
 * build and update, so unset or empty turns every piece ON. `none` is the
 * only way back to the old design, and it wins over anything listed with it.
 * Until 2026-10-23 unset meant off, which is how store builds 1.0.11 (47) and
 * (125) shipped the old design while production web showed the new one.
 */

export const DESIGN_MIX_PIECES = [
  "homeServiceGrid",
  "homeSearchBar",
  "homeQuestBadge",
  "homeDailyRewards",
  "homeFlashSale",
  "homeMoreFeed",
  "homeFloatingWidget",
  "shopPage",
  "goLink",
  "supportChat",
  "updatesHub",
  "thaiSystemFont",
  "followPhoneTheme",
  "phoneDock",
  "homeSectionRhythm",
  "homeSoonTags",
  "homeBannerCover",
  "dockLabelsBank",
  "homeBankType",
  "iosTextWeights",
  "appTextRules",
  "homeIconsB",
  "homeBankHeader",
  "homeFavoriteShops",
  "homePromotionsBelow",
  // The design guide (owner approved the guide + 7 picks, 2026-10-08): the 13 drawn pages.
  "guideWallet",
  "guideProfile",
  "guideQuest",
  "guideBrand",
  "guideHome",
  "guideDock",
  // Page by page from the guide (owner, 2026-10-09): Sign in, design B.
  "guideSignIn",
  // The new-member page after sign-up, design A (owner, 2026-10-09).
  "guideNewMember",
  // The page a reset email's button opens, design A (owner, 2026-10-09).
  "guideResetLink",
  // Add payout method, design B: choose the kind, then fill it (owner, 2026-10-09).
  "guideMethod",
  // Age check, design B: a birth-date box that opens a day / month / year wheel (owner, 2026-10-09).
  "guideAge",
  // All shops, design C: three small logo tiles a row; sort opens a sheet (owner, 2026-10-10).
  // Shops only since 2026-10-11: every Xtra shop from the server, no shop-type button,
  // Xtra tag top-left and the marketplace above the shop name.
  "guideShops",
  // Explore Brands: the All shops page, no shop type, today's five sorts (owner approved the layout, 2026-10-10).
  "guideBrands",
  // Categories, design B: one row per category with its shop count and logos, grey icons (owner, 2026-10-10).
  "guideCategories",
  // One category's page, design A: the All shops page opened on the category (owner, 2026-10-10).
  "guideCategoryPage",
  // Search: design C before typing (category grid), design A after (plain result rows) (owner, 2026-10-11).
  "guideSearch",
  // Discover, layout 1: the All shops frame without the % chips over two sample product cards a row (owner, 2026-10-11).
  "guideDiscover",
  // Invite friends, from the owner's own draft: green band into a white sheet, two tabs, the
  // reward card's button opens a QR pop-up, four rows open pop-ups (owner, 2026-10-14).
  "guideInvite",
  // รายการโปรด, layout A: brands / shops / products tabs over each kind's own card (owner, 2026-10-11).
  "guideSaved",
  // All services, layout A: Home's own tiles grouped, Edit picks and orders Home's seven (owner, 2026-10-12).
  "guideServices",
  // FAQs, design A: a search box and topic buttons over plain question rows whose answers
  // open underneath; the chat card and four rows to other pages below (owner, 2026-10-15).
  "guideFaqs",
  // Withdraw, design B: fill → check sheet → request sent; the account a normal dropdown above
  // the coupon code; MyCashback added automatically, no switch (owner, 2026-10-14).
  "guideWithdraw",
  // Payout methods, design C: saved methods split into Bank account and PromptPay, the default
  // tagged, a tap opens today's edit page (owner, 2026-10-14).
  "guideMethodList",
  // Missing orders, the whole page: one rules frame, tabs without a count, photos 3 to a row,
  // the check pop-up, claim sent with C-dot steps, Wallet-style claim rows and their details
  // pop-up (owner, 2026-10-14/15).
  "guideMissing",
  // Personal Information, design H: the Home band over a white sheet with the photo on its edge
  // (plus to add, pencil to change), three cards that open in place, sign-in switches, change
  // password in two steps; email and phone change hidden until #3518 / #3519 (owner, 2026-10-16).
  "guideProfileInfo",
  // My Rating Score, look B: the score frame holds the distance line (no big button); tabs —
  // levels as medals on a step line, earn rows with their own green buttons and grey done rows,
  // perks grouped by level; Platinum a gradient (owner, 2026-10-16).
  "guideRatingScore",
  // Account Settings, look A round 2: General with the display pictures, Thai and English only,
  // no menu-bar setting, the community grid; the delete steps keep the typed DELETE (owner, 2026-10-17).
  "guideAccountSettings",
  // Share option A (owner, 2026-10-18): the branded LINE-first share sheet on the
  // Invite page, the shop page and GoGoSpend (canvas "GoGoCash share upgrade options").
  "guideShare",
  // Night mode for the guide pages (owner, 2026-10-18: "fix the dark mode as well"): GUIDE_DARK
  // from the app's shipped dark colours; every guide page reads its colours from useGuide().
  "guideDark",
  // GoGoPass in the design guide (owner, 2026-10-18): the Account bar and title as My Rating
  // Score, the offer on the band's green, two plan cards and one main button; today's states.
  "guidePass",
  // Notifications in the design guide (owner picked plan B, then A+B+C, 2026-10-18): one page
  // with Activity and Updates on a switch; the bell and Profile → Activity open it.
  "guideNotifications",
  // Launch screen option D, Home band (owner, 2026-10-18): the band's colour under the white GO
  // mark; once Home is ready GO grows bigger and bigger through the O, then Home shows.
  "guideSplash",
] as const;

/**
 * The legacy floating bottom nav's footprint above the safe area (measured on
 * web, 2026-10-02). v2 bodies borrowed into the legacy shell sit above it.
 */
export const DESIGN_MIX_LEGACY_DOCK_HEIGHT = 92;

/** Gap between sections in the legacy Home sheet (owner, 2026-10-07). */
export const DESIGN_MIX_HOME_SECTION_GAP = 48;

export type DesignMixPiece = (typeof DESIGN_MIX_PIECES)[number];

const KNOWN_PIECES: ReadonlySet<string> = new Set(DESIGN_MIX_PIECES);

export function parseDesignMix(
  raw: string | undefined,
): ReadonlySet<DesignMixPiece> {
  if (!raw?.trim()) return new Set(DESIGN_MIX_PIECES);
  const names = raw.split(",").map((name) => name.trim());
  if (names.includes("none")) return new Set();
  if (names.includes("all")) return new Set(DESIGN_MIX_PIECES);
  return new Set(
    names.filter((name): name is DesignMixPiece => KNOWN_PIECES.has(name)),
  );
}

// Read on use, not at import: theme modules import this file early (the font
// stack), before a test can set the env. Expo inlines EXPO_PUBLIC_* at build
// time, so in the app the value is a constant either way.
export function isDesignMixOn(piece: DesignMixPiece): boolean {
  return parseDesignMix(process.env.EXPO_PUBLIC_DESIGN_MIX).has(piece);
}

/**
 * Home grid tiles shown as "Soon" in the mix (owner, 2026-10-07). GoGoTrack is
 * Soon only where this build hides it: where it is on, Profile opens the
 * GoGoTrack page, and the tile does the same (GoGoTrack page redesign,
 * 2026-10-23). GoLink stays Soon.
 */
function isDesignMixSoonService(id: string): boolean {
  if (id === "golink") return true;
  if (id === "gototrack") return !isGoGoTrackEnabled();
  return false;
}

export function applyDesignMixSoonTags<
  T extends { readonly id: string; readonly state: "available" | "comingSoon" },
>(
  services: readonly T[],
): readonly T[] {
  if (!isDesignMixOn("homeSoonTags")) return services;
  return services.map((service) =>
    isDesignMixSoonService(service.id) ? ({ ...service, state: "comingSoon" } as T) : service,
  );
}
