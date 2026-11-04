import type { CustomerAccountResourceStatus } from "@mobile/account/customerAccountResource";
import type { TopBrandCard } from "@mobile/account/topBrandResource";
import type { PayoutMethodTab } from "@mobile/api/backendIntegrationScope";
import { webLocaleRegionPanel } from "@mobile/design/webDesignParity";

/**
 * "How GoGoCash works" (design C1, owner 2026-10-24): one page a member can
 * open at any time to learn the three steps, not only on first launch.
 *
 * Pure on purpose: the screen and the entry points only wire these rules to
 * hooks, and every rule here is a table row in `how-it-works-model.test.ts`.
 */
export const HOW_IT_WORKS_ROUTE = "/how-it-works";

/**
 * PostHog UI flag for the ENTRY POINTS (FAQs row, store page link, the last
 * onboarding card, the wallet). Default "off": the owner turns it on. The route
 * itself stays reachable so a link shared during testing still opens.
 */
export const HOW_IT_WORKS_FLAG_KEY = "how-it-works-v1";
export const HOW_IT_WORKS_FLAG_VARIANTS = ["off", "on"] as const;
export type HowItWorksFlag = (typeof HOW_IT_WORKS_FLAG_VARIANTS)[number];
export const HOW_IT_WORKS_FLAG_DEFAULT: HowItWorksFlag = "off";

/** The store list: Explore Brands, the same page Home's "See all" opens. */
export const HOW_IT_WORKS_STORE_LIST_HREF = "/brand";

/** Logos in step one's store window (as drawn, owner 2026-11-04). */
export const HOW_IT_WORKS_LOGO_COUNT = 4;

/**
 * Every line the page and its entry points can render. Each string is English
 * AND the translation key (`tc()`), so `how-it-works-model.test.ts` pins a Thai
 * and a Vietnamese entry for each one.
 */
export const HOW_IT_WORKS_COPY = {
  title: "How GoGoCash works",
  back: "Back",
  heading: "Earn cashback in 3 steps",
  subheading: "It works the same way at every store.",
  step1Title: "Pick a store in GoGoCash",
  step1Body: "Search or browse. Every store shows its cashback rate.",
  popularIn: "Popular in {country}",
  seeAllStores: "See all stores",
  step2Title: "Tap Shop now, then buy as usual",
  step2Body: "We open the store and track your order. Finish buying in the same visit.",
  step2Rule: "One click earns cashback on one order. For your next order, tap Shop now again.",
  step3Title: "Watch it land, then withdraw",
  // The brand decides, not GoGoCash (owner 2026-11-04).
  step3Body: "The brand confirms your cashback, and you follow it in GoGoCash.",
  goodToKnow: "Good to know",
  confirmTime: "How long confirming takes depends on each brand. Each store page shows it.",
  // Terms of Use 5.4: a cancelled, returned or refunded purchase has its cashback reversed.
  cancelled: "Cancelled or returned orders don't earn cashback. A partial return lowers the amount.",
  takeBack: "A brand can take cashback back even after confirming it. If your balance is short, it comes off your next cashback. You never pay it back.",
  otherLinks: "Don't click another affiliate's link or use a discount code from elsewhere before you pay.",
  noCashbackItems: 'Some items earn no cashback, such as bill payments. See each store\'s "Rates and terms".',
  travel: "For stays and tickets, the brand confirms after you stay or travel.",
  // The brand's legal reservation, worded on the owner's Traveloka model (2026-11-04).
  reserve: "Each brand reserves the right to change cashback rates, terms and conditions, or suspend promotions without prior notice.",
  goLink: "Found it somewhere else? Paste the link into GoGoLink.",
  findStore: "Find a store",
  // Entry points.
  faqsRow: "How GoGoCash works",
  shopLink: "How cashback works",
  onboardingLink: "How it works",
  // Home and Profile, so the rules never feel hidden (owner 2026-11-04).
  homeStrip: "Things to know before you shop",
  profileShortcut: "Cashback rules",
} as const;

/**
 * Step three's payout sentence, worded like the onboarding payouts card
 * ("Bank transfer, PromptPay or a crypto wallet") but only naming the rails this
 * build and market offer, as the Add payout method screen decides them
 * (`resolvePayoutMethodTabs`): the real app hides the crypto wallet outside
 * MiniPay, and a stablecoin-only market offers the crypto wallet alone.
 */
export const HOW_IT_WORKS_PAYOUT_COPY = {
  all: "Then withdraw by bank transfer, PromptPay or a crypto wallet.",
  noCrypto: "Then withdraw by bank transfer or PromptPay.",
  cryptoOnly: "Then withdraw to a crypto wallet.",
} as const;

export const HOW_IT_WORKS_COPY_LIST: readonly string[] = [
  ...new Set([...Object.values(HOW_IT_WORKS_COPY), ...Object.values(HOW_IT_WORKS_PAYOUT_COPY)]),
];

export function resolveHowItWorksPayoutLine(tabs: readonly PayoutMethodTab[]): string | null {
  const fiat = tabs.includes("bank") || tabs.includes("promptpay");
  const crypto = tabs.includes("crypto");
  if (fiat && crypto) return HOW_IT_WORKS_PAYOUT_COPY.all;
  if (fiat) return HOW_IT_WORKS_PAYOUT_COPY.noCrypto;
  if (crypto) return HOW_IT_WORKS_PAYOUT_COPY.cryptoOnly;
  return null;
}

export type HowItWorksStoreRow =
  | { readonly kind: "loading" }
  | { readonly kind: "empty" }
  | { readonly kind: "ready"; readonly stores: readonly TopBrandCard[] };

/**
 * Step one's logo row. A store without a logo would draw an empty tile that
 * reads as a placeholder, so it is left out. While the catalog is still loading
 * the row is a neutral skeleton; once it has answered with nothing (or failed),
 * there is no row at all — never a stand-in that looks like a store.
 */
export function resolveHowItWorksStoreRow(
  status: CustomerAccountResourceStatus,
  brands: readonly TopBrandCard[],
): HowItWorksStoreRow {
  const stores = brands.filter((brand) => brand.logoUri.trim().length > 0).slice(0, HOW_IT_WORKS_LOGO_COUNT);
  if (stores.length > 0) return { kind: "ready", stores };
  if (status === "loading") return { kind: "loading" };
  return { kind: "empty" };
}

/** The English name of a catalog country for the caption, or null for a market the chrome does not list. */
export function resolveHowItWorksCountryName(code: string): string | null {
  const normalized = code.trim().toUpperCase();
  return webLocaleRegionPanel.regions.find((region) => region.code === normalized)?.label ?? null;
}
