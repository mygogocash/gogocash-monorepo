export type MobileRouteId =
  | "home"
  | "discover"
  | "brand"
  | "category"
  | "categoryDetail"
  | "coupons"
  | "shops"
  | "shopDetail"
  | "quest"
  | "golink"
  | "sponsorGo"
  | "legalIndex"
  | "legalDocument"
  | "privacyNotice"
  | "termsOfService"
  | "login"
  | "register"
  | "authCallback"
  | "accountSetup"
  | "linkMycashback"
  | "linkMycashbackSignIn"
  | "profile"
  | "profileInfo"
  | "profileMycashback"
  | "profileConfirmPhone"
  | "profileVerifyPhone"
  | "profileLinkEmail"
  | "profileRating"
  | "profileOffers"
  | "wallet"
  | "walletCoupons"
  | "walletUpdates"
  | "walletSupport"
  | "activity"
  | "notifications"
  | "withdraw"
  | "withdrawMycashback"
  | "method"
  | "methodCreate"
  | "favorite"
  | "referral"
  | "billing"
  | "subscription"
  | "pricing"
  | "membership"
  | "creditScore"
  | "missingOrders"
  | "spend"
  | "spendImport"
  | "spendAll"
  | "ageVerification"
  | "faqs"
  | "language"
  | "privacyCenter"
  | "questHistory"
  | "gototrack"
  | "gototrackOnboarding"
  | "onboarding"
  | "welcome"
  | "howItWorks"
  | "gototrackPermissions"
  | "gototrackSettings"
  | "gototrackMerchant";

export type MobileFeatureGroup =
  | "auth"
  | "cashback"
  | "discovery"
  | "golink"
  | "sponsor"
  | "gototrack"
  | "legal"
  | "profile"
  | "quest"
  | "shops"
  | "wallet";

export type MobileRoute = {
  id: MobileRouteId;
  webPath: string;
  nativePath: string;
  title: string;
  featureGroup: MobileFeatureGroup;
  requiresAuth: boolean;
};

export const mobileParityRoutes: MobileRoute[] = [
  {
    id: "home",
    webPath: "/",
    nativePath: "/",
    title: "Home",
    featureGroup: "discovery",
    requiresAuth: false,
  },
  {
    id: "discover",
    webPath: "/discover",
    nativePath: "/discover",
    title: "Discover",
    featureGroup: "discovery",
    requiresAuth: false,
  },
  {
    id: "brand",
    webPath: "/brand",
    nativePath: "/brand",
    title: "Brands",
    featureGroup: "discovery",
    requiresAuth: false,
  },
  {
    id: "category",
    webPath: "/category",
    nativePath: "/category",
    title: "Categories",
    featureGroup: "discovery",
    requiresAuth: false,
  },
  {
    id: "categoryDetail",
    webPath: "/category/[name]",
    nativePath: "/category/[name]",
    title: "Category detail",
    featureGroup: "discovery",
    requiresAuth: false,
  },
  // #2611 — brand coupons reached members in exactly one place, a shop's own
  // detail page, so anyone without a brand in mind could not find one. Public
  // like the rest of discovery: browsing deals does not require an account.
  // Distinct from `walletCoupons`, which is withdraw-fee coupons in the wallet.
  {
    id: "coupons",
    webPath: "/coupons",
    nativePath: "/coupons",
    title: "Coupons",
    featureGroup: "discovery",
    requiresAuth: false,
  },
  {
    id: "shops",
    webPath: "/shops",
    nativePath: "/shops",
    title: "Shops",
    featureGroup: "shops",
    requiresAuth: false,
  },
  {
    id: "shopDetail",
    webPath: "/shop/[id]",
    nativePath: "/shop/[id]",
    title: "Shop detail",
    featureGroup: "shops",
    requiresAuth: false,
  },
  {
    id: "quest",
    webPath: "/quest",
    nativePath: "/quest",
    title: "Quest",
    featureGroup: "quest",
    requiresAuth: false,
  },
  {
    id: "golink",
    webPath: "/golink",
    nativePath: "/golink",
    title: "GoLink",
    featureGroup: "golink",
    requiresAuth: false,
  },
  {
    id: "sponsorGo",
    webPath: "/go/[code]",
    nativePath: "/go/[code]",
    title: "Sponsored link",
    featureGroup: "sponsor",
    requiresAuth: false,
  },
  {
    id: "legalIndex",
    webPath: "/legal",
    nativePath: "/legal",
    title: "Legal documents",
    featureGroup: "legal",
    requiresAuth: false,
  },
  {
    id: "legalDocument",
    webPath: "/legal/[slug]",
    nativePath: "/legal/[slug]",
    title: "Legal document",
    featureGroup: "legal",
    requiresAuth: false,
  },
  {
    id: "privacyNotice",
    webPath: "/privacy-notice",
    nativePath: "/privacy-notice",
    title: "Privacy Notice",
    featureGroup: "legal",
    requiresAuth: false,
  },
  {
    id: "termsOfService",
    webPath: "/terms-of-service",
    nativePath: "/terms-of-service",
    title: "Terms of Service",
    featureGroup: "legal",
    requiresAuth: false,
  },
  {
    id: "login",
    webPath: "/login",
    nativePath: "/login",
    title: "Login",
    featureGroup: "auth",
    requiresAuth: false,
  },
  {
    id: "register",
    webPath: "/register",
    nativePath: "/register",
    title: "Register",
    featureGroup: "auth",
    requiresAuth: false,
  },
  {
    id: "authCallback",
    webPath: "/auth/callback",
    nativePath: "/auth/callback",
    title: "Auth callback",
    featureGroup: "auth",
    requiresAuth: false,
  },
  {
    id: "accountSetup",
    webPath: "/account-setup",
    nativePath: "/account-setup",
    title: "Account setup",
    featureGroup: "auth",
    requiresAuth: false,
  },
  {
    id: "linkMycashback",
    webPath: "/link-mycashback",
    nativePath: "/link-mycashback",
    title: "Link MyCashback",
    featureGroup: "cashback",
    requiresAuth: false,
  },
  {
    id: "linkMycashbackSignIn",
    webPath: "/link-mycashback/my-cashback-sign-in",
    nativePath: "/link-mycashback/my-cashback-sign-in",
    title: "MyCashback sign in",
    featureGroup: "cashback",
    requiresAuth: false,
  },
  {
    id: "profile",
    webPath: "/profile",
    nativePath: "/profile",
    title: "Profile",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "profileInfo",
    webPath: "/profile/info",
    nativePath: "/profile/info",
    title: "Personal information",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "profileMycashback",
    webPath: "/profile/mycashback",
    nativePath: "/profile/mycashback",
    title: "MyCashBack Setup",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "profileConfirmPhone",
    webPath: "/profile/cf-phone",
    nativePath: "/profile/cf-phone",
    title: "Confirm phone",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "profileVerifyPhone",
    webPath: "/profile/verify-phone",
    nativePath: "/profile/verify-phone",
    title: "Verify phone",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "profileLinkEmail",
    webPath: "/profile/link-email",
    nativePath: "/profile/link-email",
    title: "Link email",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "profileRating",
    webPath: "/profile/my-rating",
    nativePath: "/profile/my-rating",
    title: "My rating",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "profileOffers",
    webPath: "/profile/offer",
    nativePath: "/profile/offer",
    title: "My offers",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "wallet",
    webPath: "/wallet",
    nativePath: "/wallet",
    title: "Wallet",
    featureGroup: "wallet",
    requiresAuth: true,
  },
  {
    id: "walletCoupons",
    webPath: "/wallet/coupons",
    nativePath: "/wallet/coupons",
    title: "Redeem coupon",
    featureGroup: "wallet",
    requiresAuth: true,
  },
  // "GoGoCash updates" feed in the Activity tab's Messages segment (in-app
  // support chat plan §10.3). Each item is delivered to this member only, and
  // the route self-guards like `/wallet`.
  {
    id: "walletUpdates",
    webPath: "/wallet/updates",
    nativePath: "/wallet/updates",
    title: "GoGoCash updates",
    featureGroup: "wallet",
    requiresAuth: true,
  },
  // The member's own support thread (plan §10.4, S12): one per member, keyed
  // server-side on the signed-in subject; self-guards like `/wallet`.
  {
    id: "walletSupport",
    webPath: "/wallet/support",
    nativePath: "/wallet/support",
    title: "GoGoCash Support",
    featureGroup: "wallet",
    requiresAuth: true,
  },
  {
    id: "activity",
    webPath: "/activity",
    nativePath: "/activity",
    title: "Activity",
    featureGroup: "profile",
    // Every row is this member's own money. Nothing here is public.
    requiresAuth: true,
  },
  {
    id: "notifications",
    webPath: "/notifications",
    nativePath: "/notifications",
    title: "Notifications",
    featureGroup: "profile",
    // The design-guide inbox: this member's Activity and GoGoCash updates.
    requiresAuth: true,
  },
  {
    id: "withdraw",
    webPath: "/withdraw",
    nativePath: "/withdraw",
    title: "Withdraw",
    featureGroup: "wallet",
    requiresAuth: true,
  },
  {
    id: "withdrawMycashback",
    webPath: "/withdraw/my-cashback",
    nativePath: "/withdraw/my-cashback",
    title: "Withdraw MyCashback",
    featureGroup: "wallet",
    requiresAuth: true,
  },
  {
    id: "method",
    webPath: "/method",
    nativePath: "/method",
    title: "Payment methods",
    featureGroup: "wallet",
    requiresAuth: true,
  },
  {
    id: "methodCreate",
    webPath: "/method/create",
    nativePath: "/method/create",
    title: "Create payment method",
    featureGroup: "wallet",
    requiresAuth: true,
  },
  {
    id: "favorite",
    webPath: "/favorite",
    nativePath: "/favorite",
    title: "Favorites",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "referral",
    webPath: "/referral",
    nativePath: "/referral",
    title: "Referral",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "billing",
    webPath: "/billing",
    nativePath: "/billing",
    title: "Billing",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "subscription",
    webPath: "/subscription",
    nativePath: "/subscription",
    title: "Subscription",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "pricing",
    webPath: "/pricing",
    nativePath: "/pricing",
    title: "Pricing",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "membership",
    webPath: "/membership",
    nativePath: "/membership",
    title: "Membership",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "creditScore",
    webPath: "/credit-score",
    nativePath: "/credit-score",
    title: "Credit score",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "missingOrders",
    webPath: "/missing-orders",
    nativePath: "/missing-orders",
    title: "Missing orders",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "spend",
    webPath: "/spend",
    nativePath: "/spend",
    title: "GoGoSpend",
    featureGroup: "profile",
    requiresAuth: true,
  },
  /*
   * Split off the GoGoSpend front page on 2026-08-30. Recording money owns
   * `/spend`; the file, slip and bank instructions that used to fill it moved
   * here, and `/spend/all` is the day-by-day list behind "View all".
   */
  {
    id: "spendImport",
    webPath: "/spend/import",
    nativePath: "/spend/import",
    title: "More ways to add",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "spendAll",
    webPath: "/spend/all",
    nativePath: "/spend/all",
    title: "View all",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "ageVerification",
    webPath: "/age-verification",
    nativePath: "/age-verification",
    title: "Age verification",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "faqs",
    webPath: "/faqs",
    nativePath: "/faqs",
    title: "FAQs",
    featureGroup: "profile",
    /*
     * Guarded like every other row of the Profile menu it hangs off. Nothing here is
     * personal, so a public page would be defensible — but the menu is the only way in
     * and the menu is already behind the guard, so opening the route would widen the
     * profile group's auth rule for no one who could reach it. Worth revisiting the day
     * a marketing page or a support reply links straight to an answer.
     */
    requiresAuth: true,
  },
  {
    id: "language",
    webPath: "/language",
    nativePath: "/language",
    title: "Language",
    featureGroup: "profile",
    requiresAuth: true,
  },
  {
    id: "privacyCenter",
    webPath: "/privacy-center",
    nativePath: "/privacy-center",
    title: "Privacy center",
    featureGroup: "profile",
    // Public so cookie-banner "Settings" works for guests (#1009).
    requiresAuth: false,
  },
  {
    id: "questHistory",
    webPath: "/quest/history",
    nativePath: "/quest/history",
    title: "Quest history",
    featureGroup: "quest",
    requiresAuth: true,
  },
  {
    id: "gototrack",
    webPath: "/gototrack",
    nativePath: "/gototrack",
    title: "GoGoTrack",
    featureGroup: "gototrack",
    requiresAuth: true,
  },
  {
    id: "onboarding",
    webPath: "/onboarding",
    nativePath: "/onboarding",
    title: "Welcome",
    featureGroup: "auth",
    requiresAuth: false,
  },
  {
    // The new-member page after sign-up (design mix `guideNewMember`). Public
    // in the catalog on purpose: the route self-guards and sends a signed-out
    // visitor to Home, never to /login?callbackUrl=/welcome.
    id: "welcome",
    webPath: "/welcome",
    nativePath: "/welcome",
    title: "Set up your profile",
    featureGroup: "auth",
    requiresAuth: false,
  },
  {
    // Design C1 (owner, 2026-10-24): the three steps, any time. Public: it is
    // opened from the first-launch intro and the public store page, before any
    // sign-in. Its entry points sit behind the `how-it-works-v1` UI flag.
    id: "howItWorks",
    webPath: "/how-it-works",
    nativePath: "/how-it-works",
    title: "How GoGoCash works",
    featureGroup: "cashback",
    requiresAuth: false,
  },
  {
    id: "gototrackOnboarding",
    webPath: "/gototrack/onboarding",
    nativePath: "/gototrack/onboarding",
    title: "GoGoTrack onboarding",
    featureGroup: "gototrack",
    requiresAuth: true,
  },
  {
    id: "gototrackPermissions",
    webPath: "/gototrack/permissions",
    nativePath: "/gototrack/permissions",
    title: "GoGoTrack permissions",
    featureGroup: "gototrack",
    requiresAuth: true,
  },
  {
    id: "gototrackSettings",
    webPath: "/gototrack/settings",
    nativePath: "/gototrack/settings",
    title: "GoGoTrack settings",
    featureGroup: "gototrack",
    requiresAuth: true,
  },
  {
    id: "gototrackMerchant",
    webPath: "/gototrack/merchant/[id]",
    nativePath: "/gototrack/merchant/[id]",
    title: "GoGoTrack merchant",
    featureGroup: "gototrack",
    requiresAuth: true,
  },
];

export function getProtectedRouteIds(): string[] {
  return mobileParityRoutes
    .filter((route) => route.requiresAuth)
    .map((route) => route.id);
}

export function findRouteByNativePath(
  nativePath: string,
): MobileRoute | undefined {
  return mobileParityRoutes.find((route) => route.nativePath === nativePath);
}

export function findRouteById(routeId: MobileRouteId): MobileRoute {
  const route = mobileParityRoutes.find(
    (candidate) => candidate.id === routeId,
  );

  if (!route) {
    throw new Error(`Unknown GoGoCash mobile route: ${routeId}`);
  }

  return route;
}
