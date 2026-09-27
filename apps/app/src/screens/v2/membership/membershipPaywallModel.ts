import {
  isGoGoPassValuePreviewAboveMonthlyPrice,
  isSafeGoGoPassManagementUrl,
  normalizeGoGoPassStore,
  resolveGoGoPassPlanChangeScope,
  type GoGoPassAdmissionReason,
  type GoGoPassBenefitsSummary,
  type GoGoPassClientPlatform,
  type GoGoPassStore,
  type GoGoPassValuePreview,
  type HiddenLiveFeatureState,
} from "@gogocash/contracts";

import type { GoGoPassSubscriptionStatus } from "@mobile/billing/api";
import type { GoGoPassBillingPeriod } from "@mobile/billing/revenuecatClient.types";
import type {
  GoGoPassPurchasePhase,
  GoGoPassUiErrorCode,
  GoGoPassUnavailableReason,
} from "@mobile/billing/useGoGoPassPurchase";
import { dateLocaleFor } from "@mobile/i18n/dateLocale";
import type { StatusToneId } from "@mobile/theme/v2Tokens";

import type {
  MembershipIsoPeriod,
  MembershipStoreOffering,
  MembershipStorePlan,
} from "./membershipOffering";

/*
 * v2 `/membership` paywall and manage view (brief section 3): every decision
 * the screen makes, as pure functions of the server status, the purchase
 * hook's state and the store offering. The components only lay these out.
 *
 * Product-truth rules enforced here, not in JSX:
 *  - Prices, currency and trials come from the store offering only.
 *  - Benefit numbers come from the server's GoGoPass config, with the
 *    long-published defaults only when the status omits them.
 *  - Savings are either the store's own "12 x monthly - annual" arithmetic or
 *    the member's real history (value preview), never an estimate or "up to".
 *  - The server's admission reason decides every closed state; the client
 *    never opens checkout the server did not admit.
 *  - No steering (brief section 4): on iOS and Android the only way to pay or
 *    manage is this platform's store. A Web Billing subscriber on a phone is
 *    told it is managed elsewhere, with no link, button or "website" pointer.
 */

export type MembershipTranslate = (
  english: string,
  values?: Readonly<Record<string, string | number>>,
) => string;

export type MembershipLocale = string;

export function resolveMembershipPlatform(os: string): GoGoPassClientPlatform {
  return os === "ios" || os === "android" ? os : "web";
}

// ---------------------------------------------------------------------------
// Which state the screen is in
// ---------------------------------------------------------------------------

export type MembershipOfferingState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly offering: MembershipStoreOffering };

/**
 * The purchase hook's codes plus `payment_pending` (a Play purchase waiting on
 * a slow payment method), which the native purchase slice reports.
 */
export type MembershipErrorCode = GoGoPassUiErrorCode | "payment_pending";

export type MembershipLastAction = "manage" | "purchase" | "restore" | "status";

export type MembershipBlockedReason =
  | "not_open"
  | "pilot_full"
  | "reconciling"
  | "sales_closed"
  | "unavailable";

export type MembershipManageRoute =
  /** RevenueCat Customer Center, which routes to this platform's store. */
  | "customer_center"
  /** The management URL the server verified (Web Billing, or a store page). */
  | "management_url"
  /** Bought on the other platform's store: say where, offer no button. */
  | "other_store"
  /**
   * Web Billing, seen from the iOS or Android app: an unlinked note only. The
   * native app never links out to the web page (App Store 3.1.1, Play
   * Payments policy; brief section 4, TH is IAP / Play Billing only).
   */
  | "web_elsewhere"
  | "none";

/**
 * Why an active membership has its benefits off:
 *  - `verification`: the server's store verification is missing or older than
 *    its freshness window, so benefits stop until the next pull. A status
 *    check can clear it.
 *  - `trial`: a free trial verified moments ago and still off: the server's
 *    trial policy grants this trial nothing (2+ net refunds, or trial
 *    benefits switched off), or it is the App Review sandbox on a store
 *    trial. No status check changes it, so the line only says the benefits
 *    don't apply during the trial.
 *  - `not_applied`: a paid period verified moments ago and still off, which
 *    no status check changes. That is the App Review sandbox account (owner
 *    decision 8: its purchase shows active, money benefits hard-off); any
 *    other cause is a server configuration problem, not a pending
 *    verification.
 */
export type MembershipBenefitsPause = "not_applied" | "trial" | "verification";

export type MembershipActiveView = {
  /** Null when benefits are on. */
  readonly benefitsPause: MembershipBenefitsPause | null;
  readonly benefitsReady: boolean;
  readonly billingIssue: boolean;
  /** Auto-renew is off: benefits last until this instant. */
  readonly endsAt: string | null;
  readonly kind: "active";
  readonly manage: MembershipManageRoute;
  readonly managementUrl: string | null;
  readonly platform: GoGoPassClientPlatform;
  readonly renewsAt: string | null;
  readonly store: GoGoPassStore | null;
  readonly trialEndsAt: string | null;
  /**
   * The one trial fee waiver the server's trial-benefit policy still grants
   * (`trialFeeWaiverAllowance === 1`), with the caps to state it. Null when
   * the server sent no allowance, 0 (used or barred), or a count the trial
   * line cannot state exactly.
   */
  readonly trialWaiver: MembershipTrialWaiverTerms | null;
};

/** The trial fee waiver as the server's allowance grants it, with its caps. */
export type MembershipTrialWaiverTerms = {
  /** The server's `trialFeeWaiverAllowance`. */
  readonly allowance: number;
  readonly capThb: number;
  readonly paidWaiversPerMonth: number;
};

export type MembershipView =
  | { readonly kind: "loading" }
  | { readonly kind: "status_error" }
  | MembershipActiveView
  | { readonly kind: "active_elsewhere"; readonly store: GoGoPassStore | null }
  | { readonly kind: "not_available_here" }
  | { readonly kind: "not_in_region" }
  | { readonly kind: "terms_required" }
  | {
      readonly kind: "blocked";
      readonly opensAt: string | null;
      readonly reason: MembershipBlockedReason;
    }
  | { readonly kind: "checkout_unavailable" }
  /** A store or status operation failed; the error notice says what to do. */
  | { readonly kind: "operation_error" }
  | { readonly kind: "store_unavailable" }
  | { readonly kind: "offering_loading" }
  | { readonly kind: "purchasable"; readonly offering: MembershipStoreOffering };

/**
 * The market's app-chrome `feature.gogopass` answer (brief section 9): the
 * runtime hide, the country gate and the rollout cohort gate. `pending` means
 * the market has not answered yet.
 */
export type MembershipChromeGate = "hidden" | "live" | "pending";

/**
 * `gogopass` is the market's real answer (network or last good) or null when
 * there is none (`useGoGoPassChromeAnswer`). The compiled default is "live",
 * so it never counts: a settled request with no answer (offline or slow cold
 * start, no last good) is closed for non-members. Only a real "live" opens
 * checkout; a real "hidden" applies at once. Active members are not gated.
 */
export function resolveMembershipChromeGate(input: {
  readonly gogopass: HiddenLiveFeatureState | null;
  readonly settled: boolean;
}): MembershipChromeGate {
  if (input.gogopass === "hidden") return "hidden";
  if (!input.settled) return "pending";
  return input.gogopass === "live" ? "live" : "hidden";
}

export type MembershipViewInput = {
  readonly canPurchase: boolean;
  readonly chromeGate: MembershipChromeGate;
  readonly inLineMiniApp: boolean;
  /** Epoch ms, to judge how fresh the server's verification is. */
  readonly now: number;
  readonly offering: MembershipOfferingState;
  readonly phase: GoGoPassPurchasePhase;
  readonly platform: GoGoPassClientPlatform;
  readonly status: GoGoPassSubscriptionStatus | null;
  readonly supportsManageSubscription: boolean;
  readonly unavailableReason: GoGoPassUnavailableReason | null;
};

function isDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

/**
 * The server's benefit freshness rule (brief section 5: "the benefit freshness
 * rule (24h)"; `GOGOPASS_ENTITLEMENT_FRESHNESS_MS` in the API): benefits stop
 * when the last store verification is older than this.
 */
const BENEFIT_VERIFICATION_FRESHNESS_MS = 24 * 60 * 60 * 1000;

function resolveBenefitsPause(
  status: GoGoPassSubscriptionStatus,
  now: number,
): MembershipBenefitsPause | null {
  if (status.benefits?.active === true) return null;
  const verifiedAt = isDate(status.lastVerifiedAt) ? Date.parse(status.lastVerifiedAt) : null;
  // Only an explicit "off" with a fresh verification is not a verification
  // pause. A missing summary or a stale or missing verification keeps the
  // pause and its status check, as before.
  const settledOff =
    status.benefits?.active === false &&
    verifiedAt !== null &&
    verifiedAt > now - BENEFIT_VERIFICATION_FRESHNESS_MS;
  if (!settledOff) return "verification";
  return status.periodType === "trial" ? "trial" : "not_applied";
}

function resolveActiveView(
  status: GoGoPassSubscriptionStatus,
  platform: GoGoPassClientPlatform,
  supportsManageSubscription: boolean,
  now: number,
): MembershipActiveView {
  const scope = resolveGoGoPassPlanChangeScope(status.store, platform);
  const managementUrl = isSafeGoGoPassManagementUrl(status.managementUrl)
    ? status.managementUrl
    : null;
  const manage: MembershipManageRoute =
    scope === "other_store"
      ? "other_store"
      : scope === "web" && platform !== "web"
        ? "web_elsewhere"
        : scope === "this_store" && supportsManageSubscription
          ? "customer_center"
          : (scope === "this_store" || scope === "web") && managementUrl
            ? "management_url"
            : "none";
  const periodEnd = isDate(status.currentPeriodEnd)
    ? status.currentPeriodEnd
    : null;
  const trial = status.periodType === "trial";
  return {
    benefitsPause: resolveBenefitsPause(status, now),
    benefitsReady: status.benefits?.active === true,
    billingIssue: status.billingIssue === true,
    endsAt: status.willRenew === false ? periodEnd : null,
    kind: "active",
    manage,
    managementUrl: manage === "management_url" ? managementUrl : null,
    platform,
    renewsAt: !trial && status.willRenew === true ? periodEnd : null,
    store: normalizeGoGoPassStore(status.store) ?? null,
    trialEndsAt: trial ? periodEnd : null,
    trialWaiver: trial ? trialWaiverTerms(status.trialFeeWaiverAllowance, status.benefits) : null,
  };
}

function viewForAdmission(
  reason: GoGoPassAdmissionReason,
  status: GoGoPassSubscriptionStatus,
): MembershipView {
  switch (reason) {
    case "not_in_region":
      return { kind: "not_in_region" };
    case "terms_required":
      return { kind: "terms_required" };
    case "already_active_other_store":
      return {
        kind: "active_elsewhere",
        store: normalizeGoGoPassStore(status.store) ?? null,
      };
    case "sales_closed":
      return { kind: "blocked", opensAt: null, reason: "sales_closed" };
    case "pilot_capacity_reached":
      return { kind: "blocked", opensAt: null, reason: "pilot_full" };
    case "purchase_not_open":
      return {
        kind: "blocked",
        opensAt: isDate(status.purchaseOpensAt) ? status.purchaseOpensAt : null,
        reason: "not_open",
      };
    case "purchase_reconciliation_pending":
      return { kind: "blocked", opensAt: null, reason: "reconciling" };
    case "manual_membership_conflict":
    case "pilot_not_invited":
    case "quest_incompatible":
    case "tier_unavailable":
    case "unavailable":
      return { kind: "blocked", opensAt: null, reason: "unavailable" };
  }
}

function viewForUnavailableReason(
  reason: GoGoPassUnavailableReason | null,
): MembershipView {
  switch (reason) {
    case "status_loading":
      return { kind: "loading" };
    case "operation_in_progress":
      return { kind: "blocked", opensAt: null, reason: "reconciling" };
    case "pilot_closed":
      return { kind: "blocked", opensAt: null, reason: "pilot_full" };
    case "launch_scheduled":
      return { kind: "blocked", opensAt: null, reason: "not_open" };
    case "sdk_unconfigured":
      return { kind: "checkout_unavailable" };
    default:
      return { kind: "blocked", opensAt: null, reason: "unavailable" };
  }
}

function viewForOffering(offering: MembershipOfferingState): MembershipView {
  if (offering.kind === "idle" || offering.kind === "loading") {
    return { kind: "offering_loading" };
  }
  if (offering.kind === "error") return { kind: "store_unavailable" };
  if (!offering.offering.monthly && !offering.offering.annual) {
    return { kind: "store_unavailable" };
  }
  return { kind: "purchasable", offering: offering.offering };
}

export function resolveMembershipView(input: MembershipViewInput): MembershipView {
  const { status } = input;
  if (input.phase === "loading") return { kind: "loading" };
  if (!status) return { kind: "status_error" };

  // A paying member always gets the manage view, wherever they bought and
  // whatever the sales gates say: honouring paid members is never gated.
  if (status.isActive === true) {
    return resolveActiveView(
      status,
      input.platform,
      input.supportsManageSubscription,
      input.now,
    );
  }

  // Thailand storefront only; the LINE MINI App stays hidden until LINE's
  // payment policy is checked (owner decision 5).
  if (input.inLineMiniApp) return { kind: "not_available_here" };

  // The market's app-chrome gate is off (rollback, country or cohort gate):
  // a deep link, push or campaign to /membership must not reopen sales.
  if (input.chromeGate === "hidden") {
    return { kind: "blocked", opensAt: null, reason: "unavailable" };
  }

  // The store sheet is open: keep the plan card (its CTA shows busy) rather
  // than flash a closed state while the hook reports an operation in flight.
  const storeSheetOpen =
    (input.phase === "purchasing" || input.phase === "restoring") &&
    input.offering.kind === "ready";
  if (input.canPurchase || storeSheetOpen) {
    return input.chromeGate === "live"
      ? viewForOffering(input.offering)
      : { kind: "offering_loading" };
  }

  const admission =
    status.admissionReason ?? status.purchaseBlockedReason ?? null;
  if (admission) return viewForAdmission(admission, status);
  // The hook reports every failed operation as a status error. The specific
  // notice (unconfirmed purchase, restore, management) carries the remedy, so
  // do not also claim that checkout is unavailable.
  if (input.phase === "error") return { kind: "operation_error" };
  return viewForUnavailableReason(input.unavailableReason);
}

// ---------------------------------------------------------------------------
// Dates and store names
// ---------------------------------------------------------------------------

/**
 * A day in the reader's language on the Bangkok calendar. GoGoPass is sold on
 * the Thai storefront and the server schedules in Asia/Bangkok, so a date must
 * not move a day for a member whose phone is set to another zone.
 */
export function formatMembershipDay(
  iso: string | null | undefined,
  locale: MembershipLocale,
): string | null {
  if (!isDate(iso)) return null;
  try {
    return new Date(iso).toLocaleDateString(dateLocaleFor(locale), {
      day: "numeric",
      month: "short",
      timeZone: "Asia/Bangkok",
      year: "numeric",
    });
  } catch {
    return iso.slice(0, 10);
  }
}

/** Store brand names are proper nouns: never translated. */
function storeName(store: GoGoPassStore | null): string | null {
  if (store === "app_store") return "App Store";
  if (store === "play_store") return "Google Play";
  return null;
}

function platformStoreName(platform: GoGoPassClientPlatform): string | null {
  if (platform === "ios") return "App Store";
  if (platform === "android") return "Google Play";
  return null;
}

// ---------------------------------------------------------------------------
// Store amounts
// ---------------------------------------------------------------------------

const MICROS_PER_MINOR = 10_000;

function groupDigits(digits: string, separator: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, separator);
}

/**
 * Format `amountMicros` exactly the way the store formatted `template`
 * (symbol, its position, separators, decimal places), so a figure derived from
 * store prices reads like the prices beside it. Deliberately Intl-free: older
 * Android engines ship without full Intl. Returns null rather than guess when
 * the template does not match its own price.
 */
export function formatLikeStorePrice(
  template: string,
  templateMicros: number,
  amountMicros: number,
): string | null {
  if (
    !Number.isSafeInteger(templateMicros) ||
    !Number.isSafeInteger(amountMicros) ||
    templateMicros < 0 ||
    amountMicros < 0 ||
    templateMicros % MICROS_PER_MINOR !== 0 ||
    amountMicros % MICROS_PER_MINOR !== 0
  ) {
    return null;
  }
  const match = /\d(?:[\d.,'\s  ]*\d)?/.exec(template);
  if (!match) return null;
  const token = match[0];
  const digits = token.replace(/\D/g, "");
  const templateMinor = templateMicros / MICROS_PER_MINOR;
  const templateWhole = String(Math.floor(templateMinor / 100));
  const templateFraction = String(templateMinor % 100).padStart(2, "0");

  let decimals: 0 | 2;
  let decimalSeparator = "";
  if (digits === templateWhole) {
    decimals = 0;
  } else if (digits === `${templateWhole}${templateFraction}`) {
    decimals = 2;
    decimalSeparator = token.charAt(token.length - 3);
    if (/\d/.test(decimalSeparator)) return null;
  } else {
    return null;
  }

  const wholePart = decimals === 2 ? token.slice(0, -3) : token;
  const groupSeparator =
    wholePart.replace(/\d/g, "").charAt(0) ||
    (decimalSeparator === "," ? "." : ",");

  const amountMinor = amountMicros / MICROS_PER_MINOR;
  const amountFraction = amountMinor % 100;
  if (decimals === 0 && amountFraction !== 0) return null;
  const whole = groupDigits(String(Math.floor(amountMinor / 100)), groupSeparator);
  const number =
    decimals === 2
      ? `${whole}${decimalSeparator}${String(amountFraction).padStart(2, "0")}`
      : whole;
  return `${template.slice(0, match.index)}${number}${template.slice(match.index + token.length)}`;
}

/** 12 x monthly - annual, from store prices, when positive and in one currency. */
export function resolveAnnualSavingsMicros(
  monthly: MembershipStorePlan | null,
  annual: MembershipStorePlan | null,
): number | null {
  if (!monthly || !annual || monthly.currencyCode !== annual.currencyCode) {
    return null;
  }
  const savings = monthly.priceMicros * 12 - annual.priceMicros;
  return Number.isSafeInteger(savings) && savings > 0 ? savings : null;
}

/** THB amounts from the value preview (satang, THB-only by contract). */
function formatThbSatang(satang: number): string {
  const whole = groupDigits(String(Math.floor(satang / 100)), ",");
  const fraction = satang % 100;
  return fraction === 0
    ? `฿${whole}`
    : `฿${whole}.${String(fraction).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Benefits
// ---------------------------------------------------------------------------

/**
 * The long-published GoGoPass terms, used only when a status omits `benefits`
 * (still loading, or an older API). Never a new number.
 */
const PUBLISHED_BENEFITS = {
  questBoostPercent: 20,
  ratingBoostPercent: 20,
  withdrawFeeWaiverCapThb: 20,
  withdrawFeeWaiversPerMonth: 2,
} as const;

function benefitNumbers(benefits: GoGoPassBenefitsSummary | undefined) {
  return benefits ?? PUBLISHED_BENEFITS;
}

export function resolveMembershipBenefitLines(
  tc: MembershipTranslate,
  benefits: GoGoPassBenefitsSummary | undefined,
): readonly string[] {
  const numbers = benefitNumbers(benefits);
  const waivers =
    numbers.withdrawFeeWaiversPerMonth === 1
      ? tc("1 withdrawal-fee waiver a month, up to ฿{cap} (Thai baht withdrawals)", {
          cap: numbers.withdrawFeeWaiverCapThb,
        })
      : tc(
          "{count} withdrawal-fee waivers a month, up to ฿{cap} each (Thai baht withdrawals)",
          {
            cap: numbers.withdrawFeeWaiverCapThb,
            count: numbers.withdrawFeeWaiversPerMonth,
          },
        );
  return [
    waivers,
    tc("+{percent}% points on eligible Quests", {
      percent: numbers.questBoostPercent,
    }),
    tc("+{percent}% boost on My Rating Score", {
      percent: numbers.ratingBoostPercent,
    }),
  ];
}

// ---------------------------------------------------------------------------
// Plan card, trial, disclosure, CTA
// ---------------------------------------------------------------------------

export type MembershipTimelineRow = { readonly what: string; readonly when: string };

export type MembershipPlanPresentation = {
  /**
   * Under the benefit list when the selected plan starts with a store trial:
   * the monthly numbers are for paid months (the trial policy is limited).
   */
  readonly benefitsNote: string | null;
  readonly ctaLabel: string;
  readonly disclosure: string;
  readonly periodLabel: string;
  readonly periods: readonly GoGoPassBillingPeriod[];
  readonly plan: MembershipStorePlan;
  readonly priceAccessibilityLabel: string;
  readonly priceLabel: string;
  readonly savingsLabel: string | null;
  readonly selected: GoGoPassBillingPeriod;
  readonly timeline: readonly MembershipTimelineRow[] | null;
  readonly trialBenefitNote: string | null;
};

function isOneMonth(period: MembershipIsoPeriod): boolean {
  return period.unit === "M" && period.value === 1;
}

function trialDuration(tc: MembershipTranslate, period: MembershipIsoPeriod): string {
  const single = period.value === 1;
  switch (period.unit) {
    case "D":
      return single ? tc("1 day") : tc("{count} days", { count: period.value });
    case "W":
      return single ? tc("1 week") : tc("{count} weeks", { count: period.value });
    case "M":
      return single ? tc("1 month") : tc("{count} months", { count: period.value });
    case "Y":
      return single ? tc("1 year") : tc("{count} years", { count: period.value });
  }
}

/** Calendar arithmetic in UTC; a month-end start clamps (31 Jan + 1M = 28/29 Feb). */
function addIsoPeriod(start: Date, period: MembershipIsoPeriod): Date {
  const result = new Date(start.getTime());
  if (period.unit === "D" || period.unit === "W") {
    result.setUTCDate(result.getUTCDate() + period.value * (period.unit === "W" ? 7 : 1));
    return result;
  }
  const months = period.unit === "Y" ? period.value * 12 : period.value;
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0),
  ).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

const REMINDER_LEAD_DAYS = 3;
const DAY_MS = 86_400_000;

/**
 * The trial waiver line, only from the server's `trialFeeWaiverAllowance`
 * (owner decision 2, limited trial policy): stated when the server grants
 * exactly one. 0 (used or barred), absent (not a trial, or not sent) or a
 * count this line cannot state exactly (policy `full`) states nothing.
 */
function trialWaiverTerms(
  allowance: number | undefined,
  benefits: GoGoPassBenefitsSummary | undefined,
): MembershipTrialWaiverTerms | null {
  if (allowance !== 1) return null;
  const numbers = benefitNumbers(benefits);
  return {
    allowance,
    capThb: numbers.withdrawFeeWaiverCapThb,
    paidWaiversPerMonth: numbers.withdrawFeeWaiversPerMonth,
  };
}

/**
 * "Up to": the allowance is an upper bound. The server grants one trial
 * waiver per member AND per payout bank account ever, and the bank account is
 * only checked when a withdrawal names it, so a shared account that already
 * used its trial waiver gets none.
 */
function trialWaiverNote(tc: MembershipTranslate, terms: MembershipTrialWaiverTerms): string {
  return tc(
    "Your free trial includes up to {allowance} withdrawal-fee waiver (one per payout bank account), up to ฿{cap}. From your first paid month you get {count} a month.",
    { allowance: terms.allowance, cap: terms.capThb, count: terms.paidWaiversPerMonth },
  );
}

function disclosureCopy(
  tc: MembershipTranslate,
  input: {
    duration: string | null;
    period: GoGoPassBillingPeriod;
    platform: GoGoPassClientPlatform;
    price: string;
  },
): string {
  const { duration, period, price } = input;
  const store = platformStoreName(input.platform);
  const monthly = period === "monthly";
  if (!store) {
    if (duration) {
      return monthly
        ? tc(
            "Free for {duration}, then {price}/month. Renews automatically every month until you cancel. Cancel anytime from Manage subscription.",
            { duration, price },
          )
        : tc(
            "Free for {duration}, then {price}/year. Renews automatically every year until you cancel. Cancel anytime from Manage subscription.",
            { duration, price },
          );
    }
    return monthly
      ? tc(
          "{price}/month. Renews automatically every month until you cancel. Cancel anytime from Manage subscription.",
          { price },
        )
      : tc(
          "{price}/year. Renews automatically every year until you cancel. Cancel anytime from Manage subscription.",
          { price },
        );
  }
  if (duration) {
    return monthly
      ? tc(
          "Free for {duration}, then {price}/month. Renews automatically every month until you cancel. Cancel at least 24 hours before renewal in your {store} subscriptions.",
          { duration, price, store },
        )
      : tc(
          "Free for {duration}, then {price}/year. Renews automatically every year until you cancel. Cancel at least 24 hours before renewal in your {store} subscriptions.",
          { duration, price, store },
        );
  }
  return monthly
    ? tc(
        "{price}/month. Renews automatically every month until you cancel. Cancel anytime in your {store} subscriptions, at least 24 hours before renewal.",
        { price, store },
      )
    : tc(
        "{price}/year. Renews automatically every year until you cancel. Cancel anytime in your {store} subscriptions, at least 24 hours before renewal.",
        { price, store },
      );
}

export function resolveMembershipPlanPresentation(input: {
  readonly benefits: GoGoPassBenefitsSummary | undefined;
  readonly locale: MembershipLocale;
  readonly now: Date;
  readonly offering: MembershipStoreOffering;
  readonly platform: GoGoPassClientPlatform;
  /** Whether the pre-renewal trial reminder (slice C2) is live. */
  readonly reminderEnabled: boolean;
  readonly requested: GoGoPassBillingPeriod;
  readonly tc: MembershipTranslate;
  /**
   * The status's `trialFeeWaiverAllowance`: the server's trial-benefit
   * decision for this member, sent only during a trial. The trial note is
   * stated only from it, never from a literal.
   */
  readonly trialFeeWaiverAllowance?: number;
}): MembershipPlanPresentation | null {
  const { offering, tc } = input;
  const periods: GoGoPassBillingPeriod[] = [];
  if (offering.monthly) periods.push("monthly");
  if (offering.annual) periods.push("annual");
  const selected = periods.includes(input.requested)
    ? input.requested
    : periods[0];
  if (!selected) return null;
  const plan = selected === "monthly" ? offering.monthly : offering.annual;
  if (!plan) return null;

  const monthly = selected === "monthly";
  const price = plan.priceString;
  const trial = plan.trial;
  const duration = trial ? trialDuration(tc, trial.period) : null;

  const savingsMicros = monthly
    ? null
    : resolveAnnualSavingsMicros(offering.monthly, offering.annual);
  const savingsAmount =
    savingsMicros !== null && offering.monthly
      ? formatLikeStorePrice(
          offering.monthly.priceString,
          offering.monthly.priceMicros,
          savingsMicros,
        )
      : null;

  let timeline: MembershipTimelineRow[] | null = null;
  let trialBenefitNote: string | null = null;
  if (trial) {
    const end = addIsoPeriod(input.now, trial.period);
    const endDay = formatMembershipDay(end.toISOString(), input.locale);
    timeline = [
      {
        what: isOneMonth(trial.period)
          ? tc("Your free month starts")
          : tc("Your free trial starts"),
        when: tc("Today"),
      },
    ];
    const reminder = new Date(end.getTime() - REMINDER_LEAD_DAYS * DAY_MS);
    if (input.reminderEnabled && reminder.getTime() > input.now.getTime()) {
      const reminderDay = formatMembershipDay(reminder.toISOString(), input.locale);
      if (reminderDay) {
        timeline.push({
          what: tc("We'll remind you before your trial ends"),
          when: reminderDay,
        });
      }
    }
    if (endDay) {
      timeline.push({
        what: monthly
          ? tc("{price}/month starts", { price })
          : tc("{price}/year starts", { price }),
        when: endDay,
      });
    }
    // Owner decision 2 (limited trial policy) is the server's to apply: one
    // waiver per trial and per payout bank account, none after a refund-abuse
    // flag. Only the server's allowance states it (shared contract decision);
    // without it the note is hidden rather than promise a waiver that may not
    // exist.
    const terms = trialWaiverTerms(input.trialFeeWaiverAllowance, input.benefits);
    if (terms) trialBenefitNote = trialWaiverNote(tc, terms);
  }

  return {
    benefitsNote: trial ? tc("Monthly benefits start with your first paid month.") : null,
    ctaLabel: trial
      ? isOneMonth(trial.period)
        ? tc("Start free month")
        : tc("Start free trial")
      : monthly
        ? tc("Subscribe · {price}/month", { price })
        : tc("Subscribe · {price}/year", { price }),
    disclosure: disclosureCopy(tc, {
      duration,
      period: selected,
      platform: input.platform,
      price,
    }),
    periodLabel: monthly ? tc("per month") : tc("per year"),
    periods,
    plan,
    priceAccessibilityLabel: monthly
      ? tc("{price} per month", { price })
      : tc("{price} per year", { price }),
    priceLabel: price,
    savingsLabel: savingsAmount
      ? tc("Save {amount} vs 12 monthly payments", { amount: savingsAmount })
      : null,
    selected,
    timeline,
    trialBenefitNote,
  };
}

// ---------------------------------------------------------------------------
// Personal value card (brief section 3, "Truthful savings")
// ---------------------------------------------------------------------------

export type MembershipValueCardCopy = {
  readonly aboveMonthlyPrice: string | null;
  readonly footnote: string;
  readonly sentence: string;
};

const MIN_HISTORY_DAYS = 30;

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function resolveMembershipValueCard(input: {
  readonly monthly: MembershipStorePlan | null;
  /** The shared contract's parsed value preview (slice A5), or null. */
  readonly preview: GoGoPassValuePreview | null;
  readonly tc: MembershipTranslate;
}): MembershipValueCardCopy | null {
  const { preview, tc } = input;
  if (
    !preview ||
    !isCount(preview.withdrawFeeSavingsSatang) ||
    !isCount(preview.questBonusPoints) ||
    !isCount(preview.windowDays) ||
    preview.windowDays < MIN_HISTORY_DAYS
  ) {
    return null;
  }
  const saved = preview.withdrawFeeSavingsSatang;
  const points = preview.questBonusPoints;
  if (saved === 0 && points === 0) return null;

  const days = preview.windowDays;
  const amount = formatThbSatang(saved);
  const pointsLabel = groupDigits(String(points), ",");
  const sentence =
    saved > 0 && points > 0
      ? tc(
          "In the last {days} days GoGoPass would have saved you {amount} in withdrawal fees and added {points} Quest points.",
          { amount, days, points: pointsLabel },
        )
      : saved > 0
        ? tc(
            "In the last {days} days GoGoPass would have saved you {amount} in withdrawal fees.",
            { amount, days },
          )
        : tc("In the last {days} days GoGoPass would have added {points} Quest points.", {
            days,
            points: pointsLabel,
          });

  // "More than the monthly price" only when the real monthly average of fee
  // savings reaches the store's monthly price, by the shared contract's own
  // integer rule. Points are never converted to baht for this.
  const monthly = input.monthly;
  const monthlySatang =
    monthly && monthly.priceMicros % MICROS_PER_MINOR === 0
      ? monthly.priceMicros / MICROS_PER_MINOR
      : null;
  const aboveMonthlyPrice =
    monthly &&
    monthlySatang !== null &&
    isGoGoPassValuePreviewAboveMonthlyPrice(preview, monthlySatang, monthly.currencyCode)
      ? tc("That's more than the {price} monthly price.", {
          price: monthly.priceString,
        })
      : null;

  return {
    aboveMonthlyPrice,
    footnote: tc(
      "Based on your past activity; future savings depend on how you use GoGoCash.",
    ),
    sentence,
  };
}

// ---------------------------------------------------------------------------
// Notices
// ---------------------------------------------------------------------------

export type MembershipNoticeTone = "danger" | "neutral" | "warning";

export type MembershipErrorNotice = {
  /** A support-safe code (no PII), shown under the message. */
  readonly code: string | null;
  readonly message: string;
  readonly offerStatusCheck: boolean;
  readonly tone: MembershipNoticeTone;
};

export function resolveMembershipErrorNotice(
  tc: MembershipTranslate,
  errorCode: MembershipErrorCode | null,
  lastAction: MembershipLastAction | null,
): MembershipErrorNotice | null {
  if (!errorCode) return null;
  if (lastAction === "restore" && errorCode !== "purchase_cancelled") {
    return errorCode === "entitlement_pending"
      ? {
          code: null,
          message: tc("No active GoGoPass purchase was found to restore."),
          offerStatusCheck: false,
          tone: "neutral",
        }
      : {
          code: errorCode,
          message: tc("We couldn't restore your purchases. Please try again."),
          offerStatusCheck: false,
          tone: "danger",
        };
  }
  switch (errorCode) {
    case "purchase_cancelled":
      return {
        code: null,
        message: tc("Purchase cancelled. You can try again whenever you're ready."),
        offerStatusCheck: false,
        tone: "neutral",
      };
    case "payment_pending":
      return {
        code: null,
        message: tc("Payment pending. We'll activate GoGoPass when it clears."),
        offerStatusCheck: true,
        tone: "warning",
      };
    case "entitlement_pending":
      return {
        code: null,
        message: tc(
          "The store may have completed your purchase. Membership confirmation is still pending. Check membership status before trying again.",
        ),
        offerStatusCheck: true,
        tone: "warning",
      };
    case "purchase_failed":
      return {
        code: errorCode,
        message: tc(
          "We couldn't confirm whether the store completed this purchase. Check membership status before trying again.",
        ),
        offerStatusCheck: true,
        tone: "danger",
      };
    case "status_error":
      return {
        code: null,
        message: tc(
          "We couldn't check your GoGoPass status. Check again when your connection is available.",
        ),
        offerStatusCheck: true,
        tone: "danger",
      };
    case "management_unavailable":
      return {
        code: errorCode,
        message: tc("Could not open subscription management. Please try again."),
        offerStatusCheck: false,
        tone: "danger",
      };
    case "operation_in_progress":
      return {
        code: errorCode,
        message: tc("Finishing your current membership action…"),
        offerStatusCheck: true,
        tone: "warning",
      };
    default:
      return {
        code: errorCode,
        message: tc("Could not start GoGoPass checkout. Please try again."),
        offerStatusCheck: false,
        tone: "danger",
      };
  }
}

export type MembershipStateAction =
  | "check_status"
  | "retry_offering"
  | "retry_status"
  | "review_terms";

export type MembershipStateCopy = {
  readonly action: MembershipStateAction | null;
  readonly message: string;
  readonly tone: MembershipNoticeTone;
};

function blockedCopy(
  tc: MembershipTranslate,
  reason: MembershipBlockedReason,
  opensAt: string | null,
  locale: MembershipLocale,
): MembershipStateCopy {
  switch (reason) {
    case "sales_closed":
      return {
        action: null,
        message: tc("New GoGoPass sign-ups are paused right now. Please check back later."),
        tone: "neutral",
      };
    case "pilot_full":
      return {
        action: null,
        message: tc("Pilot enrollment is currently full."),
        tone: "neutral",
      };
    case "not_open": {
      const day = formatMembershipDay(opensAt, locale);
      return {
        action: null,
        message: day
          ? tc("GoGoPass sign-ups open on {date}.", { date: day })
          : tc("GoGoPass sign-ups aren't open yet. Please check back soon."),
        tone: "neutral",
      };
    }
    case "reconciling":
      return {
        action: "check_status",
        message: tc("Finishing your current membership action…"),
        tone: "warning",
      };
    case "unavailable":
      return {
        action: null,
        message: tc("Online checkout isn't available right now. Please try again later."),
        tone: "neutral",
      };
  }
}

export function resolveMembershipStateCopy(input: {
  readonly locale: MembershipLocale;
  readonly tc: MembershipTranslate;
  readonly view: MembershipView;
}): MembershipStateCopy | null {
  const { tc, view } = input;
  switch (view.kind) {
    case "status_error":
      return {
        action: "retry_status",
        message: tc(
          "We couldn't check your GoGoPass status. Check again when your connection is available.",
        ),
        tone: "danger",
      };
    case "store_unavailable":
      return {
        action: "retry_offering",
        message: tc("We couldn't load GoGoPass prices from the store. Please try again."),
        tone: "warning",
      };
    case "checkout_unavailable":
      return {
        action: null,
        message: tc("Online checkout isn't available right now. Please try again later."),
        tone: "neutral",
      };
    case "not_in_region":
      return {
        action: null,
        message: tc("GoGoPass is only available in Thailand for now."),
        tone: "neutral",
      };
    case "not_available_here":
      return {
        action: null,
        message: tc(
          "GoGoPass isn't available in LINE yet. Open the GoGoCash app to subscribe.",
        ),
        tone: "neutral",
      };
    case "terms_required":
      return {
        action: "review_terms",
        message: tc("Please review and accept the updated Terms to continue with GoGoPass."),
        tone: "warning",
      };
    case "active_elsewhere": {
      const store = storeName(view.store);
      return {
        action: null,
        message: store
          ? tc("You're already subscribed through {store}. Manage it there.", { store })
          : tc("You're already subscribed on another platform. Manage it there."),
        tone: "neutral",
      };
    }
    case "blocked":
      return blockedCopy(tc, view.reason, view.opensAt, input.locale);
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Manage view copy
// ---------------------------------------------------------------------------

export type MembershipActiveCopy = {
  readonly chip: { readonly label: string; readonly tone: StatusToneId };
  readonly lines: readonly string[];
  readonly otherStoreNote: string | null;
  readonly welcome: string | null;
};

export function resolveMembershipActiveCopy(input: {
  readonly justActivated: boolean;
  readonly locale: MembershipLocale;
  readonly tc: MembershipTranslate;
  readonly view: MembershipActiveView;
}): MembershipActiveCopy {
  const { tc, view } = input;
  const day = (iso: string | null) => formatMembershipDay(iso, input.locale);
  const lines: string[] = [];

  if (view.billingIssue) {
    const store = storeName(view.store);
    lines.push(
      store
        ? tc(
            "We couldn't renew your GoGoPass. Update your payment in {store} to keep your benefits.",
            { store },
          )
        : view.platform === "web"
          ? tc(
              "We couldn't renew your GoGoPass. Update your payment from Manage subscription to keep your benefits.",
            )
          : // Store-neutral on a phone: never point at the web page.
            tc("We couldn't renew your membership. Update your payment to keep your benefits."),
    );
  }
  const endsOn = day(view.endsAt);
  const trialEndsOn = day(view.trialEndsAt);
  const renewsOn = day(view.renewsAt);
  if (endsOn) {
    lines.push(
      tc("Auto-renew is off. Your benefits continue until {date}.", { date: endsOn }),
    );
  } else if (trialEndsOn) {
    lines.push(tc("Your free trial ends on {date}.", { date: trialEndsOn }));
  } else if (renewsOn) {
    lines.push(tc("Renews on {date}.", { date: renewsOn }));
  }
  if (view.trialWaiver) lines.push(trialWaiverNote(tc, view.trialWaiver));
  lines.push(
    view.benefitsPause === "not_applied"
      ? tc(
          "Your GoGoPass subscription is active. Its benefits don't apply to this account (for example, a store test account).",
        )
      : view.benefitsPause === "trial"
        ? tc("GoGoPass benefits don't apply during this free trial.")
        : view.benefitsPause === "verification"
          ? tc(
              "Benefits are paused while we verify your membership. No new benefit will be spent until verification succeeds.",
            )
          : tc("Your GoGoPass benefits are ready."),
  );

  const otherStore = view.manage === "other_store" ? storeName(view.store) : null;
  const otherStoreNote = otherStore
    ? tc("You're subscribed through {store}. Manage it there.", { store: otherStore })
    : view.manage === "web_elsewhere"
      ? tc("You're already subscribed on another platform. Manage it there.")
      : null;
  return {
    chip: view.billingIssue
      ? { label: tc("Payment issue"), tone: "pending" }
      : view.trialEndsAt
        ? { label: tc("Free trial"), tone: "info" }
        : { label: tc("Active"), tone: "success" },
    lines,
    otherStoreNote,
    welcome: !input.justActivated
      ? null
      : view.benefitsPause === "not_applied" || view.benefitsPause === "trial"
        ? tc("Welcome to GoGoPass! Your subscription is active.")
        : tc(
            "Welcome to GoGoPass! Your withdrawal-fee waivers apply automatically on Thai baht withdrawals.",
          ),
  };
}
