import {
  normalizeGoGoPassStore,
  resolveGoGoPassPlanChangeScope,
  type GoGoPassClientPlatform,
} from "@gogocash/contracts";

import type { GoGoPassSubscriptionStatus } from "@mobile/billing/api";
import {
  isSameGoGoPassProduct,
  type GoGoPassBillingPeriod,
} from "@mobile/billing/revenuecatClient.types";
import type { GoGoPassPlanChangeDirection } from "@mobile/billing/revenuecatPurchase";

import type { MembershipStoreOffering, MembershipStorePlan } from "./membershipOffering";
import {
  formatLikeStorePrice,
  formatMembershipDay,
  resolveAnnualSavingsMicros,
  type MembershipErrorCode,
  type MembershipErrorNotice,
  type MembershipLocale,
  type MembershipOfferingState,
  type MembershipTranslate,
} from "./membershipPaywallModel";

/*
 * Plan change on the /membership manage view (brief section 6, slice B3):
 * monthly <-> yearly for a member who is already paying, in the store that
 * sold the subscription.
 *
 *  - The server decides whether a change is allowed (`planChange.allowed`
 *    folds in billing issues and an already scheduled change).
 *  - The store that sold it decides where: this app's store sheet, the other
 *    platform's store (named, not linked), or Web Billing's manage page (on
 *    the web only; a phone never points at it).
 *  - Prices are the store offering's own strings; the member's current price
 *    is never restated (a grandfathered price would make it wrong).
 *  - The confirm copy says what each store actually does: the App Store
 *    charges the new plan today and credits the unused time; Google Play
 *    (WITH_TIME_PRORATION) turns the unused time into credit and shows the
 *    next charge date in its own sheet; a downgrade waits for the renewal.
 */

export type MembershipPlanChangeConfirm = {
  readonly cancelLabel: string;
  readonly confirmLabel: string;
  readonly direction: GoGoPassPlanChangeDirection;
  /** Price, period and auto-renew terms; sits directly before the confirm button. */
  readonly disclosure: string;
  readonly lines: readonly string[];
  readonly target: GoGoPassBillingPeriod;
  readonly title: string;
};

export type MembershipPlanChangeView =
  | { readonly kind: "hidden" }
  /** No in-app switch; says where the change happens or what is scheduled. */
  | { readonly kind: "note"; readonly line: string }
  | {
      readonly actionLabel: string;
      readonly confirm: MembershipPlanChangeConfirm;
      readonly currentLine: string;
      readonly kind: "offer";
      readonly savingsLabel: string | null;
    };

export type MembershipPlanChangeInput = {
  readonly locale: MembershipLocale;
  /** The manage view shows a Manage subscription button (Customer Center or a verified URL). */
  readonly manageAvailable: boolean;
  readonly offering: MembershipOfferingState;
  readonly platform: GoGoPassClientPlatform;
  readonly status: GoGoPassSubscriptionStatus | null;
  /** The purchase hook's capability: flag on, native store client, identity. */
  readonly supportsPlanChange: boolean;
  readonly tc: MembershipTranslate;
};

export type MembershipPlanChangeOutcome = "cancelled" | "changed" | "confirming" | "scheduled";

/** Store brand names are proper nouns: never translated. */
function storeName(store: string | undefined): string | null {
  const kind = normalizeGoGoPassStore(store);
  if (kind === "app_store") return "App Store";
  if (kind === "play_store") return "Google Play";
  return null;
}

function pendingChange(
  status: GoGoPassSubscriptionStatus,
): { readonly effectiveAt: string; readonly productId: string } | null {
  const productId = status.planChange?.pendingProductId?.trim();
  const effectiveAt = status.planChange?.effectiveAt;
  return productId && effectiveAt ? { effectiveAt, productId } : null;
}

/** The offering plan the product id names; null when none or both match. */
function planForProduct(
  offering: MembershipStoreOffering,
  productId: string | undefined,
): MembershipStorePlan | null {
  const matches = [offering.monthly, offering.annual].filter(
    (plan): plan is MembershipStorePlan =>
      plan !== null && isSameGoGoPassProduct(plan.productId, productId),
  );
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

/**
 * Whether the manage view should read the store offering for a plan change:
 * the target price and the saving come only from the store.
 */
export function shouldLoadMembershipPlanChangeOffering({
  platform,
  status,
  supportsPlanChange,
}: {
  readonly platform: GoGoPassClientPlatform;
  readonly status: GoGoPassSubscriptionStatus | null;
  readonly supportsPlanChange: boolean;
}): boolean {
  if (!supportsPlanChange || status?.isActive !== true) return false;
  if (resolveGoGoPassPlanChangeScope(status.store, platform) !== "this_store") {
    return false;
  }
  return status.planChange?.allowed === true || pendingChange(status) !== null;
}

function upgradeConfirm(
  tc: MembershipTranslate,
  input: {
    readonly platform: GoGoPassClientPlatform;
    readonly store: string;
    readonly target: MembershipStorePlan;
    readonly trial: boolean;
  },
): MembershipPlanChangeConfirm {
  const price = input.target.priceString;
  const lines: string[] = [];
  if (input.trial) lines.push(tc("This ends your free trial."));
  if (input.platform === "ios") {
    lines.push(
      input.trial
        ? tc("You'll be charged {price} today.", { price })
        : tc(
            "You'll be charged {price} today. Your monthly plan ends now and the App Store credits you for the unused time.",
            { price },
          ),
    );
  } else {
    lines.push(
      input.trial
        ? tc(
            "Your yearly plan starts today. Google Play shows the amount and date of your first charge before you confirm.",
          )
        : tc(
            "Your yearly plan starts today. Google Play credits the unused time on your monthly plan toward it and shows your next charge date before you confirm.",
          ),
    );
  }
  const label = tc("Switch to yearly · {price}/year", { price });
  return {
    cancelLabel: tc("Keep monthly"),
    confirmLabel: label,
    direction: "upgrade",
    disclosure: tc(
      "{price}/year. Renews automatically every year until you cancel. Cancel anytime in your {store} subscriptions, at least 24 hours before renewal.",
      { price, store: input.store },
    ),
    lines,
    target: "annual",
    title: tc("Switch to yearly?"),
  };
}

function downgradeConfirm(
  tc: MembershipTranslate,
  input: {
    readonly day: string | null;
    readonly store: string;
    readonly target: MembershipStorePlan;
    readonly trial: boolean;
  },
): MembershipPlanChangeConfirm {
  const price = input.target.priceString;
  const { day } = input;
  const line = !day
    ? tc("You keep your yearly plan until your next renewal. Your monthly plan starts after that.")
    : input.trial
      ? tc("Your free trial continues until {date}. Your monthly plan starts after that.", {
          date: day,
        })
      : tc(
          "You keep your yearly plan until {date}. Your monthly plan starts after that.",
          { date: day },
        );
  return {
    cancelLabel: tc("Keep yearly"),
    confirmLabel: tc("Switch to monthly"),
    direction: "downgrade",
    disclosure: tc(
      "{price}/month. Renews automatically every month until you cancel. Cancel anytime in your {store} subscriptions, at least 24 hours before renewal.",
      { price, store: input.store },
    ),
    lines: [line],
    target: "monthly",
    title: tc("Switch to monthly?"),
  };
}

export function resolveMembershipPlanChange(
  input: MembershipPlanChangeInput,
): MembershipPlanChangeView {
  const { status, tc } = input;
  const hidden = { kind: "hidden" } as const;
  if (!input.supportsPlanChange || status?.isActive !== true) return hidden;

  const scope = resolveGoGoPassPlanChangeScope(status.store, input.platform);
  if (scope === "other_store") {
    const store = storeName(status.store);
    return store
      ? { kind: "note", line: tc("Switch between monthly and yearly in {store}.", { store }) }
      : hidden;
  }
  if (scope === "web") {
    // No steering (brief section 4): on iOS and Android a Web Billing
    // subscription gets no pointer to the web page, not even a note; the
    // manage view says it is managed elsewhere, unlinked.
    if (input.platform !== "web") return hidden;
    return input.manageAvailable
      ? { kind: "note", line: tc("Switch between monthly and yearly from Manage subscription.") }
      : hidden;
  }
  if (scope !== "this_store") return hidden;

  const offering = input.offering.kind === "ready" ? input.offering.offering : null;
  const pending = pendingChange(status);
  if (pending) {
    const day = formatMembershipDay(pending.effectiveAt, input.locale);
    if (!day) return hidden;
    const pendingPlan = offering ? planForProduct(offering, pending.productId) : null;
    return {
      kind: "note",
      line:
        pendingPlan?.period === "monthly"
          ? tc("Switches to monthly on {date}.", { date: day })
          : pendingPlan?.period === "annual"
            ? tc("Switches to yearly on {date}.", { date: day })
            : tc("Your plan change takes effect on {date}.", { date: day }),
    };
  }
  if (status.planChange?.allowed !== true || !offering) return hidden;

  const current = planForProduct(offering, status.productId);
  if (!current) {
    // A product this offering does not carry (a legacy SKU, another group):
    // switching in-app could start a second subscription, so the store's own
    // management screen handles it.
    return input.manageAvailable
      ? { kind: "note", line: tc("To switch plans, use Manage subscription.") }
      : hidden;
  }
  const target = current.period === "monthly" ? offering.annual : offering.monthly;
  const store = storeName(status.store);
  if (!target || !store) return hidden;

  const trial = status.periodType === "trial";
  if (target.period === "annual") {
    const savingsMicros = resolveAnnualSavingsMicros(offering.monthly, offering.annual);
    const savings =
      savingsMicros !== null && offering.monthly
        ? formatLikeStorePrice(
            offering.monthly.priceString,
            offering.monthly.priceMicros,
            savingsMicros,
          )
        : null;
    const confirm = upgradeConfirm(tc, { platform: input.platform, store, target, trial });
    return {
      actionLabel: confirm.confirmLabel,
      confirm,
      currentLine: tc("Your plan: Monthly"),
      kind: "offer",
      savingsLabel: savings
        ? tc("Save {amount} vs 12 monthly payments", { amount: savings })
        : null,
    };
  }
  return {
    actionLabel: tc("Switch to monthly · {price}/month", { price: target.priceString }),
    confirm: downgradeConfirm(tc, {
      day: formatMembershipDay(status.currentPeriodEnd, input.locale),
      store,
      target,
      trial,
    }),
    currentLine: tc("Your plan: Yearly"),
    kind: "offer",
    savingsLabel: null,
  };
}

/** What the store answered, shown in the manage view after the store sheet closes. */
export function resolveMembershipPlanChangeOutcomeNotice({
  locale,
  outcome,
  status,
  target,
  tc,
}: {
  readonly locale: MembershipLocale;
  readonly outcome: MembershipPlanChangeOutcome;
  readonly status: GoGoPassSubscriptionStatus | null;
  readonly target: GoGoPassBillingPeriod;
  readonly tc: MembershipTranslate;
}): MembershipErrorNotice {
  const yearly = target === "annual";
  switch (outcome) {
    case "changed":
      return {
        code: null,
        message: yearly
          ? tc("You're now on the yearly plan.")
          : tc("You're now on the monthly plan."),
        offerStatusCheck: false,
        tone: "neutral",
      };
    case "scheduled": {
      const day = formatMembershipDay(
        status?.planChange?.effectiveAt ?? status?.currentPeriodEnd,
        locale,
      );
      const message = day
        ? yearly
          ? tc("Your plan switches to yearly on {date}.", { date: day })
          : tc("Your plan switches to monthly on {date}.", { date: day })
        : yearly
          ? tc("Your plan switches to yearly at your next renewal.")
          : tc("Your plan switches to monthly at your next renewal.");
      return { code: null, message, offerStatusCheck: false, tone: "neutral" };
    }
    case "confirming":
      return {
        code: null,
        message: tc(
          "The store accepted your plan change. We're still confirming it. Check membership status in a moment.",
        ),
        offerStatusCheck: true,
        tone: "warning",
      };
    case "cancelled":
      return {
        code: null,
        message: tc("Plan change cancelled. Your current plan stays the same."),
        offerStatusCheck: false,
        tone: "neutral",
      };
  }
}

/** Errors from a plan change; the paywall's notices speak about checkout instead. */
export function resolveMembershipPlanChangeErrorNotice(
  tc: MembershipTranslate,
  errorCode: MembershipErrorCode | null,
): MembershipErrorNotice | null {
  if (!errorCode) return null;
  switch (errorCode) {
    case "payment_pending":
      return {
        code: null,
        message: tc("Payment pending. We'll switch your plan when it clears."),
        offerStatusCheck: true,
        tone: "warning",
      };
    case "plan_change_elsewhere":
      return {
        code: null,
        message: tc("This subscription is managed in another store. Change your plan there."),
        offerStatusCheck: false,
        tone: "neutral",
      };
    case "plan_unchanged":
      return {
        code: null,
        message: tc("You're already on this plan."),
        offerStatusCheck: false,
        tone: "neutral",
      };
    case "plan_change_unavailable":
      return {
        code: errorCode,
        message: tc("Plan changes aren't available for this subscription right now."),
        offerStatusCheck: false,
        tone: "neutral",
      };
    case "package_mismatch":
    case "package_unavailable":
      return {
        code: errorCode,
        message: tc("We couldn't load this plan from the store. Please try again."),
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
    case "status_error":
      return {
        code: null,
        message: tc(
          "We couldn't check your GoGoPass status. Check again when your connection is available.",
        ),
        offerStatusCheck: true,
        tone: "danger",
      };
    case "purchase_failed":
      return {
        code: errorCode,
        message: tc(
          "We couldn't confirm whether the store changed your plan. Check membership status before trying again.",
        ),
        offerStatusCheck: true,
        tone: "danger",
      };
    default:
      return {
        code: errorCode,
        message: tc("Could not change your plan. Please try again."),
        offerStatusCheck: false,
        tone: "danger",
      };
  }
}
