import {
  normalizeGoGoPassPeriodType,
  normalizeGoGoPassStore,
  toLegacyGoGoPassPurchaseBlockedReason,
  type GoGoPassAdmissionReason,
  type GoGoPassPlanChange,
  type GoGoPassSubscriptionStatusResponse,
} from '@gogocash/contracts';
import type { Membership } from 'src/admin/membership/schemas/membership.schema';
import type { RevenueCatOptions } from './revenuecat.types';

/**
 * Pure pieces of `CustomerEntitlementService.toStatus`: they turn an already
 * loaded Membership row and an already decided admission reason into the
 * shared wire contract. No I/O here, so the contract rules are testable and
 * the service keeps only the decisions.
 */

/**
 * Provider fields the period and plan-change projection (slice A3) writes to
 * Membership. They are read defensively and normalized before reaching the
 * wire, so rows written before those fields exist project exactly as today.
 */
type MembershipStatusSource = Membership & {
  provider_pending_change_at?: unknown;
  provider_pending_product_id?: unknown;
  provider_period_type?: unknown;
};

type StatusOptions = Pick<
  RevenueCatOptions,
  'acceptedEnvironment' | 'entitlementId' | 'productIds'
>;

type MembershipStatusFields = Pick<
  GoGoPassSubscriptionStatusResponse,
  | 'billingIssue'
  | 'currentPeriodEnd'
  | 'lastVerifiedAt'
  | 'managementUrl'
  | 'periodType'
  | 'planChange'
  | 'productId'
  | 'store'
  | 'willRenew'
> & { isActive: boolean; status: string };

type AdmissionFields = Pick<
  GoGoPassSubscriptionStatusResponse,
  'admissionReason' | 'purchaseBlockedReason'
> & {
  enrollment: NonNullable<GoGoPassSubscriptionStatusResponse['enrollment']>;
};

// Store-reported renewal failures while the entitlement is still honoured.
const BILLING_ISSUE_PROVIDER_STATUSES = new Set([
  'billing_issue',
  'grace_period',
]);
// Stores where the member can change period themselves (store sheet or the
// RevenueCat Web Billing manage page).
const SELF_SERVE_PLAN_CHANGE_STORES = new Set([
  'app_store',
  'play_store',
  'web',
]);

function validDate(value: unknown): Date | undefined {
  if (!(value instanceof Date) && typeof value !== 'string') return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function pendingPlanChange(
  membership: MembershipStatusSource,
  options: StatusOptions,
  now: Date,
): Pick<GoGoPassPlanChange, 'effectiveAt' | 'pendingProductId'> | undefined {
  const productId =
    typeof membership.provider_pending_product_id === 'string'
      ? membership.provider_pending_product_id.trim()
      : '';
  const effectiveAt = validDate(membership.provider_pending_change_at);
  if (
    !productId ||
    productId === membership.provider_product_id ||
    !options.productIds.includes(productId) ||
    !effectiveAt ||
    effectiveAt.getTime() <= now.getTime()
  ) {
    return undefined;
  }
  return {
    effectiveAt: effectiveAt.toISOString(),
    pendingProductId: productId,
  };
}

/**
 * Membership-derived half of the GoGoPass status. `isActive` keeps the exact
 * pre-contract rule (RevenueCat source, configured entitlement, allowlisted
 * product, accepted environment, unexpired). Period and plan-change facts are
 * only emitted while active, so an expired row never shows a trial or offers
 * an upgrade.
 */
export function projectGoGoPassMembershipStatus(
  membership: MembershipStatusSource | null,
  options: StatusOptions,
  now: Date,
): MembershipStatusFields {
  const isRevenueCat = membership?.source === 'revenuecat';
  const isActive = Boolean(
    membership &&
    isRevenueCat &&
    membership.status === 'active' &&
    membership.provider_entitlement_id === options.entitlementId &&
    Boolean(
      membership.provider_product_id &&
      options.productIds.includes(membership.provider_product_id),
    ) &&
    membership.provider_environment === options.acceptedEnvironment &&
    new Date(membership.end_date).getTime() > now.getTime(),
  );
  const billingIssue =
    isActive &&
    BILLING_ISSUE_PROVIDER_STATUSES.has(String(membership?.provider_status));
  const periodType = isActive
    ? normalizeGoGoPassPeriodType(membership?.provider_period_type)
    : undefined;
  // An unreadable stored date is omitted rather than thrown from toISOString:
  // a status read must not 500 on one bad row. (An unreadable end date also
  // makes the row inactive above.)
  const periodEnd = isRevenueCat ? validDate(membership?.end_date) : undefined;
  const lastVerifiedAt = validDate(membership?.last_verified_at);
  let planChange: GoGoPassPlanChange | undefined;
  if (isActive && membership) {
    const pending = pendingPlanChange(membership, options, now);
    const storeKind = normalizeGoGoPassStore(membership.provider_store);
    planChange = {
      allowed: Boolean(
        !billingIssue &&
        !pending &&
        storeKind &&
        SELF_SERVE_PLAN_CHANGE_STORES.has(storeKind),
      ),
      ...(pending ?? {}),
    };
  }

  return {
    isActive,
    status: isActive
      ? String(membership?.provider_status || 'active')
      : isRevenueCat
        ? 'expired'
        : 'none',
    ...(periodEnd ? { currentPeriodEnd: periodEnd.toISOString() } : {}),
    ...(membership?.provider_product_id
      ? { productId: membership.provider_product_id }
      : {}),
    ...(membership?.provider_store ? { store: membership.provider_store } : {}),
    ...(membership?.provider_management_url
      ? { managementUrl: membership.provider_management_url }
      : {}),
    ...(typeof membership?.will_renew === 'boolean'
      ? { willRenew: membership.will_renew }
      : {}),
    ...(lastVerifiedAt ? { lastVerifiedAt: lastVerifiedAt.toISOString() } : {}),
    ...(isRevenueCat ? { billingIssue } : {}),
    ...(periodType ? { periodType } : {}),
    ...(planChange ? { planChange } : {}),
  };
}

/**
 * Admission half of the GoGoPass status. `admissionReason` is the real reason
 * a purchase cannot start; the two legacy fields are derived from it so they
 * can never disagree with it, and stay inside the vocabulary shipped binaries
 * accept (see the compatibility rule in @gogocash/contracts customer-billing).
 * `enrollment.reason` is emitted only when capacity really is the blocker.
 */
export function projectGoGoPassAdmission(
  admissionReason: GoGoPassAdmissionReason | undefined,
  enrollmentOpen: boolean,
  maxMembers: number,
): AdmissionFields {
  return {
    ...(admissionReason
      ? {
          admissionReason,
          purchaseBlockedReason:
            toLegacyGoGoPassPurchaseBlockedReason(admissionReason),
        }
      : {}),
    enrollment: {
      enrollmentOpen,
      maxMembers,
      ...(admissionReason === 'pilot_capacity_reached'
        ? { reason: 'pilot_capacity_reached' as const }
        : {}),
    },
  };
}
