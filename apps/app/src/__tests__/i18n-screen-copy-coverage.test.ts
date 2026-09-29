import { describe, expect, it } from "vitest";

import { EN_VALUE_TO_KEY, MESSAGES, translateCopy } from "@mobile/i18n/messages";
import {
  DAILY_REWARDS_COPY,
  DAILY_REWARDS_SHARED_COPY,
} from "@mobile/rewards/dailyCheckin/dailyCheckinCopy";
import { FLASH_SALE_COPY_STRINGS } from "@mobile/screens/home/flashSale/flashSaleCopy";
import { FLOATING_WIDGET_COPY } from "@mobile/screens/home/floatingWidget/floatingWidgetCopy";
import { MORE_FEED_COPY_KEYS } from "@mobile/screens/home/moreFeed/moreFeedCopy";
import {
  formatWalletPageSummary,
  WALLET_TX_PAGE_SUMMARY_TEMPLATE,
} from "@mobile/wallet/transactionPagination";
import {
  profileHubMenuItems,
  webCreditScorePage,
  webFavoriteBrandsPage,
  webLinkMyCashbackIntro,
  webMembershipLanding,
  webMissingOrdersPage,
  webReferralPage,
  webWalletCashbackSummary,
  webWalletEmptyState,
  webWalletSupportBanner,
  webWalletTransactionTabs,
  webWithdrawMethodPage,
} from "@mobile/design/webDesignParity";
import { NAME_INVITER_COPY } from "@mobile/referral/nameInviterCopy";

// Phase 3 screen keying guards the one failure mode `tc()` wrapping can hit silently: a screen wraps an
// English string that has NO catalog match, so Thai mode falls back to English with no error. For each
// migrated screen we assert the *prose* it renders resolves to a non-English Thai string. Numeric/brand
// data (amounts, currency, "LINE") is intentionally excluded — it is not translated copy.
function expectAllTranslatedToThai(strings: readonly string[]): void {
  const untranslated = strings.filter((s) => translateCopy(s, "th") === s);
  expect(untranslated).toEqual([]);
}

describe("i18n screen copy coverage — GoGoCompare", () => {
  it("translates Compare paste/rank prose to Thai", () => {
    expectAllTranslatedToThai([
      "Compare prices across apps",
      "Paste shop links and sticker prices. We rank by what you pay after expected cashback.",
      "Paste a shop URL",
      "Sticker price (฿)",
      "Rank these options",
      "Best net",
      "Est. cashback",
      "You pay",
      "Max cashback on this deal",
      "Sign in to Shop Now",
      "Rank this shop",
      "Show trip kits",
      "This store isn't in GoGoCash yet",
      "Trip kits",
      "Open kit",
      "Share this kit",
      "Shopback est.",
      "Better than Shopback on this price",
      "Shopback lists a higher rate; it often pays only in their app. Shop Now still tracks GoGoCash.",
      "Sign in to see cashback vs Shopback",
      "Best rate now",
      "Other",
      "Tap to see the platform",
    ]);
  });
});

describe("i18n screen copy coverage — LINE mini-app store launch", () => {
  it("translates store-launch and email-link prose to Thai", () => {
    expectAllTranslatedToThai([
      "GoGoCash is on the App Store and Google Play",
      "Download the app now on the App Store or Google Play. Before you download, link a phone number or an email and password so you can sign in with the same account and cashback.",
      "Apple Store",
      "Play Store",
      "Link email and create a password",
      "You're ready for the GoGoCash app",
      "Sign in with your linked phone or email. Same cashback.",
      "Verify an email you own, then create a password. You will sign in on the GoGoCash app with that email. This keeps your current LINE account and cashback.",
      "This account already has an email. Verify it again here to create a password, or use Forgot password on the app login screen.",
      "Email verification service is unavailable.",
      "This email is already linked to another account. Sign in with that account or use a different email.",
      "The verified email could not be linked.",
      "Verify this email with a new code before creating the password.",
      "That code is wrong. Check the digits and try again.",
      "That code has expired. Send a new one.",
      "Your sign-in session is required to link this email.",
      "We'll email a link to change the password for this account.",
      "Send a password reset email",
    ]);
  });
});

describe("i18n screen copy coverage — Activity Messages + GoGoCash updates (v2)", () => {
  it("translates the Messages segment and updates feed prose to Thai", () => {
    expectAllTranslatedToThai([
      "Messages",
      "Activity sections",
      "GoGoCash updates",
      "GoGoCash Support",
      "Ask about missing cashback, withdrawals or coupons",
      "Our team will reply here",
      "GoGoCash Support replied",
      "Conversation closed",
      "Couldn't load messages",
      "You're offline",
      "Loading messages",
      "{count} unread",
      "Offer",
      "Ends {date}",
      "Ends in {count}h",
      "Ends in under 1h",
      "Messages, {count} unread",
      "This offer has ended",
      "Read more",
      "Updates from GoGoCash will appear here",
      "New shops, cashback boosts and important account news.",
      "Can't load updates",
      "Loading updates",
      "Unread",
      "Couldn't load more updates",
      "Loading more updates",
    ]);
  });
});

describe("i18n screen copy coverage — support thread /wallet/support (v2)", () => {
  it("translates the support thread, composer, chips and pickers to Thai", () => {
    expectAllTranslatedToThai([
      "GoGoCash Support",
      "Support hours: {hours}",
      "Offline now",
      "Today",
      "Yesterday",
      "You",
      "{sender}, {time}: {message}",
      "Sending",
      "Sent",
      "Seen",
      "Not sent",
      "Not sent · Tap to retry",
      "Message not sent",
      "Retry",
      "Delete",
      "Cancel",
      "Unread messages below",
      "You're offline — messages will send when you're back",
      "Scroll to latest messages",
      "{count} new messages",
      "1 new message",
      "Message GoGoCash Support",
      "Type a message…",
      "Send message",
      "Loading chat",
      "Can't load chat",
      "Ask about missing cashback, withdrawals or coupons",
      "Missing cashback",
      "Withdrawals",
      "Coupons",
      "My account",
      "Something else",
      "That answers it",
      "I still need help",
      "Choose a claim",
      "Choose a withdrawal",
      "Cashback claim",
      "Withdrawal",
      "View",
      "Pending",
      "Approved",
      "Rejected",
      "Paid",
      "Payout completed",
      "Payout details needed",
      "Status unavailable",
      "No cashback claims yet",
      "No withdrawals yet",
      "Couldn't load your claims",
      "Couldn't load your withdrawals",
      "Not listed? Type a message instead",
      "Coupon FAQs",
      "My coupons",
      "Open {domain}",
      "Loading",
      "Messages can be up to {count} characters.",
      "You're sending messages too fast. Try again in a moment.",
      "Support chat is paused for this account.",
      "We couldn't find that item.",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerWalletScreen", () => {
  it("translates all wallet prose copy to Thai", () => {
    expectAllTranslatedToThai([
      // Transaction tabs
      ...webWalletTransactionTabs,
      // Support banner
      webWalletSupportBanner.line1,
      webWalletSupportBanner.line2,
      webWalletSupportBanner.title,
      webWalletSupportBanner.subtitle,
      // Cashback summary
      webWalletCashbackSummary.title,
      webWalletCashbackSummary.subtitle,
      ...webWalletCashbackSummary.metrics.map((m) => m.label),
      ...webWalletCashbackSummary.metrics.map((m) => m.hint),
      // Empty state
      webWalletEmptyState.title,
      webWalletEmptyState.subtitle,
      // Inline screen literals (header, filter pills, not-ready state, image alt)
      "My Wallet",
      "Back to Profile",
      "Search",
      "Date Range",
      "Status",
      "No wallet activity yet",
      "Your cashback wallet does not have any backend activity yet.",
      "Wallet empty state illustration",
      // #1420 transaction pagination. The old label composed `tc("Page")` with
      // digits, and "Page" has no catalog entry — Thai silently read "Page 2 / 14".
      "Previous page",
      "Next page",
      "Transaction pages",
      WALLET_TX_PAGE_SUMMARY_TEMPLATE,
      // #1874 leftover — quarantined rows render these via tc(statusLabel / earn fallback)
      "On hold",
      "Cashback under review",
      "Update bank details",
      "Update your bank details",
      "This withdrawal is waiting because the bank details look wrong. Your cash stays reserved.",
    ]);
  });

  it("translates payout-detail correction copy to Thai", () => {
    expect(translateCopy("Update bank details", "th")).toBe(
      "อัปเดตบัญชีธนาคาร",
    );
    expect(translateCopy("Update your bank details", "th")).toBe(
      "อัปเดตข้อมูลบัญชีธนาคาร",
    );
  });

  it("keeps every placeholder in the Thai pagination summary (#1420)", () => {
    // A translation that drops {total} would render a summary with no total —
    // exactly the "how much is there" gap the issue is about.
    const thai = translateCopy(WALLET_TX_PAGE_SUMMARY_TEMPLATE, "th");

    for (const token of ["{page}", "{pageCount}", "{total}"]) {
      expect(thai).toContain(token);
    }
    expect(
      formatWalletPageSummary(thai, { page: 2, pageCount: 14, total: 203 }),
    ).not.toMatch(/\{(page|pageCount|total)\}/);
  });
});

describe("i18n screen copy coverage — linked MyCashback conditions (#1209)", () => {
  const copy = [
    "MyCashback balance",
    "Subject to withdrawal conditions",
    "MyCashback withdrawal conditions",
    "Have at least 50 THB available in GoGoCash.",
    "Withdraw at least 25 THB from each balance; the MyCashback amount cannot exceed the GoGoCash amount.",
    "The available GoGoCash balance must cover the MyCashback amount, and the GoGoCash withdrawal must cover the fee.",
  ] as const;

  it("translates every condition to Thai", () => {
    expectAllTranslatedToThai(copy);
  });

  it("uses the founder-requested Thai balance and banner labels exactly", () => {
    expect(translateCopy("MyCashback balance", "th")).toBe(
      "ยอดเงินคงเหลือจาก MyCashback",
    );
    expect(translateCopy("MyCashback withdrawal conditions", "th")).toBe(
      "เงื่อนไขในการถอนยอดเงินจาก MyCashback",
    );
  });
});

// Brand names render identically in en/th (like "LINE"), so they are excluded from the translate check.
const BRAND_LABELS = new Set<string>([
  "GoGoPass",
  "GoGoTrack",
  "GoGoSpend",
  "GoGoCompare",
]);

describe("i18n screen copy coverage — AccountPageShell (shared chrome)", () => {
  it("translates the desktop profile rail labels to Thai", () => {
    // The rail renders the first 9 hub items; the rest are external legal/help links handled elsewhere.
    const railLabels = profileHubMenuItems
      .slice(0, 9)
      .map((item) => item.label)
      .filter((label) => !BRAND_LABELS.has(label));
    expectAllTranslatedToThai(railLabels);
  });

  it("translates the wallet hero card prose to Thai", () => {
    // Only AccountWalletHeroCard is rendered (by the profile screens). CashbackSummaryBreakdown +
    // webWalletSummaryMetrics are an unused export, so their copy is intentionally not keyed here.
    expectAllTranslatedToThai([
      "Accumulated cashback from GoGoCash",
      "Withdraw",
      "Profile avatar",
    ]);
  });
});

describe("i18n screen copy coverage — GoGoSpend", () => {
  it("translates migrate-hub and hand-add prose to Thai and Vietnamese", () => {
    // The per-app guideline lines moved to `spendImportApps.ts` when the three
    // cards became one picker; `spend-import-shelf` pins them there instead.
    const copy = [
      "Kasikorn and BAY rows come in that file. We never ask for a bank login.",
      "This app build cannot pick files yet. Update GoGoCash, or open in the browser.",
      "Share this month on LINE",
      "Share unlocks after 20 successful imports",
      "Could not open LINE to share this month.",
      "Add my GoGoCash purchases",
      "Could not add cashback purchases. Try again.",
      "Added purchases from your cashback history.",
      "No new cashback purchases to add.",
      "Shop this with cashback",
      "Compare next trip on GoGoCash",
      "Add by hand",
      "Amount in baht",
      "Note for this expense",
      "Save expense",
      "Import queued. Stay on this page — we will refresh the pie.",
      "Could not start the import. Try the file again.",
      "Expense saved.",
      "Could not save that expense. Try again.",
      "Track spending from MeowJot or Spendee.",
      "Open GoGoSpend",
      "This month in GoGoSpend",
      "GoGoSpend expenses",
      "GoGoSpend income",
      "That file is over 12 MB. Split the export into 12-month chunks.",
      "Import failed. Check it is a MeowJot, Spendee, or Money Lover file.",
      "Import finished. Your pie is up to date.",
      "An import is already running. Wait a moment, then try again.",
      "Import failed on our side. Try the same file again.",
      "That file could not be read. Export again from MeowJot, Spendee, or Money Lover.",
      "Import is still running. Stay here, or come back in a minute.",
      "No PromptPay QR on that photo. Try a clearer slip.",
      "That spreadsheet could not be read. Export XLSX or CSV.",
      "We could not read an amount from that slip photo. Try a clearer picture.",
    ] as const;
    expectAllTranslatedToThai(copy);
    /*
     * The spot-check used to pin the page's old lead line, which the import
     * picker replaced. It now pins the picker's own opening line — same purpose:
     * one exact translation, so a silent fallback to English cannot pass.
     */
    expect(translateCopy("Move your history", "th")).toBe("ย้ายประวัติของคุณ");
    expect(translateCopy("Move your history", "vi")).toBe(
      "Chuyển lịch sử của bạn",
    );
  });
});

describe("i18n screen copy coverage — CustomerMissingOrdersScreen", () => {
  it("translates all missing-orders prose copy to Thai", () => {
    expectAllTranslatedToThai([
      webMissingOrdersPage.title,
      webMissingOrdersPage.intro,
      webMissingOrdersPage.supportActionLabel,
      webMissingOrdersPage.clearActionLabel,
      webMissingOrdersPage.submitActionLabel,
      webMissingOrdersPage.faqTitle,
      ...webMissingOrdersPage.sections.map((s) => s.title),
      ...webMissingOrdersPage.sections.map((s) => s.help),
      ...webMissingOrdersPage.sections.flatMap((s) =>
        s.fields.map((f) => f.label),
      ),
      ...webMissingOrdersPage.sections.flatMap((s) =>
        s.fields.map((f) => f.helper),
      ),
      ...webMissingOrdersPage.bullets,
      // The pre-submit notice that replaced those bullets on the mobile screen.
      webMissingOrdersPage.submitNotice.title,
      ...webMissingOrdersPage.submitNotice.rules,
      webMissingOrdersPage.sectionTabs.create,
      webMissingOrdersPage.sectionTabs.review,
      ...webMissingOrdersPage.quickCards.map((c) => c.title),
      ...webMissingOrdersPage.quickCards.map((c) => c.accent),
      ...webMissingOrdersPage.faqs.flatMap((f) => [f.question, f.answer]),
      // The image field's value is an action label (not example data).
      "Add images",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerReferralScreen", () => {
  it("translates all referral prose copy to Thai", () => {
    expectAllTranslatedToThai([
      webReferralPage.title,
      // hero.alt / steps.alt describe English marketing banner PNGs (non-localized assets) — left in English.
      webReferralPage.earn.title,
      webReferralPage.earn.subtitle,
      webReferralPage.earn.shareTitle,
      webReferralPage.earn.inviteLinkLabel,
      webReferralPage.earn.socialTitle,
      webReferralPage.invitation.title,
      ...webReferralPage.invitation.tabs,
      ...webReferralPage.invitation.columns,
      webReferralPage.faq.title,
      ...webReferralPage.faq.items.flatMap((i) => [i.question, i.answer]),
      webReferralPage.faq.whenPaidAnswerV2,
      // Inline a11y + not-ready state literals
      "Copy referral link",
      "No referral activity yet",
      "Invite friends to start building referral activity.",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerMembershipScreen", () => {
  it("translates all membership prose copy to Thai", () => {
    expectAllTranslatedToThai([
      // memberBenefits (local const)
      "Up to ฿20 off two withdrawals each membership month",
      "20% boost for GoGoQuest",
      "20% boost for My Rating Score",
      // faqItems (local const)
      "What currency am I charged in?",
      "All membership charges are in Thai Baht (THB). The price you see is the price you pay.",
      "Can I cancel anytime?",
      "Use Manage subscription whenever you like. You keep access until the end of the paid period.",
      "When do member benefits start?",
      "Membership benefits start after checkout completes and follow the in-app eligibility rules.",
      "Does account deletion cancel my subscription?",
      "No. Deleting your GoGoCash account does not cancel App Store, Google Play, or web subscription billing. Manage or cancel the subscription first.",
      // hero + billing inline
      "Membership offer",
      "Go premium for less than a coffee a week.",
      "New members get 3 months free, then ฿49/month or ฿490/year:",
      "Choose your billing",
      "Same membership - pick monthly flexibility or annual savings.",
      "Billing period",
      "Monthly",
      "Billed monthly - cancel anytime",
      "Best value",
      "Annual",
      "~฿41/mo effective when billed yearly",
      "Online checkout isn't available right now. Please try again later.",
      "Finishing your current membership action…",
      "Checking your GoGoPass status…",
      "GoGoPass is active",
      "Your GoGoPass benefits are ready.",
      "Benefits are paused while we verify your membership. No new benefit will be spent until verification succeeds.",
      "Check membership status",
      "Manage subscription",
      "Could not open subscription management. Please try again.",
      "Pilot enrollment is currently full.",
      "GoGoPass enrollment opens after the current quest window. Check back soon.",
      "Purchase was cancelled. You can reopen checkout using the same reserved pilot seat.",
      "The store may have completed your purchase. Membership confirmation is still pending. Check membership status before trying again.",
      "We couldn't confirm whether the store completed this purchase. Check membership status before trying again.",
      "We couldn't check your GoGoPass status. Check again when your connection is available.",
      "Could not start GoGoPass checkout. Please try again.",
      "Starting secure checkout…",
      "Restore purchases",
      "Restoring…",
      "Get ฿490/year",
      "Start for ฿49/month",
      "Start free for 3 months — then ฿490/year",
      "Start free for 3 months — then ฿49/month",
      "3 months free, then ฿49/mo — cancel anytime",
      "3 months free, then ฿490/yr",
      "New members get 3 months free. After the trial, you are billed at the selected plan price in THB.",
      // perks
      "Withdrawal fee discounts",
      "Up to ฿20 off two withdrawals each membership month.",
      "Reward boosts",
      "GoGoQuest and My Rating Score earn a 20% lift.",
      "One pass, every platform",
      "Use the same GoGoCash account on iOS, Android, and web.",
      "Billing & membership FAQ",
      // webMembershipLanding savings + social proof (prose only; ฿ amounts/percentages are data)
      webMembershipLanding.savings.heading,
      webMembershipLanding.savings.subtitle,
      webMembershipLanding.savings.monthlyLine,
      webMembershipLanding.savings.annualLine,
      webMembershipLanding.savings.youSaveLabel,
      webMembershipLanding.savings.footnote,
      webMembershipLanding.socialProof.heading,
      webMembershipLanding.socialProof.subtitle,
      ...webMembershipLanding.socialProof.stats.map((s) => s.caption),
    ]);
  });
});

describe("i18n screen copy coverage — CustomerCreditScoreScreen", () => {
  it("translates all credit-score prose copy to Thai", () => {
    expectAllTranslatedToThai([
      // "My Rating Score" now resolves via the web `navCreditScore` th value (translated + re-synced).
      webCreditScorePage.title,
      webCreditScorePage.heroLabel,
      webCreditScorePage.progressTitle,
      webCreditScorePage.pointsToNextTier,
      webCreditScorePage.breakdownTitle,
      webCreditScorePage.completeSectionLabel,
      webCreditScorePage.todoSectionLabel,
      ...webCreditScorePage.completeRows.map((r) => r.label),
      ...webCreditScorePage.todoRows.map((r) => r.label),
      ...webCreditScorePage.todoRows.flatMap((r) =>
        "subLabel" in r ? [r.subLabel] : [],
      ),
      ...webCreditScorePage.todoRows.map((r) => r.cta),
      webCreditScorePage.benefitsTitle,
      webCreditScorePage.activeBenefitsLabel,
      webCreditScorePage.lockedBenefitsLabel,
      webCreditScorePage.comingSoonLabel,
      ...webCreditScorePage.activeBenefits.map((b) => b.label),
      ...webCreditScorePage.lockedBenefits.map((b) => b.label),
      ...webCreditScorePage.lockedBenefits.flatMap((b) =>
        "note" in b && b.note ? [b.note] : [],
      ),
      ...webCreditScorePage.comingBenefits.map((b) => b.label),
      webCreditScorePage.streakTitle,
      webCreditScorePage.streakSubtitle,
      webCreditScorePage.boostTitle,
      webCreditScorePage.boostBody,
      webCreditScorePage.boostCta,
      // Inline literals (statuses + streak month label)
      "Active",
      "Month",
      "In progress",
      "Locked",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerAgeVerificationScreen", () => {
  it("translates all age-verification prose copy to Thai", () => {
    // All copy lives in local PDPA consts in the screen; values reused from the web catalog's pdpa* keys.
    expectAllTranslatedToThai([
      "Age Verification",
      "To meet PDPA requirements and unlock the full service, enter your birth date below. You must be at least 20 years old to continue.",
      "Birth date",
      "Verify",
      "Use your real birth date. Access is available only for users who are at least 20 years old.",
      "Verification complete",
      "Please enter your birth date, then tap Verify.",
      "You must be at least 20 years old to continue.",
      // Persisted-verification states (the answer is stored on the user doc, so the screen can
      // report "already verified", the read/write in flight, and a failed save).
      "Checking your age verification…",
      "Your age is already verified. You will not be asked again.",
      "Saving your verification…",
      "We could not save your verification. Please try again.",
      "Verified birth date",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerFavoriteBrandsScreen", () => {
  it("translates all favorite-brands prose copy to Thai", () => {
    expectAllTranslatedToThai([
      webFavoriteBrandsPage.title,
      webFavoriteBrandsPage.hero.title,
      webFavoriteBrandsPage.hero.description,
      webFavoriteBrandsPage.hero.actionLabel,
      webFavoriteBrandsPage.hero.illustrationAlt,
      // hero.logoAlt is "GoGoCash" (brand) — excluded.
      webFavoriteBrandsPage.recentTitle,
      webFavoriteBrandsPage.favoritesTitle,
      webFavoriteBrandsPage.searchPlaceholder,
      webFavoriteBrandsPage.grabCouponLabel,
      webFavoriteBrandsPage.cashbackLabel,
      // Brand categories rendered in chips (brand names + cashback % are data).
      ...[
        ...new Set(webFavoriteBrandsPage.recentBrands.map((b) => b.category)),
      ],
      "Saved",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerWithdrawMethodScreen", () => {
  it("translates all withdraw-method prose copy to Thai", () => {
    // method account names / bank names / masked numbers are data, not translated.
    expectAllTranslatedToThai([
      webWithdrawMethodPage.title,
      webWithdrawMethodPage.heading,
      webWithdrawMethodPage.addLabel,
      webWithdrawMethodPage.defaultLabel,
      // Empty state, owner design 2026-08-12 — mobile-only copy, so its Thai
      // lives in mobile-overlay rather than the synced web catalog.
      webWithdrawMethodPage.emptyLine1,
      webWithdrawMethodPage.emptyLine2,
    ]);
  });
});

describe("i18n screen copy coverage — CustomerSubscriptionScreen", () => {
  it("translates all subscription prose copy to Thai", () => {
    // Copy lives in local consts (planCards, pageModels, inline). THB price strings are data.
    expectAllTranslatedToThai([
      "Stripe checkout is not enabled in this environment.",
      "GoGo Membership",
      "Billing period",
      "Pricing",
      "Monthly",
      "Annual",
      "Save ~16%",
      // pageModels
      "My Subscription",
      "Unlock GoGoPass",
      "Subscription",
      "Review secure checkout, billing portal, and subscription status from one place.",
      "Cashback rewards, exclusive partner deals, and priority support - all in one plan.",
      "GoGoPass memberships use Stripe checkout. Open the membership page to compare plans.",
      "View Plans",
      "View membership page",
      "View pricing",
      // plan benefits
      "Priority customer care",
      "Monthly warranty coupons",
      "Exclusive vouchers",
      "Best price",
      "Save ~16% vs paying monthly",
      "Same GoGoPass benefits",
      // plan CTAs (THB amounts kept inside the translated string)
      "Subscribe for 49 THB / month",
      "Subscribe for 490 THB / year",
      // status/billing panels
      "No active subscription",
      "Unlock GoGoPass to access exclusive benefits and manage future renewals from Billing.",
      "Change Plan",
      "Your subscription",
      "Status: No active subscription",
      "Billing portal access appears here after GoGoPass checkout creates a Stripe customer.",
      "Manage Subscription",
      // not-ready props
      "You do not have an active GoGoPass subscription yet.",
      "No subscription yet",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerAuthCallbackScreen", () => {
  it("translates all auth-callback state copy to Thai", () => {
    expectAllTranslatedToThai([
      "Signed in",
      "Sign-in link expired",
      "Sign-in failed",
      "Signing you in",
      "Your Firebase session was saved. Redirecting to GoGoCash.",
      "Open the latest sign-in link and try again.",
      "We couldn't finish signing you in. Open the latest sign-in link and try again.",
      "Saving your Firebase token and preparing your GoGoCash session.",
      "Back to sign in",
    ]);
  });
});

describe("i18n screen copy coverage — mobile/tablet home header greeting", () => {
  it("translates the nameless and named Hi templates and keeps the name placeholder", () => {
    expectAllTranslatedToThai(["Hi!", "Hi {name}!"]);
    expect(translateCopy("Hi {name}!", "th")).toContain("{name}");
    expect(translateCopy("Hi {name}!", "vi")).toContain("{name}");
  });
});

describe("i18n screen copy coverage — home GoGoLink paste lead", () => {
  it("translates Paste link to earn Cashback into Thai and Vietnamese", () => {
    expect(translateCopy("Paste link to earn Cashback", "th")).toBe(
      "วางลิงก์เพื่อรับเงินคืน",
    );
    expect(translateCopy("Paste link to earn Cashback", "vi")).toBe(
      "Dán link để nhận hoàn tiền",
    );
  });
});

describe("i18n screen copy coverage — CustomerLinkCashbackScreen", () => {
  it("translates all link-cashback prose copy to Thai", () => {
    // goGoCashImageLabel ("GoGoCash") + myCashbackImageAlt ("MyCashBack") are brand names — excluded.
    expectAllTranslatedToThai([
      webLinkMyCashbackIntro.title,
      webLinkMyCashbackIntro.subtitle,
      webLinkMyCashbackIntro.cardTitle,
      webLinkMyCashbackIntro.cardDescription,
      webLinkMyCashbackIntro.skipLabel,
      webLinkMyCashbackIntro.linkAccountLabel,
      "MyCashback sign in reference",
      "Link MyCashback intro",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerProfileScreen", () => {
  it("translates all profile prose copy to Thai", () => {
    expectAllTranslatedToThai([
      "Personal Information",
      "My Rating Score",
      "Withdraw Methods",
      "Account Setting",
      "My Wallet",
      "Missing Orders",
      "Favorite Brands",
      "GoGoQuest History",
      "Age Verification",
      "Consent Preferences",
      "Privacy Notice",
      "Terms of Service",
      "Help Center",
      "Connect with GoGoCash",
      "Complete your profile setup to unlock account actions.",
      "No profile details yet",
      "Profile",
      "Log Out",
      "Log out of GoGoCash?",
      "This clears your saved session on this device before returning to sign in.",
      "Cancel",
      "Logging out",
      "Log out",
      "Open referral page",
      "Invite your Friends",
      "Copy Link",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerProfileOffersScreen", () => {
  it("translates all profile-offers prose copy to Thai", () => {
    expectAllTranslatedToThai([
      "Activate cashback offers to see your personal offer links here.",
      "No activated offers yet",
      "My Offer",
      "Activated cashback offers from your GoGoCash account, including each deeplink and created date.",
      "Copy Link",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerProfilePhoneScreen", () => {
  it("translates all profile-phone prose copy to Thai", () => {
    expectAllTranslatedToThai([
      "Verify Phone",
      "Link Your Phone Number",
      "Add a verified phone number to this account. Your current sign-in method will stay connected.",
      "Mobile Number",
      "Thailand (TH)",
      "Enter a Thai mobile number that you own.",
      "Invalid phone number",
      "We will send a verification code to confirm your number.",
      "Back",
      "Continue",
      "Sending...",
      "Verification Code",
      "Enter the code we sent",
      "We sent a verification code to {phone}.",
      "Linking...",
      "Didn't receive a code? Go back and request a new one.",
      "Start again",
      "This verification attempt expired. Start phone verification again.",
      "That code is invalid or expired. Check the code or request a new one.",
      "This phone number is already linked to another account. Keep using your original sign-in method or contact support.",
      "We couldn't link this phone to your account. Keep using your original sign-in method and try again, or contact support.",
      "Your sign-in session expired. Sign in again with your original method, then return to Profile > Verify Phone.",
      "We couldn't finish linking your phone. Please try again. Your original sign-in still works.",
      "Phone verification isn't available in this app build yet. Open GoGoCash in your web browser to link your number.",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerAccountSettingsScreen", () => {
  it("translates all account-settings prose copy to Thai", () => {
    expectAllTranslatedToThai([
      "Account Settings",
      "Appearance",
      "System follows your phone or browser setting.",
      "System default",
      "Light",
      "Dark",
      "Navigation bar",
      "Choose 3 tabs or 5. Hidden items stay in Profile.",
      "Country default",
      "3 tabs",
      "5 tabs",
      "Your Subscription",
      "Review your GoGoPass plan, restore purchases, or manage an active subscription.",
      "Open GoGoPass",
      "Deleting your GoGoCash account does not cancel App Store, Google Play, or web subscription billing. Manage or cancel GoGoPass first.",
      "Manage subscription before deleting",
      "We could not verify whether GoGoPass billing is active. Account deletion does not cancel a store or web subscription; check GoGoPass before continuing.",
      "Check GoGoPass before deleting",
      "Checking subscription status…",
      "Receive Notifications about Updates",
      "Coming soon",
      "Notifications via Line",
      "Notifications via Email",
      "Join our Community",
      "Join Us on",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerPrivacyCenterScreen", () => {
  it("translates all privacy-center prose copy to Thai", () => {
    expectAllTranslatedToThai([
      "Privacy center",
      "Consent preferences",
      "We collect this information for the stated purpose under PDPA. See Privacy Notice for details.",
      "Get the full GoGoCash experience",
      "Optional consents let us personalize offers, measure what works, and improve session quality—so cashback and rewards work smoothly for you.",
      "Accept all optional consents",
      "All optional consents are already on.",
      "One tap enables marketing, analytics, and session replay. You can turn any item off below.",
      "Optional data uses",
      "Off",
      "On",
      "Marketing analytics",
      "Google Analytics and advertising measurement cookies for campaign performance. Separate from product analytics.",
      "Analytics",
      "Helps us fix bugs, improve flows, and understand feature usage in aggregate.",
      "Session replay",
      "Masked recordings of web sessions help us diagnose friction. Never enabled on money or KYC screens.",
      "Not offered yet — we do not record a consent decision for this use.",
      "B2B aggregated insights",
      "Anonymous or aggregated trends shared with merchants and partners to improve programs.",
      "Cashback tracking (required for service)",
      "Always on",
      "We track eligible purchases and cashback while your account is active so we can credit rewards and meet merchant agreements. This is not optional while you use the service.",
    ]);
  });
});

describe("i18n screen copy coverage — CustomerPrivacyNoticeScreen", () => {
  it("translates the privacy-policy article label to Thai", () => {
    // Body is rendered from a bulk markdown document (data) parsed at runtime — out of tc() scope.
    expectAllTranslatedToThai(["Privacy Notice"]);
  });
});

/**
 * #2245 — the referral and email sign-up-code copy from #2208 and #2212. None
 * of these screens had a case here, which is exactly why the full suite stayed
 * green while five strings shipped English-only to a Thai-first market.
 *
 * Vietnamese is asserted alongside Thai for this block. The rest of this file
 * checks Thai only, so a vi gap elsewhere is still invisible — worth widening,
 * but widening it wholesale would fail on the vi catalog's existing 77-key
 * shortfall rather than on anything this change introduced.
 */
function expectAllTranslatedToThaiAndVietnamese(
  strings: readonly string[],
): void {
  expect(strings.filter((s) => translateCopy(s, "th") === s)).toEqual([]);
  expect(strings.filter((s) => translateCopy(s, "vi") === s)).toEqual([]);
}

describe("i18n screen copy coverage — Daily Bonus card", () => {
  it("translates Daily Bonus prose to Thai and Vietnamese", () => {
    expectAllTranslatedToThaiAndVietnamese([
      "Daily Bonus",
      "Watch a short video for bonus coins. Up to {count} a day.",
      "Watch now",
      "{remaining} left today",
      "Come back tomorrow",
      "Loading ad…",
      "Sign in to watch",
      "No ad right now. Try again in a moment.",
      "Watch the whole video to get coins.",
      "We're confirming your coins. They'll show up shortly.",
      "You earned bonus coins.",
      "Could not play the ad. Please try again.",
      "Bonus ads are not available on this build.",
    ]);
  });
});

describe("i18n screen copy coverage — name your inviter after sign-up", () => {
  it("translates the post-signup card and the Referral page row", () => {
    expectAllTranslatedToThaiAndVietnamese(Object.values(NAME_INVITER_COPY));
  });
});

describe("i18n screen copy coverage — referral invite and email sign-up codes", () => {
  it("translates the invite card, resend controls and breakout toast", () => {
    expectAllTranslatedToThaiAndVietnamese([
      "{name} invited you",
      "{name}'s profile picture",
      "Send again in {seconds}s",
      "Send the code again",
      "No code yet? Check your spam folder, then send it again — the newest code is the one that works.",
      "Joined",
      "Opening Safari to finish with {provider}",
    ]);
  });
});

/**
 * v2 Home engagement surfaces (plan 2026-09-27-v2-engagement, I-i18n). Each
 * surface keeps its strings in one copy module, so these cases walk the whole
 * module rather than a hand-picked list: a string added to a module without a
 * Thai and a Vietnamese line fails here instead of rendering English.
 *
 * A translation must also keep every `{placeholder}` from the English, or
 * `formatCopyValues` has nowhere to put the server's number or time.
 */
const LOCALE_INVARIANT_COPY: ReadonlySet<string> = new Set([
  // A bare points figure reads the same in every locale. It still needs a
  // catalog entry, so the lookup is asserted by key instead of by change.
  "+{points}",
]);

function copyPlaceholders(text: string): string[] {
  return (text.match(/\{[a-zA-Z0-9_]+\}/g) ?? []).sort();
}

function expectEngagementCopyTranslated(strings: readonly string[]): void {
  for (const locale of ["th", "vi"] as const) {
    const englishFallback = strings.filter((english) => {
      if (!LOCALE_INVARIANT_COPY.has(english)) {
        return translateCopy(english, locale) === english;
      }
      const key = EN_VALUE_TO_KEY.get(english);
      return key === undefined || MESSAGES[locale][key] !== english;
    });
    expect(englishFallback, `${locale} falls back to English`).toEqual([]);
    const lostPlaceholders = strings.filter(
      (english) =>
        copyPlaceholders(translateCopy(english, locale)).join() !==
        copyPlaceholders(english).join(),
    );
    expect(lostPlaceholders, `${locale} drops a placeholder`).toEqual([]);
  }
}

describe("i18n screen copy coverage — v2 Home engagement", () => {
  it("translates every Daily Rewards card and rules-sheet string to Thai and Vietnamese", () => {
    expectEngagementCopyTranslated([
      ...Object.values(DAILY_REWARDS_COPY),
      ...Object.values(DAILY_REWARDS_SHARED_COPY),
    ]);
  });

  it("translates every More from GoGoCash feed string to Thai and Vietnamese", () => {
    // "Back to top" is the pill that appears with the feed.
    expectEngagementCopyTranslated([...MORE_FEED_COPY_KEYS, "Back to top"]);
  });

  it("translates every Flash Sale bar and page string to Thai and Vietnamese", () => {
    expectEngagementCopyTranslated(FLASH_SALE_COPY_STRINGS);
  });

  it("translates every floating widget string to Thai and Vietnamese", () => {
    expectEngagementCopyTranslated(Object.values(FLOATING_WIDGET_COPY));
  });

  it("uses one Thai spelling for the See all promotions button on both surfaces", () => {
    expect(translateCopy("See all promotions", "th")).toBe("ดูโปรโมชันทั้งหมด");
    expect(translateCopy("See all promotions", "vi")).toBe("Xem tất cả khuyến mãi");
  });
});

describe("i18n screen copy coverage — in-app support chat entries (S13)", () => {
  it("translates the Me row, the FAQs footer and the claim / withdrawal entries", () => {
    expectAllTranslatedToThaiAndVietnamese([
      "Help & chat",
      "Still need help?",
      "Ask GoGoCash Support here in the app.",
      "Chat with us",
      "Need a hand?",
      "Ask GoGoCash Support about this withdrawal.",
      "Chat with us about this claim",
      "Chat with us about this withdrawal",
    ]);
  });
});

describe("i18n screen copy coverage — support thread welcome header (v2)", () => {
  it("translates the new-conversation welcome to Thai and Vietnamese", () => {
    expectAllTranslatedToThaiAndVietnamese([
      "How can we help?",
      "Pick a topic or type your question. We reply right here.",
      "Support hours: {hours}",
    ]);
  });
});
