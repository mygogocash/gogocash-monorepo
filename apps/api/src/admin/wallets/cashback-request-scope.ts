import { BadRequestException } from '@nestjs/common';

/**
 * Scope and input rules for resolving a pending "Extra cashback" request.
 *
 * Kept out of WalletsService so the rules are testable without dragging in the
 * withdraw/involve/media service graph, and so the ONE thing that bounds this
 * route's authority — the offer-name scope — is a named export rather than a
 * literal buried in a query.
 */

/**
 * The offer name that marks a conversion as an operator-filed cashback
 * request rather than an affiliate sale.
 *
 * This is the authorization boundary of the resolve route, not a label. A
 * pending Involve conversion and a pending cashback request are both "pending
 * rows a superadmin could flip to approved", and flipping to approved IS the
 * credit (checkWithdraw aggregates approved conversions as balance). Without
 * this scope the route would approve any provider conversion by id — minting
 * balance nobody requested and bypassing the provider's own settlement.
 *
 * Must stay byte-identical to `pendingExtraCashbackRequests` in
 * apps/admin/src/lib/cashbackRequests.ts, which is what decides the rows an
 * operator is shown.
 */
export const EXTRA_CASHBACK_OFFER_NAME = 'Extra cashback';

/**
 * Exact stored value, deliberately not the tolerant matcher used on read
 * paths. The admin client selects requests with a strict `=== 'pending'`
 * comparison, so tolerating padded/mixed-case variants here would make a row
 * resolvable that no operator was ever shown.
 */
export const CASHBACK_REQUEST_PENDING_STATUS = 'pending';

/** Canonical refusal state, matching REJECTED_STATUSES in the lifecycle service. */
export const CASHBACK_REQUEST_REJECTED_STATUS = 'rejected';

export const MAX_CASHBACK_REQUEST_REASON_LENGTH = 500;

export type CashbackRequestAction = 'approve' | 'reject';

/**
 * The route parameter is a NUMERIC network conversion id, not a Mongo `_id`.
 *
 * Negative values are legitimate: `addManualConversion` namespaces admin rows
 * into a negative numeric range. Zero is refused because it is the sentinel
 * `conversion_id` used by non-conversion point grants, so it can never name a
 * real cashback request.
 */
export function requireCashbackRequestConversionId(raw: unknown): number {
  const value =
    typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim()
        ? Number(raw.trim())
        : Number.NaN;
  if (!Number.isSafeInteger(value) || value === 0) {
    throw new BadRequestException(
      'That cashback request id is not a usable conversion id.',
    );
  }
  return value;
}

/**
 * Exact literals only. Both callers (the web admin and admin-native) send a
 * typed `"approve" | "reject"` union, so tolerating case or padding buys
 * nothing and would let a mistyped value through the second gate behind the
 * global ValidationPipe.
 */
export function requireCashbackRequestAction(
  raw: unknown,
): CashbackRequestAction {
  if (raw !== 'approve' && raw !== 'reject') {
    throw new BadRequestException('action must be approve or reject.');
  }
  return raw;
}

/** Absent stays absent as `''`; the decision record always carries the field. */
export function normalizeCashbackRequestReason(raw: unknown): string {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') {
    throw new BadRequestException('reason must be text.');
  }
  const trimmed = raw.trim();
  if (trimmed.length > MAX_CASHBACK_REQUEST_REASON_LENGTH) {
    throw new BadRequestException(
      `reason must not exceed ${MAX_CASHBACK_REQUEST_REASON_LENGTH} characters.`,
    );
  }
  return trimmed;
}

/** Approve credits by transitioning to approved; reject closes the request. */
export function cashbackRequestResolvedStatus(
  action: CashbackRequestAction,
  approvedStatus: string,
): string {
  return action === 'approve'
    ? approvedStatus
    : CASHBACK_REQUEST_REJECTED_STATUS;
}
