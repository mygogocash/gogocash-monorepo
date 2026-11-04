import { withoutPartnerRejectionNotes } from 'src/common/conversion-rejection-reason';

import type { Withdraw } from './schemas/withdraw.schema';

/**
 * The only withdraw fields a signed-in member may read about their own
 * withdrawals: `POST /withdraw/list-check` (`withdrawList`), `GET /withdraw`
 * (`data`) and `GET /withdraw/detail/:id`.
 *
 * The customer app reads these in three places, and
 * `member-withdraw.contract.spec.ts` keeps this list in step with each:
 *  - the wallet feed (`mapWithdraw` in apps/app/src/api/walletTransactions.ts),
 *  - the bank-details correction panel (`selectAwaitingPayoutCorrections` in
 *    apps/app/src/withdraw/payoutDetailCorrection.ts),
 *  - the support chat withdrawal picker (`parseWithdrawalOptions` in
 *    apps/app/src/screens/v2/activity/support/supportContextOptions.ts).
 *
 * `payout_correction_fields` and `payout_correction_note` are written by an
 * admin, but they are written FOR the member: the correction panel shows the
 * note and the fields name what to fix. They are the only admin-authored text
 * kept here. `return_fixed_at` (#3113) tells the panel whether a returned
 * transfer is still waiting for the member's fix.
 *
 * Everything else stays server-side: staff notes (`admin_flag_reason`,
 * `rejection_reason` and `return_reason`, which the schema keeps admin-only
 * until someone decides to show them, the bank's `return_evidence_file`, and
 * the machine-owned `flag_reason`), admin ids (`approved_by`, `paid_by`,
 * `returned_by`, `payout_correction_requested_by`), command and signing internals
 * (`idempotency_key`, `idempotency_effect_hash`, every `authorization_*` and
 * `chain_record_*` field), MyCashback companion bookkeeping, fee and coupon
 * snapshots, and the previous account snapshot. Admin routes keep the full
 * record behind admin auth. The PDPA data export uses its own superset,
 * `PDPA_WITHDRAW_EXPORT_FIELDS`, and this list must not grow for it.
 */
export const MEMBER_WITHDRAW_FIELDS = [
  '_id',
  'status',
  'method',
  'currency',
  'amount_net',
  'amount_total',
  'bank_name',
  'account_number',
  'account_name',
  'payout_correction_fields',
  'payout_correction_note',
  // #3113: when the member fixed a returned transfer. Unset means the panel
  // still asks for the fix; the return's reason and evidence stay admin-only.
  'return_fixed_at',
  // #3473: the payout-details deadline the daily expiry job stamps on a waiting
  // request. The correction panel shows its last day. Absent until stamped, and
  // never stamped for a member the job cannot email.
  'payout_correction_expires_at',
  'createdAt',
  'updatedAt',
] as const;

export type MemberWithdrawField = (typeof MEMBER_WITHDRAW_FIELDS)[number];

/** A withdraw row as Mongo returns it (`lean()`), timestamps included. */
type StoredWithdraw = Withdraw & {
  _id: unknown;
  createdAt: Date | string;
  updatedAt: Date | string;
};

export type MemberWithdraw = Partial<Pick<StoredWithdraw, MemberWithdrawField>>;

/**
 * Allowlist projection for one stored withdraw row.
 *
 * Values are copied as stored, never coerced: the app falls back from
 * `amount_net` to `amount_total` and from `createdAt` to `updatedAt`, so
 * writing a 0 or an empty string for a missing field would change the number
 * or the date a member sees. A field absent on the row stays absent here.
 *
 * A field added to the withdraw schema later stays private until it is added
 * to `MEMBER_WITHDRAW_FIELDS` on purpose.
 */
export function toMemberWithdraw(row: object): MemberWithdraw {
  const projected: Record<string, unknown> = {};
  if (!row || typeof row !== 'object') return projected;
  const stored = row as Record<string, unknown>;
  for (const field of MEMBER_WITHDRAW_FIELDS) {
    const value = stored[field];
    if (value !== undefined) projected[field] = value;
  }
  return projected as MemberWithdraw;
}

/** `GET /withdraw/detail/:id`: a missing row stays `null`. */
export function toMemberWithdrawDetail(
  row: object | null | undefined,
): MemberWithdraw | null {
  return row ? toMemberWithdraw(row) : null;
}

/**
 * The fields the PDPA data export may carry for one withdrawal: the app
 * allowlist plus the member's own payout facts. A superset of
 * `MEMBER_WITHDRAW_FIELDS`, which stays the app's allowlist.
 */
export const PDPA_WITHDRAW_EXPORT_FIELDS = [
  ...MEMBER_WITHDRAW_FIELDS,
  'tx_hash',
  'chain',
  'address',
  'paid_at',
  'rate',
  'market',
  'withdraw_fee_base',
  'withdraw_fee_discount',
  'withdraw_fee_final',
  'coupon_code',
  'percent_fee',
  'approved_at',
  'returned_at',
  'gogopass_fee_waiver',
  'gogopass_benefit_period_start',
  'gogopass_benefit_period_end',
  'payout_correction_requested_at',
  'payout_correction_corrected_at',
  'conversion_id',
  'payout_correction_previous_account_number',
  'payout_correction_previous_account_name',
  'payout_correction_previous_bank_name',
] as const;

/** The PDPA export's projection of one stored withdraw row. */
export type PdpaWithdraw = Partial<
  Pick<StoredWithdraw, (typeof PDPA_WITHDRAW_EXPORT_FIELDS)[number]>
>;

/**
 * Allowlist projection for the PDPA data export. It is the export's superset:
 * the member's own payout facts and former bank details, never staff ids, staff
 * notes, fraud flags or signing and idempotency internals. The rejection and
 * return reasons are operator notes written in the admin and are not disclosed
 * (founder decision 2026-10-25, revised the same day); the member already sees
 * the status. The gather does not select the `select: false` `return_reason`.
 *
 * Values are copied as stored, as in `toMemberWithdraw`: a field absent on the
 * row stays absent.
 */
export function toPdpaWithdraw(row: object): PdpaWithdraw {
  const projected: Record<string, unknown> = {};
  if (!row || typeof row !== 'object') return projected;
  const stored = row as Record<string, unknown>;
  for (const field of PDPA_WITHDRAW_EXPORT_FIELDS) {
    const value = stored[field];
    if (value !== undefined) projected[field] = value;
  }
  return projected as PdpaWithdraw;
}

/** Conversion rows without the partner's rejection note (#3131). */
function memberConversionRows(rows: unknown): unknown {
  return Array.isArray(rows) ? withoutPartnerRejectionNotes(rows) : rows;
}

/** The `data` status buckets, with their `items` projected the same way. */
function memberConversionBuckets(data: unknown): unknown {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  let changed = false;
  const buckets: Record<string, unknown> = {};
  for (const [status, bucket] of Object.entries(data)) {
    const items = (bucket as { items?: unknown } | null)?.items;
    const projected = memberConversionRows(items);
    if (projected !== items) {
      changed = true;
      buckets[status] = { ...(bucket as object), items: projected };
    } else {
      buckets[status] = bucket;
    }
  }
  return changed ? buckets : data;
}

/**
 * `POST /withdraw/list-check` for the member. Every other key (summaries,
 * conversions, fee, saved methods, the member's own profile summary) is passed
 * through, so the wallet balance and history totals are the values the admin
 * route returns, with one difference made upstream: the service already sends
 * each conversion in the member's words, pending, approved or rejected, and
 * its buckets and totals follow them (#3095, #3107, `memberStatusWords`).
 * The withdraw rows are projected, and a
 * conversion that carries a rejection reason type loses the partner's own note
 * (#3131): the type says why, and the note is admin-only. Amounts are never
 * touched.
 */
export function toMemberListCheck<T extends { withdrawList?: unknown }>(
  result: T,
): Omit<T, 'withdrawList'> & { withdrawList: MemberWithdraw[] } {
  const rows: unknown[] = Array.isArray(result?.withdrawList)
    ? result.withdrawList
    : [];
  const conversions = (result && typeof result === 'object' ? result : {}) as {
    allConversions?: unknown;
    data?: unknown;
  };
  return {
    ...result,
    ...('allConversions' in conversions
      ? { allConversions: memberConversionRows(conversions.allConversions) }
      : {}),
    ...('data' in conversions
      ? { data: memberConversionBuckets(conversions.data) }
      : {}),
    withdrawList: rows.map((row) => toMemberWithdraw(row as object)),
  };
}

/**
 * The only fields of one approved purchase row that `POST /withdraw/check`
 * returns to the member (#3130). No client reads them today: the app reads the
 * totals and whether `data` is empty. So the list is the purchase's identity
 * only.
 *
 * Everything else stays server-side on this route: the stored postback (`raw`),
 * staff stamps and notes, flag reasons, partner remarks, the partner payout
 * (GoGoCash's commission, not the member's amount), the stamped terms, the
 * catalog snapshots, the click ids and the joined offer document. A field added
 * to the conversion schema later stays private until someone adds it here on
 * purpose.
 */
const MEMBER_CHECK_CONVERSION_FIELDS = [
  'conversion_id',
  'offer_id',
  'offer_name',
  'currency',
  'conversion_status',
  'datetime_conversion',
] as const;

/**
 * Allowlist projection for the conversion rows of `POST /withdraw/check`. Each
 * object row becomes a new object holding only the allowlisted fields whose
 * value is not `undefined`, copied as stored. A row that is not an object
 * (`null` included) passes through, and so does a `data` that is not an array.
 * The array length never changes, and the input is never mutated.
 */
function toMemberCheckConversionRows(data: unknown): unknown {
  if (!Array.isArray(data)) return data;
  return data.map((row: unknown) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return row;
    const stored = row as Record<string, unknown>;
    const projected: Record<string, unknown> = {};
    for (const field of MEMBER_CHECK_CONVERSION_FIELDS) {
      const value = stored[field];
      if (value !== undefined) projected[field] = value;
    }
    return projected;
  });
}

/**
 * `POST /withdraw/check` for the member: each conversion row keeps only the
 * purchase identity (#3130). The totals, the fee and every other top-level key
 * pass through untouched.
 */
export function toMemberCheckWithdraw<T extends { data?: unknown }>(
  result: T,
): Omit<T, 'data'> & { data?: unknown } {
  if (!result || typeof result !== 'object' || !('data' in result)) {
    return result;
  }
  return { ...result, data: toMemberCheckConversionRows(result.data) };
}

/** `GET /withdraw` for the member: counters untouched, rows projected. */
export function toMemberWithdrawPage<T extends { data?: unknown }>(
  page: T,
): Omit<T, 'data'> & { data: MemberWithdraw[] } {
  const rows: unknown[] = Array.isArray(page?.data) ? page.data : [];
  return {
    ...page,
    data: rows.map((row) => toMemberWithdraw(row as object)),
  };
}

/**
 * The member create routes (`POST /withdraw`, `/withdraw/bank-transfer`,
 * `/withdraw/request-manual`) answer with an envelope around the stored
 * record: `{ message, data, status, reused }` or `{ success, data, reused }`.
 * An idempotent retry returns the first record for that command key, which by
 * then may carry staff notes and admin ids, so `data` is projected like the
 * reads. The envelope keys are passed through untouched: the app checks
 * `status === 'success'` or `success === true` plus `data._id` and
 * `data.status`. A bare record (no `data` object) is projected as a whole.
 */
export function toMemberWithdrawCommand<T extends object>(
  response: T,
): Omit<T, 'data'> & { data?: MemberWithdraw } {
  if (!response || typeof response !== 'object') return response;
  const envelope = response as T & { data?: unknown };
  if (envelope.data && typeof envelope.data === 'object') {
    return { ...envelope, data: toMemberWithdraw(envelope.data) };
  }
  return toMemberWithdraw(response) as Omit<T, 'data'>;
}
