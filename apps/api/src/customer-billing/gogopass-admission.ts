import type { GoGoPassAdmissionReason } from '@gogocash/contracts';
import { isEnabledFlag } from './gogopass-quest-compatibility';

/**
 * GoGoPass admission: who may START a purchase. Deliberately separate from
 * recording (`CustomerEntitlementService.projectSnapshot`), which never
 * consults these switches: a verified, allowlisted purchase is honoured
 * whatever admission says (brief section 5.1 and 5.11).
 *
 * Two modes:
 * - Pilot (`GOGOPASS_PUBLIC_ADMISSION_ENABLED` off, the default): the
 *   pre-existing invite list, 100-seat permit and Quest-compatibility gates,
 *   unchanged.
 * - Public: any Thai-market account, no invite, no seat, and published Quests
 *   no longer block sales (the boost applies only to eligible Quests).
 */

export type GoGoPassAdmissionOptions = {
  /** `GOGOPASS_PUBLIC_ADMISSION_ENABLED`; false means pilot permit mode. */
  publicAdmissionEnabled: boolean;
  /**
   * `GOGOPASS_SALES_OPEN`, the new-sales kill switch.
   * - `true`: sales open.
   * - `false` (explicit, or an unrecognised value): sales closed in BOTH
   *   modes, so the documented rollback (`GOGOPASS_SALES_OPEN=false`) works
   *   during the pilot too.
   * - `null` (unset): closed under public admission (fail closed), and no
   *   effect in pilot mode (the pilot is unchanged until someone sets it).
   */
  salesOpen: boolean | null;
};

export const GOGOPASS_ADMISSION_OPTIONS = Symbol('GOGOPASS_ADMISSION_OPTIONS');

/** GoGoPass benefits are Thai-baht benefits; sales are Thailand-only. */
export const GOGOPASS_SALES_MARKET = 'TH';

function rawFlag(
  env: Record<string, string | undefined>,
  name: string,
): string {
  const result = env[name]?.trim().toLowerCase() ?? '';
  return result === 'undefined' || result === 'null' ? '' : result;
}

export function createGoGoPassAdmissionOptions(
  env: Record<string, string | undefined> = process.env,
): GoGoPassAdmissionOptions {
  const sales = rawFlag(env, 'GOGOPASS_SALES_OPEN');
  return {
    publicAdmissionEnabled: isEnabledFlag(
      rawFlag(env, 'GOGOPASS_PUBLIC_ADMISSION_ENABLED'),
    ),
    // Only 1/true/yes open sales. `0`/`false`/`no` and any typo close them:
    // a kill switch must never fail open.
    salesOpen: sales ? isEnabledFlag(sales) : null,
  };
}

/** Already-loaded facts about one account; no I/O happens in this module. */
export type GoGoPassAdmissionFacts = {
  hasManualMembership: boolean;
  /** Public only: the account settles in {@link GOGOPASS_SALES_MARKET}. */
  inSalesMarket: boolean;
  /** Pilot only: the account is on the invite list. */
  pilotEligible: boolean;
  /** Pilot only: a seat is free or this account already holds one. */
  pilotSeatAvailable: boolean;
  /** A permit is `purchase_started`: a store charge may still be in flight. */
  purchasePending: boolean;
  purchaseScheduleOpen: boolean;
  /** Pilot only: no published Quest would silently omit the boost. */
  questCompatible: boolean;
  tierActive: boolean;
};

export type GoGoPassAdmissionDecision = {
  admissionReason?: GoGoPassAdmissionReason;
  enrollmentOpen: boolean;
};

function salesClosed(options: GoGoPassAdmissionOptions): boolean {
  return options.publicAdmissionEnabled
    ? options.salesOpen !== true
    : options.salesOpen === false;
}

/**
 * The single admission chain behind both the status projection and the
 * pre-charge checks, so the two can never disagree. The first failing gate
 * is the reason. `purchase_reconciliation_pending` outranks every gate but
 * does not close enrollment on its own: the attempt that owns the pending
 * charge may still retry, anyone else is refused by the permit fence.
 *
 * Pilot precedence is exactly the pre-A2 order (invite, manual membership,
 * tier, schedule, Quest compatibility, capacity); an explicit sales close
 * slots in after the tier.
 */
export function resolveGoGoPassAdmission(
  options: GoGoPassAdmissionOptions,
  facts: GoGoPassAdmissionFacts,
): GoGoPassAdmissionDecision {
  const gates: ReadonlyArray<readonly [boolean, GoGoPassAdmissionReason]> =
    options.publicAdmissionEnabled
      ? [
          [!facts.inSalesMarket, 'not_in_region'],
          [facts.hasManualMembership, 'manual_membership_conflict'],
          [!facts.tierActive, 'tier_unavailable'],
          [salesClosed(options), 'sales_closed'],
          [!facts.purchaseScheduleOpen, 'purchase_not_open'],
        ]
      : [
          [!facts.pilotEligible, 'pilot_not_invited'],
          [facts.hasManualMembership, 'manual_membership_conflict'],
          [!facts.tierActive, 'tier_unavailable'],
          [salesClosed(options), 'sales_closed'],
          [!facts.purchaseScheduleOpen, 'purchase_not_open'],
          [!facts.questCompatible, 'quest_incompatible'],
          [!facts.pilotSeatAvailable, 'pilot_capacity_reached'],
        ];
  const blocker = gates.find(([blocked]) => blocked)?.[1];
  const admissionReason: GoGoPassAdmissionReason | undefined =
    facts.purchasePending ? 'purchase_reconciliation_pending' : blocker;
  return {
    enrollmentOpen: blocker === undefined,
    ...(admissionReason ? { admissionReason } : {}),
  };
}
