import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { expoConversionRouteOwnership } from "@mobile/navigation/expoConversionMatrix";
import {
  getProtectedRouteIds,
  mobileParityRoutes,
  type MobileRouteId,
} from "@mobile/navigation/routes";
import { readDiscoverySources } from "../test-support/discoverySource";
import { readHomeSources } from "../test-support/homeSource";

type FrontendFlowContract = {
  appFile: string;
  expectedLinks?: string[];
  landmarks: string[];
  routeId: MobileRouteId;
  routeMarkers: string[];
  screenFiles: string[];
  userFlow: string;
};

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const repoRoot = path.resolve(mobileRoot, "../..");

const frontendFlowContracts: FrontendFlowContract[] = [
  {
    appFile: "app/(tabs)/index.tsx",
    landmarks: [
      "webHomeSearchPlaceholder",
      "webGoLinkFeature",
      "CookieConsentBanner",
    ],
    routeId: "home",
    routeMarkers: ["CustomerHomeScreen"],
    screenFiles: ["src/screens/CustomerHomeScreen.tsx"],
    userFlow:
      "Customer lands on Home, searches offers, opens GoGoLink, and reaches bottom navigation.",
  },
  {
    appFile: "app/(tabs)/discover.tsx",
    landmarks: [
      "CustomerProductDiscoveryScreen",
      "webProductDiscovery",
      "ProductDiscoveryMobileFilters",
    ],
    routeId: "discover",
    routeMarkers: ["CustomerDiscoveryScreen", 'routeId="discover"'],
    screenFiles: ["src/screens/CustomerDiscoveryScreen.tsx"],
    userFlow:
      "Customer browses product discovery filters, cards, pagination, and details.",
  },
  {
    appFile: "app/brand.tsx",
    landmarks: [
      "CustomerBrandDirectoryScreen",
      "webBrandDirectory",
      "BrandDirectoryCategoryAside",
    ],
    routeId: "brand",
    routeMarkers: ["CustomerDiscoveryScreen", 'routeId="brand"'],
    screenFiles: ["src/screens/CustomerDiscoveryScreen.tsx"],
    userFlow:
      "Customer browses the brand directory, searches, filters, sorts, and opens stores.",
  },
  {
    appFile: "app/category/index.tsx",
    landmarks: [
      "CustomerCategoryDirectoryScreen",
      "webCategoryDirectory",
      "resolveCategoryDirectoryCards",
    ],
    routeId: "category",
    routeMarkers: ["CustomerDiscoveryScreen", 'routeId="category"'],
    screenFiles: ["src/screens/CustomerDiscoveryScreen.tsx"],
    userFlow:
      "Customer browses category cards and drills into a category detail route.",
  },
  {
    appFile: "app/coupons.tsx",
    landmarks: [
      "CustomerCouponDirectoryScreen",
      "publicCoupons",
      "mapPublicShopCoupons",
    ],
    routeId: "coupons",
    routeMarkers: ["CustomerDiscoveryScreen", 'routeId="coupons"'],
    screenFiles: ["src/screens/CustomerDiscoveryScreen.tsx"],
    userFlow:
      "Customer browses every live brand coupon in one list, soonest to expire first, and opens the brand behind one to redeem it.",
  },
  {
    appFile: "app/category/[name].tsx",
    expectedLinks: [
      "encodeURIComponent(category)",
      '@mobile/components/BrandCard"',
    ],
    landmarks: [
      "Explore your Favorite",
      "webCategoryExploreHealthBeauty",
      "resolveCategoryExploreStores",
      "useCategoryOfferBrowse",
    ],
    routeId: "categoryDetail",
    routeMarkers: [
      "useLocalSearchParams",
      "CustomerCategoryDetailScreen",
      "categoryName",
    ],
    screenFiles: ["src/screens/CustomerCategoryDetailScreen.tsx"],
    userFlow:
      "Customer opens a category detail page, searches within it, sorts stores, and opens shop cards.",
  },
  {
    appFile: "app/(tabs)/shops.tsx",
    landmarks: [
      "CustomerShopDirectoryScreen",
      "webShopDirectory",
      "filterShopDirectoryStores",
    ],
    routeId: "shops",
    routeMarkers: ["CustomerDiscoveryScreen", 'routeId="shops"'],
    screenFiles: ["src/screens/CustomerDiscoveryScreen.tsx"],
    userFlow:
      "Customer browses the all-shops directory, searches, filters, sorts, and opens a shop.",
  },
  {
    appFile: "app/shop/[id].tsx",
    expectedLinks: [
      "`/category/${encodeURIComponent(shop.category)}`",
      "`/shop/${store.id}`",
    ],
    landmarks: [
      "webShopDetailGroceryGalaxy",
      "ShopHero",
      "ShopCashbackRail",
      "ShopTermsPanel",
    ],
    routeId: "shopDetail",
    routeMarkers: [
      "useLocalSearchParams",
      "CustomerShopDetailScreen",
      "shopId",
    ],
    screenFiles: ["src/screens/CustomerShopDetailScreen.tsx"],
    userFlow:
      "Customer views shop cashback, tracking period, terms, quest banner, and related shops.",
  },
  {
    appFile: "app/golink.tsx",
    landmarks: [
      "webGoLinkFeature",
      "goLinkShopNowRoute",
      "GoGoLink information",
    ],
    routeId: "golink",
    routeMarkers: ["CustomerGoLinkScreen"],
    screenFiles: ["src/screens/CustomerGoLinkScreen.tsx"],
    userFlow:
      "Customer pastes a product/shop URL, validates it, previews GoGoLink, and continues to a shop.",
  },
  {
    appFile: "app/go/[code].tsx",
    landmarks: [
      "setPendingSponsorGoIntent",
      "resolveSponsorGoRedirect",
      // Drawing A (#3671): shared GoGoTrack opening frame (was "Opening sponsored shop").
      "GoGoTrackOpeningGuide",
      "Opening the shop",
    ],
    routeId: "sponsorGo",
    routeMarkers: ["CustomerSponsorGoScreen"],
    screenFiles: [
      "src/screens/CustomerSponsorGoScreen.tsx",
      "src/screens/guide/gototrack/GoGoTrackOpeningGuide.tsx",
      "src/screens/guide/gototrack/gototrackOpeningCopy.ts",
    ],
    userFlow:
      "Customer opens a sponsored short link, signs in if needed, then resumes the tracked merchant hop.",
  },
  {
    appFile: "app/privacy-notice.tsx",
    landmarks: [
      'useRuntimeLegalDocument("privacy-notice")',
      "parseLegalMarkdown",
      "privacy-notice-article",
    ],
    routeId: "privacyNotice",
    routeMarkers: ["CustomerPrivacyNoticeScreen"],
    screenFiles: ["src/screens/CustomerPrivacyNoticeScreen.tsx"],
    userFlow:
      "Customer reads the GoGoCash privacy policy as native text without raw HTML rendering.",
  },
  {
    appFile: "app/legal/index.tsx",
    landmarks: ["useLegalDocumentIndex", "legal-document-index"],
    routeId: "legalIndex",
    routeMarkers: ["CustomerLegalIndexScreen"],
    screenFiles: ["src/screens/CustomerLegalIndexScreen.tsx"],
    userFlow: "Customer browses the current public legal document index.",
  },
  {
    appFile: "app/legal/[slug].tsx",
    landmarks: ["useRuntimeLegalDocument", "runtime-legal-article"],
    routeId: "legalDocument",
    routeMarkers: ["useLocalSearchParams", "CustomerLegalDocumentScreen"],
    screenFiles: ["src/screens/CustomerLegalDocumentScreen.tsx"],
    userFlow:
      "Customer reads an API-managed published legal document by safe slug.",
  },
  {
    appFile: "app/terms-of-service.tsx",
    landmarks: [
      'useRuntimeLegalDocument("terms-of-service")',
      "parseLegalMarkdown",
      "terms-of-service-article",
    ],
    routeId: "termsOfService",
    routeMarkers: ["CustomerTermsOfServiceScreen"],
    screenFiles: ["src/screens/CustomerTermsOfServiceScreen.tsx"],
    userFlow:
      "Customer reads the sole canonical GoGoCash Terms of Service as bilingual native text.",
  },
  {
    appFile: "app/login.tsx",
    // "Create new account" is disabled for launch — the only mode link left is
    // the register screen's back-link to /login (shared screen source).
    expectedLinks: ["/privacy-notice", 'href="/login"'],
    landmarks: [
      "webAuthPage",
      "PhoneOtpBoxes",
      "privacyAccepted",
      "socialProviders",
    ],
    routeId: "login",
    routeMarkers: ["CustomerAuthScreen", 'mode="login"'],
    screenFiles: ["src/screens/CustomerAuthScreen.tsx"],
    userFlow:
      "Customer signs in with phone/social/email auth, accepts privacy terms, and enters OTP.",
  },
  {
    appFile: "app/register.tsx",
    expectedLinks: ["/privacy-notice", 'href="/login"'],
    landmarks: [
      "webAuthPage",
      "PhoneOtpBoxes",
      "privacyAccepted",
      "ageAttested",
      "socialProviders",
    ],
    routeId: "register",
    routeMarkers: ["CustomerAuthScreen", 'mode="register"'],
    screenFiles: ["src/screens/CustomerAuthScreen.tsx"],
    userFlow:
      "Customer registers through the same phone/social auth flow with sign-up copy.",
  },
  {
    appFile: "app/auth/callback.tsx",
    expectedLinks: ["router.replace(destination"],
    landmarks: [
      "Signing you in",
      "Sign-in link expired",
      "exchangeMobileAuthCode",
    ],
    routeId: "authCallback",
    routeMarkers: ["CustomerAuthCallbackScreen"],
    screenFiles: ["src/screens/CustomerAuthCallbackScreen.tsx"],
    userFlow:
      "Customer returns from external auth, sees handoff state, and lands on a sanitized app callback or an error state.",
  },
  {
    appFile: "app/account-setup.tsx",
    expectedLinks: ['router.push("/method/create")', 'router.replace("/")'],
    landmarks: [
      "webAccountSetupFlow",
      "PromptPay",
      "registeredPhone",
      "SecondaryButton",
    ],
    routeId: "accountSetup",
    routeMarkers: ["CustomerAccountSetupScreen"],
    screenFiles: ["src/screens/CustomerAccountSetupScreen.tsx"],
    userFlow:
      "Customer completes PromptPay account setup, verifies phone/OTP, or skips to Home.",
  },
  {
    appFile: "app/link-mycashback/index.tsx",
    expectedLinks: ["/method/create", "/link-mycashback/my-cashback-sign-in"],
    landmarks: [
      "webLinkMyCashbackIntro",
      "link-mycashback-intro",
      "connectorDots",
    ],
    routeId: "linkMycashback",
    routeMarkers: ["CustomerLinkCashbackScreen", 'mode="link"'],
    screenFiles: [
      "src/screens/CustomerLinkCashbackScreen.tsx",
      "src/components/LinkMyCashbackConnectorRow.tsx",
    ],
    userFlow:
      "Customer in fixture mode can exercise the MyCashback link intro; live customers redirect to payment setup.",
  },
  {
    appFile: "app/link-mycashback/my-cashback-sign-in.tsx",
    expectedLinks: ["/link-mycashback", "/account-setup"],
    landmarks: [
      "mycashbackSignIn",
      "Select Your Preferred Link",
      "LinkOtpBoxes",
    ],
    routeId: "linkMycashbackSignIn",
    routeMarkers: ["CustomerMyCashbackSignInScreen"],
    screenFiles: ["src/screens/CustomerMyCashbackSignInScreen.tsx"],
    userFlow:
      "Customer selects a MyCashback account and proceeds to link account details.",
  },
  {
    appFile: "app/(tabs)/profile.tsx",
    expectedLinks: [
      "profileHubSubNavItems",
      "profileMenuItems",
      "router.push(href as never)",
    ],
    landmarks: [
      "webProfileWalletSummary",
      "useLegalProfileMenuItems",
      "Open referral page",
    ],
    routeId: "profile",
    routeMarkers: ["CustomerProfileScreen"],
    screenFiles: ["src/screens/CustomerProfileScreen.tsx"],
    userFlow:
      "Customer opens profile hub, expands profile submenu, copies/refers friends, and navigates account rows.",
  },
  {
    appFile: "app/profile/info.tsx",
    expectedLinks: ["/profile", "/withdraw", "/profile/link-email"],
    landmarks: [
      "ProfilePersonalInformationPanel",
      "webProfileInfoCashbackCard",
      "ProfileCashbackSummaryCard",
    ],
    routeId: "profileInfo",
    routeMarkers: ["CustomerProfileDetailScreen", 'mode="info"'],
    // Wave 3: the personal-info + cashback-summary sections and the /withdraw link moved
    // out of the detail screen into the shared ProfileInfoPanel (so /profile desktop and
    // /profile/info share one source). Include the panel here so these landmarks/links
    // resolve at their new home; the detail screen still carries the /profile back link.
    screenFiles: [
      "src/screens/CustomerProfileDetailScreen.tsx",
      "src/components/ProfileInfoPanel.tsx",
    ],
    userFlow:
      "Customer views and edits personal information, cashback summary, tax ID, and profile details.",
  },
  {
    appFile: "app/profile/mycashback.tsx",
    expectedLinks: ["/profile", "/link-mycashback"],
    landmarks: [
      "CustomerMyCashbackSetupScreen",
      "ProfileMyCashbackLinkSection",
      "MyCashBack Setup",
    ],
    routeId: "profileMycashback",
    routeMarkers: ["CustomerMyCashbackSetupScreen"],
    screenFiles: [
      "src/screens/CustomerMyCashbackSetupScreen.tsx",
      "src/components/ProfileMyCashbackLinkSection.tsx",
    ],
    userFlow:
      "Customer opens MyCashBack Setup from Profile, links MyCashBack accounts, and recovers balance from any sign-in method.",
  },
  {
    appFile: "app/profile/verify-phone.tsx",
    expectedLinks: ["/profile/info", 'router.push("/profile/cf-phone")'],
    landmarks: ["Mobile Number", "Invalid phone number", "Thailand (TH)"],
    routeId: "profileVerifyPhone",
    routeMarkers: ["CustomerProfilePhoneScreen", 'mode="phone"'],
    screenFiles: ["src/screens/CustomerProfilePhoneScreen.tsx"],
    userFlow:
      "Customer enters a phone number, handles validation, and moves to OTP confirmation.",
  },
  {
    appFile: "app/profile/link-email.tsx",
    expectedLinks: ['router.replace("/")'],
    landmarks: [
      "Link email and create a password",
      "Verify an email you own, then create a password",
    ],
    routeId: "profileLinkEmail",
    routeMarkers: ["CustomerProfileLinkEmailScreen"],
    screenFiles: ["src/screens/CustomerProfileLinkEmailScreen.tsx"],
    userFlow:
      "Customer verifies an email in the LINE mini-app, creates a password, and keeps the same account for the store app.",
  },
  {
    appFile: "app/profile/cf-phone.tsx",
    expectedLinks: ["/profile/verify-phone"],
    landmarks: [
      "Verification Code",
      "Enter the code we sent",
      "Didn't receive a code?",
      "Back",
    ],
    routeId: "profileConfirmPhone",
    routeMarkers: ["CustomerProfilePhoneScreen", 'mode="otp"'],
    screenFiles: ["src/screens/CustomerProfilePhoneScreen.tsx"],
    userFlow:
      "Customer confirms phone OTP, links the verified number, or returns to request a new code.",
  },
  {
    appFile: "app/profile/my-rating.tsx",
    expectedLinks: ["/credit-score", "/profile"],
    landmarks: ["Redirect", "/credit-score"],
    routeId: "profileRating",
    routeMarkers: ["Redirect", "isCreditScoreEnabled"],
    screenFiles: ["app/profile/my-rating.tsx"],
    userFlow:
      "Customer follows the legacy rating route and lands on the credit-score flow.",
  },
  {
    appFile: "app/profile/offer.tsx",
    expectedLinks: ["/profile"],
    landmarks: ["offer_id", "deeplink", "Copy Link"],
    routeId: "profileOffers",
    routeMarkers: ["CustomerProfileOffersScreen"],
    // #3673 — guide kit + fixture model hold offer_id / deeplink / Copy Link;
    // the screen wires clipboard + resolveMyOfferRows.
    screenFiles: [
      "src/screens/CustomerProfileOffersScreen.tsx",
      "src/screens/guide/offer/OfferGuide.tsx",
      "src/screens/guide/offer/offerGuideModel.ts",
      "src/screens/guide/offer/offerGuideCopy.ts",
    ],
    userFlow: "Customer views activated offers and copies each offer deeplink.",
  },
  {
    appFile: "app/(tabs)/wallet.tsx",
    // #1343 — LINE support is reached through the shared ContactSupportSection,
    // which sources the href from webLineOfficialFab rather than repeating the
    // URL. Asserting the constant keeps one source of truth for that link.
    expectedLinks: ["/profile", "webLineOfficialFab", "/wallet/coupons"],
    landmarks: [
      "webWalletCashbackSummary",
      "webWalletTransactionTabs",
      "webWalletEmptyState",
    ],
    routeId: "wallet",
    routeMarkers: ["CustomerWalletScreen"],
    // #1343 — the LINE support link moved out of the screen into the shared
    // ContactSupportSection the wallet renders, so the flow's UI now spans both.
    screenFiles: [
      "src/screens/CustomerWalletScreen.tsx",
      "src/components/ContactSupportSection.tsx",
    ],
    userFlow:
      "Customer views wallet support, cashback summary, transaction tabs, and empty transaction state.",
  },
  {
    appFile: "app/wallet/coupons.tsx",
    expectedLinks: ["/withdraw?coupon=", "/wallet"],
    landmarks: ["Redeem coupon", "Check coupon", "Use on withdraw"],
    routeId: "walletCoupons",
    routeMarkers: ["CustomerWalletCouponsScreen"],
    screenFiles: ["src/screens/CustomerWalletCouponsScreen.tsx"],
    userFlow:
      "Customer checks a GoGoCash withdrawal coupon without spending a use and continues to withdraw with the code.",
  },
  {
    appFile: "app/wallet/updates.tsx",
    // Flag, market slot or legacy shell off → back to the Activity tab; Back
    // with no history returns to the Messages segment.
    expectedLinks: ["/wallet", "/wallet?tab=messages"],
    landmarks: [
      "GoGoCash updates",
      "This offer has ended",
      "Updates from GoGoCash will appear here",
      "Can't load updates",
    ],
    routeId: "walletUpdates",
    routeMarkers: ["UpdatesFeedScreenV2", "buildProtectedLoginRedirect"],
    screenFiles: [
      "src/screens/v2/activity/messages/UpdatesFeedScreenV2.tsx",
      "src/screens/v2/activity/messages/UpdateCardV2.tsx",
    ],
    userFlow:
      "Customer reads the GoGoCash updates delivered to them, follows an allowed in-app button, and sees ended offers without one.",
  },
  {
    appFile: "app/wallet/support.tsx",
    // Flag, market slot, legacy shell or the API's 404 → back to the Activity
    // tab; Back with no history returns to the Messages segment.
    expectedLinks: ["/wallet"],
    landmarks: [
      "GoGoCash Support",
      "Type a message…",
      "Can't load chat",
      "You're offline — messages will send when you're back",
      "Not sent · Tap to retry",
      "Unread messages below",
      "shouldAttachLinkedContext",
    ],
    routeId: "walletSupport",
    // S13: a LINE or contextual link keeps its allowlisted `?src=` / `?context=`
    // through sign-in (`chatReturnPath`), and a linked claim or withdrawal is
    // attached once the thread loads.
    routeMarkers: ["SupportThreadScreenV2", "buildProtectedLoginRedirect", "chatReturnPath"],
    screenFiles: [
      "src/screens/v2/activity/support/SupportThreadScreenV2.tsx",
      "src/components/v2/chat/MessageBubbleV2.tsx",
    ],
    userFlow:
      "Customer asks GoGoCash Support in the app, picks a topic or their own claim or withdrawal for a status answer, and sees replies, delivery and retry states without any LINE message. A LINE link or a contextual entry lands on the thread (through sign-in when needed) with its claim or withdrawal attached.",
  },
  {
    appFile: "app/withdraw/index.tsx",
    expectedLinks: ["/method/create", "/wallet"],
    landmarks: ['mode === "withdraw"', "Withdraw", "0.00"],
    routeId: "withdraw",
    routeMarkers: ["CustomerMoneyActionScreen", 'mode="withdraw"'],
    screenFiles: ["src/screens/CustomerMoneyActionScreen.tsx"],
    userFlow:
      "Customer enters a withdrawal amount, reviews destination, and returns to wallet.",
  },
  {
    appFile: "app/withdraw/my-cashback.tsx",
    expectedLinks: ["/withdraw", "/wallet"],
    landmarks: ['mode === "myCashback"', "Withdraw", "0.00"],
    routeId: "withdrawMycashback",
    routeMarkers: ["CustomerMoneyActionScreen", 'mode="myCashback"'],
    screenFiles: ["src/screens/CustomerMoneyActionScreen.tsx"],
    userFlow:
      "Customer starts a MyCashback withdrawal flow and can return to withdraw or wallet.",
  },
  {
    appFile: "app/method/index.tsx",
    expectedLinks: ["/profile", "/method/create"],
    landmarks: [
      "webWithdrawMethodPage",
      "WithdrawMethodGrid",
      "defaultBadgeText",
    ],
    routeId: "method",
    routeMarkers: ["CustomerWithdrawMethodScreen"],
    screenFiles: [
      "src/screens/CustomerWithdrawMethodScreen.tsx",
      // Owns the back link + page frame for every Profile sub-page.
      "src/components/ProfileSubPageFrame.tsx",
      // Draws each saved method and its default marker, since the card became a premium
      // card of its own (founder call 2026-08-14). The landmark follows the feature.
      "src/components/PayoutMethodCard.tsx",
    ],
    userFlow:
      "Customer reviews withdrawal methods, opens create/edit, and sees default method state.",
  },
  {
    appFile: "app/method/create.tsx",
    expectedLinks: [
      'router.push("/method")',
      'mode === "methodCreate" ? "/method" : "/wallet"',
    ],
    landmarks: [
      'mode === "methodCreate"',
      "Select bank",
      "Account Number",
      "0x...",
    ],
    routeId: "methodCreate",
    routeMarkers: ["CustomerMoneyActionScreen", 'mode="methodCreate"'],
    screenFiles: ["src/screens/CustomerMoneyActionScreen.tsx"],
    userFlow:
      "Customer creates bank, PromptPay, or wallet payout method and returns to methods.",
  },
  {
    appFile: "app/favorite.tsx",
    expectedLinks: ["/profile", "/shops", "brand.href"],
    landmarks: [
      "webFavoriteBrandsPage",
      "RecentlyVisitedBrandsGrid",
      "FavoriteBrandsListPreview",
    ],
    routeId: "favorite",
    routeMarkers: ["CustomerFavoriteBrandsScreen"],
    screenFiles: [
      "src/screens/CustomerFavoriteBrandsScreen.tsx",
      // Hero extracted 2026-07-11 — its See More CTA carries the /shops link.
      "src/components/FavoriteBrandsHero.tsx",
      // Owns the back link + page frame for every Profile sub-page. This page joined
      // them on 2026-08-14, so /profile is reached through the frame rather than the
      // top bar the screen used to draw itself.
      "src/components/ProfileSubPageFrame.tsx",
    ],
    userFlow:
      "Customer views recent/favorite brands, searches favorites, and opens shop cards.",
  },
  {
    appFile: "app/referral.tsx",
    expectedLinks: ["/profile"],
    landmarks: [
      "webReferralPage",
      "Copy referral link",
      "ReferralInvitationTable",
    ],
    routeId: "referral",
    routeMarkers: ["CustomerReferralScreen"],
    screenFiles: [
      "src/screens/CustomerReferralScreen.tsx",
      // Owns the back link + page frame for every Profile sub-page; Referral joined the
      // locked layout on 2026-08-14, so /profile is reached from there now.
      "src/components/ProfileSubPageFrame.tsx",
    ],
    userFlow:
      "Customer views referral reward, copies invite link, shares socially, and expands FAQs.",
  },
  {
    appFile: "app/pricing.tsx",
    expectedLinks: ["/membership"],
    landmarks: ["GoGo Membership", "Unlock GoGoPass", "PricingPanel"],
    routeId: "pricing",
    routeMarkers: ["CustomerSubscriptionScreen", 'mode="pricing"'],
    screenFiles: ["src/screens/CustomerSubscriptionScreen.tsx"],
    userFlow:
      "Customer compares GoGoPass monthly/annual pricing while checkout remains disabled.",
  },
  {
    appFile: "app/subscription.tsx",
    expectedLinks: ["/pricing"],
    landmarks: [
      "SubscriptionStatusPanel",
      "No active subscription",
      "View pricing",
    ],
    routeId: "subscription",
    routeMarkers: ["CustomerSubscriptionScreen", 'mode="subscription"'],
    screenFiles: ["src/screens/CustomerSubscriptionScreen.tsx"],
    userFlow:
      "Customer sees subscription status, disabled checkout notice, and route to pricing.",
  },
  {
    appFile: "app/billing.tsx",
    expectedLinks: ["/pricing"],
    landmarks: [
      "BillingPanel",
      "Manage Subscription",
      "Status: No active subscription",
    ],
    routeId: "billing",
    routeMarkers: ["CustomerSubscriptionScreen", 'mode="billing"'],
    screenFiles: ["src/screens/CustomerSubscriptionScreen.tsx"],
    userFlow:
      "Customer sees billing portal placeholder and disabled manage-subscription state.",
  },
  {
    appFile: "app/membership.tsx",
    expectedLinks: ["/profile"],
    landmarks: [
      "GoGoPass",
      "Withdrawal fee discounts",
      "Reward boosts",
      "useGoGoPassPurchase",
    ],
    routeId: "membership",
    routeMarkers: ["CustomerMembershipScreen"],
    screenFiles: ["src/screens/CustomerMembershipScreen.tsx"],
    userFlow:
      "Customer reviews GoGoPass benefits and purchases the selected RevenueCat package in place.",
  },
  {
    appFile: "app/credit-score.tsx",
    expectedLinks: ["/profile", "/profile/info"],
    landmarks: [
      "webCreditScorePage",
      "CreditScoreBreakdown",
      "CreditScoreBenefits",
    ],
    routeId: "creditScore",
    routeMarkers: ["CustomerCreditScoreScreen"],
    screenFiles: [
      "src/screens/CustomerCreditScoreScreen.tsx",
      // Owns the back link + page frame for every Profile sub-page.
      "src/components/ProfileSubPageFrame.tsx",
    ],
    userFlow:
      "Customer reviews score, completed actions, locked benefits, and profile completion CTA.",
  },
  {
    appFile: "app/missing-orders.tsx",
    expectedLinks: ["/profile"],
    landmarks: [
      "webMissingOrdersPage",
      "MissingOrdersFormPanel",
      "MissingOrdersQuickCards",
    ],
    routeId: "missingOrders",
    routeMarkers: ["CustomerMissingOrdersScreen"],
    screenFiles: ["src/screens/CustomerMissingOrdersScreen.tsx"],
    userFlow:
      "Customer reviews missing-order guidance, disabled submit state, and claim examples.",
  },
  {
    appFile: "app/activity.tsx",
    // The list's own destinations, plus the helper link under it. The security
    // rows open /language (Account Settings) and referral rows open /referral;
    // the API decides which, from the shared contract, so the SCREEN only ever
    // spells out the one link it owns.
    expectedLinks: ["/missing-orders"],
    landmarks: [
      "ProfileSubPageFrame",
      "CustomerRouteState",
      "ListPagination",
      "Nothing yet.",
    ],
    routeId: "activity",
    routeMarkers: ["CustomerActivityScreen"],
    screenFiles: ["src/screens/CustomerActivityScreen.tsx"],
    userFlow:
      "Customer reviews their own cashback, withdrawal, reward, and security updates and opens the page each one is about.",
  },
  {
    appFile: "app/notifications.tsx",
    // Rows open the page each one is about; the API names it, so the screen spells out none.
    landmarks: ["NotificationsGuideScreen", "GuideSegmented", "GuideEmptyState"],
    routeId: "notifications",
    routeMarkers: ["NotificationsGuideScreen"],
    screenFiles: ["src/screens/guide/notifications/NotificationsGuideScreen.tsx", "src/screens/guide/notifications/NotificationsGuide.tsx"],
    userFlow:
      "Customer reads their Activity and GoGoCash updates on one page, switches between them, and opens the page each notification is about.",
  },
  {
    appFile: "app/spend.tsx",
    expectedLinks: ["/profile", "/spend/all", "/spend/import"],
    landmarks: [
      "Expense",
      "Income",
      "Where it went",
      "View all",
      "ProfileSubPageFrame",
    ],
    routeId: "spend",
    routeMarkers: ["CustomerSpendScreen"],
    screenFiles: ["src/screens/CustomerSpendScreen.tsx"],
    userFlow:
      "Customer records money out or money in, picks a category, and reads this month against last month.",
  },
  /*
   * Split out of the spend page on 2026-08-30. The import instructions used to
   * BE the GoGoSpend screen; the owner moved recording to the front and every
   * other way of getting money in to its own page behind a tile.
   */
  {
    appFile: "app/spend/import.tsx",
    expectedLinks: ["/profile"],
    landmarks: [
      "MeowJot",
      "Spendee",
      "Money Lover",
      "Move your history",
      "Add my earn cashback too",
      "ProfileSubPageFrame",
    ],
    routeId: "spendImport",
    routeMarkers: ["CustomerSpendImportScreen"],
    // The app names and their steps moved into `spendImportApps` when the three
    // cards became one picker, so the screen's user-facing text spans both.
    screenFiles: [
      "src/screens/CustomerSpendImportScreen.tsx",
      "src/spend/spendImportApps.ts",
    ],
    userFlow:
      "Customer picks MeowJot, Spendee, or Money Lover, follows that app's export steps, uploads the file, and can pull in their cashback purchases.",
  },
  {
    appFile: "app/spend/all.tsx",
    expectedLinks: ["/profile"],
    landmarks: ["View all", "ProfileSubPageFrame"],
    routeId: "spendAll",
    routeMarkers: ["CustomerSpendAllScreen"],
    screenFiles: ["src/screens/CustomerSpendAllScreen.tsx"],
    userFlow:
      "Customer reads every record day by day, their own entries and GoGoCash cashback together, each row labelled with where it came from.",
  },
  {
    appFile: "app/age-verification.tsx",
    expectedLinks: ["/profile"],
    landmarks: ["Age Verification", "Birth date", "Verification complete"],
    routeId: "ageVerification",
    routeMarkers: ["CustomerAgeVerificationScreen"],
    screenFiles: ["src/screens/CustomerAgeVerificationScreen.tsx"],
    userFlow:
      "Customer enters birth date, receives validation, and completes age verification.",
  },
  {
    appFile: "app/faqs.tsx",
    // Back is a handler, not a Link — the page is opened from more than one place, so
    // it returns to wherever the member came from.
    expectedLinks: [],
    landmarks: ["customerFaqGroups", "CustomerFaqAccordion", "FAQs"],
    routeId: "faqs",
    routeMarkers: ["CustomerFaqsScreen"],
    screenFiles: ["src/screens/CustomerFaqsScreen.tsx"],
    userFlow:
      "Customer opens FAQs from the profile menu and reads the cashback, referral, and GoGoPass answers in one place.",
  },
  {
    appFile: "app/language.tsx",
    expectedLinks: ["/profile"],
    landmarks: [
      "webAccountSettingsPage",
      "NotificationSection",
      "CommunitySection",
    ],
    routeId: "language",
    routeMarkers: ["CustomerAccountSettingsScreen"],
    screenFiles: [
      "src/screens/CustomerAccountSettingsScreen.tsx",
      // Owns the back link + page frame for every Profile sub-page.
      "src/components/ProfileSubPageFrame.tsx",
    ],
    userFlow:
      "Customer opens account settings for subscription, notifications, and community links.",
  },
  {
    appFile: "app/privacy-center.tsx",
    expectedLinks: ["/profile"],
    landmarks: [
      "webPrivacyCenterPage",
      'accessibilityRole="switch"',
      "allOptionalEnabled",
    ],
    routeId: "privacyCenter",
    routeMarkers: ["CustomerPrivacyCenterScreen"],
    screenFiles: [
      "src/screens/CustomerPrivacyCenterScreen.tsx",
      // Owns the back link + page frame for every Profile sub-page.
      "src/components/ProfileSubPageFrame.tsx",
    ],
    userFlow:
      "Customer reviews privacy center, toggles consent purposes, and opens data-rights actions.",
  },
  {
    appFile: "app/(tabs)/quest.tsx",
    expectedLinks: ["/quest/history", "/brand", "<ExploreOtherShopsSection"],
    landmarks: ["webQuestTabs", "QuestTaskPanel", "QuestLeaderboardPanel"],
    routeId: "quest",
    routeMarkers: ["CustomerQuestScreen"],
    screenFiles: ["src/screens/CustomerQuestScreen.tsx"],
    userFlow:
      "Customer views quest tasks, leaderboard, history link, and related shops.",
  },
  {
    appFile: "app/quest/history.tsx",
    expectedLinks: ["/quest/history"],
    landmarks: [
      "CustomerQuestHistoryScreen",
      "QuestHistoryView",
      "GoGoQuest History",
    ],
    routeId: "questHistory",
    routeMarkers: ["CustomerQuestScreen", "history"],
    screenFiles: ["src/screens/CustomerQuestScreen.tsx"],
    userFlow:
      "Customer opens quest history directly into leaderboard/history state.",
  },
  {
    // One page with one call to action (design approved 2026-10-23): Off turns
    // it on (with the Usage Access sheet), On turns it off, a store build lists
    // the shops and goes to GoGoLink.
    appFile: "app/gototrack/index.tsx",
    expectedLinks: ["/golink", "/gototrack/merchant/", "/profile"],
    landmarks: [
      "Turn on GoGoTrack",
      "Open Android settings",
      "Remind me with a notification",
      "Turn off GoGoTrack",
      "Start cashback with GoGoLink",
    ],
    routeId: "gototrack",
    routeMarkers: ["GoGoTrackGuideScreen", "detector={gototrackDetector}"],
    screenFiles: [
      "src/screens/guide/gototrack/GoGoTrackGuideScreen.tsx",
      "src/screens/guide/gototrack/GoGoTrackGuide.tsx",
      "src/screens/guide/gototrack/gototrackGuideCopy.ts",
    ],
    userFlow:
      "Customer opens GoGoTrack, turns it on (allowing Usage Access in Android settings), and later can turn reminders or GoGoTrack off.",
  },
  {
    /*
     * Slice-1 placeholder (2026-09-13): the route IS the screen until the
     * three-card experience has landed, so the landmarks are read from the screen.
     */
    appFile: "app/onboarding.tsx",
    landmarks: ["Skip", "Next", "Start earning"],
    routeId: "onboarding",
    routeMarkers: ["OnboardingRoute", "markOnboardingSeen"],
    screenFiles: ["app/onboarding.tsx", "src/onboarding/OnboardingScreen.tsx"],
    userFlow:
      "Customer opens the app for the first time, swipes three cards covering brands, payouts and GoGoLink, and continues to Home.",
  },
  {
    // The new-member page after sign-up (design mix `guideNewMember`, design A;
    // GoGoCash 2.0's "You're in" is not ported). Payout setup is offered, not required.
    appFile: "app/welcome.tsx",
    expectedLinks: ["/method/create"],
    landmarks: ["Set up your profile", "Add a payout method", "Start shopping"],
    routeId: "welcome",
    routeMarkers: ["WelcomeRoute", "NewMemberRoute", "guideNewMember"],
    screenFiles: [
      "src/screens/guide/newMember/NewMemberRoute.tsx",
      "src/screens/guide/newMember/NewMemberGuide.tsx",
      "src/screens/guide/newMember/newMemberModel.ts",
    ],
    userFlow:
      "Customer finishes signing up, adds a photo and a username, optionally adds a payout method, and starts shopping.",
  },
  {
    // Design C1 (owner, 2026-10-24): the three steps, any time, not only on first launch.
    // Its entry points (FAQs, store page, last onboarding card) sit behind `how-it-works-v1`.
    appFile: "app/how-it-works.tsx",
    expectedLinks: ["HOW_IT_WORKS_STORE_LIST_HREF"],
    landmarks: ["HOW_IT_WORKS_COPY.heading", "useGuideTopBrandsResource", "resolveHowItWorksPayoutLine"],
    routeId: "howItWorks",
    routeMarkers: ["HowItWorksRoute", "HowItWorksScreen"],
    screenFiles: ["src/howItWorks/HowItWorksScreen.tsx"],
    userFlow:
      "Customer reads how cashback works in three steps, sees popular stores for their country, and goes to the store list.",
  },
  // The old setup, permissions and settings sub-pages were replaced by the one
  // GoGoTrack page (design approved 2026-10-23); their links land on it.
  {
    appFile: "app/gototrack/onboarding.tsx",
    landmarks: ["Never miss cashback", "Turn on GoGoTrack"],
    routeId: "gototrackOnboarding",
    routeMarkers: ['Redirect href="/gototrack"'],
    screenFiles: ["src/screens/guide/gototrack/gototrackGuideCopy.ts"],
    userFlow:
      "Customer opens an old GoGoTrack setup link and lands on the GoGoTrack page, where one button turns it on.",
  },
  {
    appFile: "app/gototrack/permissions.tsx",
    landmarks: ["One last step", "Open Android settings"],
    routeId: "gototrackPermissions",
    routeMarkers: ['Redirect href="/gototrack"'],
    screenFiles: ["src/screens/guide/gototrack/gototrackGuideCopy.ts"],
    userFlow:
      "Customer opens an old GoGoTrack permissions link and lands on the GoGoTrack page, which asks for Usage Access when they turn it on.",
  },
  {
    appFile: "app/gototrack/settings.tsx",
    landmarks: ["Remind me with a notification", "Turn off GoGoTrack"],
    routeId: "gototrackSettings",
    routeMarkers: ['Redirect href="/gototrack"'],
    screenFiles: ["src/screens/guide/gototrack/gototrackGuideCopy.ts"],
    userFlow:
      "Customer opens an old GoGoTrack settings link and lands on the GoGoTrack page, where the reminder switch and Turn off live.",
  },
  {
    appFile: "app/gototrack/merchant/[id].tsx",
    // The settings sub-page is gone (2026-10-23); the page itself holds them.
    expectedLinks: ["/gototrack", "/golink"],
    landmarks: [
      "Merchant tracking detail",
      "Catalog status",
      "Automatic reminders",
    ],
    routeId: "gototrackMerchant",
    routeMarkers: [
      "useLocalSearchParams",
      "CustomerGoGoTrackScreen",
      'mode="merchant"',
      "merchantId",
    ],
    screenFiles: [
      "src/screens/CustomerGoGoTrackScreen.tsx",
      "src/gototrack/merchantPageCopy.ts",
    ],
    userFlow:
      "Customer opens a GoGoTrack merchant detail screen, reads whether GoGoTrack reminds them for it, and returns to the GoGoTrack page or starts in GoGoLink.",
  },
];

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

function readScreenContractSources(screenFiles: string[]) {
  if (
    screenFiles.length === 1 &&
    screenFiles[0] === "src/screens/CustomerDiscoveryScreen.tsx"
  ) {
    return readDiscoverySources(mobileRoot);
  }

  if (
    screenFiles.length === 1 &&
    screenFiles[0] === "src/screens/CustomerHomeScreen.tsx"
  ) {
    return readHomeSources(mobileRoot);
  }

  return screenFiles.map((file) => readMobileFile(file)).join("\n");
}

function readRepoFile(relativePath: string) {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

function normalizeWhitespace(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

describe("Expo frontend user-flow parity", () => {
  it("frontend flow catalog > given the mobile route catalog > then every route has a named user flow", () => {
    expect(
      frontendFlowContracts.map((contract) => contract.routeId).sort(),
    ).toEqual(mobileParityRoutes.map((route) => route.id).sort());

    for (const contract of frontendFlowContracts) {
      expect(contract.userFlow, contract.routeId).toMatch(/^Customer .+\.$/);
      expect(
        contract.landmarks.length,
        contract.routeId,
      ).toBeGreaterThanOrEqual(2);
    }
  });

  it("frontend route handoff > given every flow contract > then each route file renders the intended screen and mode", () => {
    for (const contract of frontendFlowContracts) {
      const routeFile = readMobileFile(contract.appFile);

      for (const marker of contract.routeMarkers) {
        expect(
          routeFile,
          `${contract.routeId} route marker: ${marker}`,
        ).toContain(marker);
      }
    }
  });

  it("frontend landmarks > given every flow contract > then screens keep the expected user-facing state anchors", () => {
    for (const contract of frontendFlowContracts) {
      const screenText = normalizeWhitespace(
        readScreenContractSources(contract.screenFiles),
      );

      for (const landmark of contract.landmarks) {
        expect(
          screenText,
          `${contract.routeId} landmark: ${landmark}`,
        ).toContain(landmark);
      }
    }
  });

  it("frontend navigation > given flow contracts with expected links > then linked next steps stay present", () => {
    for (const contract of frontendFlowContracts.filter(
      (flow) => flow.expectedLinks?.length,
    )) {
      const flowText = normalizeWhitespace(
        [contract.appFile, ...contract.screenFiles]
          .map((file) => readMobileFile(file))
          .join("\n"),
      );

      for (const link of contract.expectedLinks ?? []) {
        expect(
          flowText,
          `${contract.routeId} expected link: ${link}`,
        ).toContain(link);
      }
    }
  });

  it("frontend auth boundary > given the route catalog > then flow contracts preserve public vs protected posture", () => {
    const protectedIds = new Set(getProtectedRouteIds());

    for (const contract of frontendFlowContracts) {
      const route = mobileParityRoutes.find(
        (candidate) => candidate.id === contract.routeId,
      );

      expect(route, contract.routeId).toBeDefined();
      expect(protectedIds.has(contract.routeId), contract.routeId).toBe(
        route?.requiresAuth,
      );
    }
  });

  it("frontend fallback cleanup > given Next-derived migrated flows > then no route uses the generic parity placeholder", () => {
    const nextDerivedRouteIds = new Set(
      expoConversionRouteOwnership.map((route) => route.expoRouteId),
    );
    const forbiddenPlaceholderText = [
      "Screen contract",
      "Matches the GoGoCash web mobile shell",
      "Related web screens",
    ];

    for (const contract of frontendFlowContracts.filter((flow) =>
      nextDerivedRouteIds.has(flow.routeId),
    )) {
      const routeFile = readMobileFile(contract.appFile);
      const screenText = readScreenContractSources(contract.screenFiles);

      expect(routeFile, `${contract.routeId} route file`).not.toContain(
        "NativeParityScreen",
      );
      for (const text of forbiddenPlaceholderText) {
        expect(
          screenText,
          `${contract.routeId} placeholder text: ${text}`,
        ).not.toContain(text);
      }
    }
  });

  it("frontend flow scripts > given package scripts > then flow parity can run alone or in the full app gate", () => {
    const rootPackage = JSON.parse(readRepoFile("package.json")) as {
      scripts: Record<string, string>;
    };
    const appPackage = JSON.parse(readMobileFile("package.json")) as {
      scripts: Record<string, string>;
    };

    // Run alone: the app exposes a dedicated flow-parity script.
    expect(appPackage.scripts["test:flows"]).toBe(
      "vitest run --config vitest.config.ts src/__tests__/frontend-user-flow-parity.test.ts",
    );
    // Run inside the full app gate: test:full chains the whole vitest suite
    // (npm run test) which includes this flow-parity file.
    expect(appPackage.scripts["test:full"]).toContain("npm run test");
    // Run inside the full monorepo gate: the Turborepo root delegates `test`
    // across workspaces, which invokes this app's test script. (The standalone
    // `mobile:test:*` root scripts were retired when apps/mobile became apps/app.)
    expect(rootPackage.scripts.test).toBe("turbo run test");
  });

  it("GoGoTrack frontend parity > given the single GoGoTrack page > then the page and the shop page are real screens and the old sub-pages redirect to the page", () => {
    // Design approved 2026-10-23: one page replaced the hub, setup,
    // permissions and settings sub-pages; the shop page stays its own screen.
    const gototrackContracts = frontendFlowContracts.filter((contract) =>
      contract.routeId.startsWith("gototrack"),
    );

    expect(gototrackContracts).toHaveLength(5);
    for (const contract of gototrackContracts) {
      const routeFile = readMobileFile(contract.appFile);
      const screenText = readScreenContractSources(contract.screenFiles);

      expect(routeFile, `${contract.routeId} route`).not.toContain(
        "NativeParityScreen",
      );
      expect(screenText, `${contract.routeId} screen`).not.toContain(
        "Related web screens",
      );
      if (contract.routeId === "gototrack") {
        expect(routeFile).toContain("GoGoTrackGuideScreen");
      } else if (contract.routeId === "gototrackMerchant") {
        expect(routeFile).toContain("CustomerGoGoTrackScreen");
        expect(screenText).toContain("merchantFlowCopy");
      } else {
        expect(routeFile, `${contract.routeId} route`).toContain(
          'Redirect href="/gototrack"',
        );
      }
    }
  });

  it("frontend browser flow QA > given customer flow coverage > then rendered smoke tests include every GoGoTrack native route and critical Next-derived flows", () => {
    const designQa = readMobileFile("e2e/design-parity.spec.ts");
    const playwrightConfig = readMobileFile("playwright.config.ts");
    const requiredSmokeRoutes = [
      "/",
      "/profile",
      "/referral",
      "/link-mycashback",
      "/link-mycashback/my-cashback-sign-in",
      "/wallet",
      "/quest",
      "/gototrack",
      "/gototrack/onboarding",
      "/gototrack/permissions",
      "/gototrack/settings",
      "/gototrack/merchant/grocery-galaxy",
    ];

    for (const route of requiredSmokeRoutes) {
      expect(designQa, `missing rendered smoke route: ${route}`).toContain(
        `path: "${route}"`,
      );
    }
    expect(designQa).toContain("placeholderText");
    expect(designQa).toContain("attachPageErrorCollector");
    expect(playwrightConfig).toContain("backend-mobile");
    expect(playwrightConfig).toContain("backend-desktop");
  });
});
