/**
 * #3108 slice 3: the rules the Unclaimed list and Attach member share. No I/O:
 * the service reads the claims and the order, and these functions say what
 * they mean.
 *
 * Owner decisions behind them: 2 Oct 2026 (no order leaves the flow; an order
 * with no owner goes to a team list, and a member's missing-order claim
 * attaches it) and 20 Oct 2026 (a click-log match attaches only one clear
 * member, never a pick between two). Attach member refuses an order another
 * member claimed. An attach with no claim at all stays allowed (#3095 step 2b),
 * for a Super Admin only (#5862 R-L2, `assertNoClaimAttachAllowed` in the
 * service).
 */
import { normalizeMissionOrderStatus } from 'src/admin/missing-orders/missing-order-status';
import {
  isRejectedConversionStatus,
  isReleasableOriginalConversionStatus,
} from 'src/common/conversion-status';
import { normalizeClaimOrderNumber } from 'src/offer/missing-order-tracked-order';

/** A member id as the 24-character lower-case hex the claims store. */
const MEMBER_ID = /^[a-f0-9]{24}$/;

/** One open missing-order claim, as the list and the fence read it. */
export type ClaimRef = {
  claim_id: string;
  user_id: string;
  order_number: string;
  status: 'pending' | 'under_review' | 'approved';
  programme: string | null;
  provider_offer_id: number | null;
  filed_at: string | null;
};

export type ClaimMatch = { claims: ClaimRef[]; claimant_ids: string[] };

export type ClaimFenceRefusal =
  | 'no_order_number'
  | 'order_number_not_on_order'
  | 'claims_unreadable'
  | 'claims_conflict'
  | 'claimed_by_other_member';

export type UnclaimedAttachBlock =
  | 'not_involve'
  | 'partner_rejected'
  | 'partner_status_unknown'
  | 'fx_pending'
  | 'no_order_number'
  | 'claims_unreadable'
  | 'claims_conflict';

/**
 * Every open claim (rejected claims never count), keyed by each order number it
 * names. The claim's number is the typed `order_id`, or the legacy `orderId`
 * when that is blank, folded the same way the order's numbers are.
 */
export function claimRefsByOrderNumber(
  rows: readonly Record<string, unknown>[],
): Map<string, ClaimRef[]> {
  const byOrderNumber = new Map<string, ClaimRef[]>();
  for (const row of rows) {
    const status = normalizeMissionOrderStatus(row.status);
    if (status === 'rejected') continue;
    const userId = String(row.user_id ?? '')
      .trim()
      .toLowerCase();
    if (!MEMBER_ID.test(userId)) continue;
    const orderNumber =
      normalizeClaimOrderNumber(row.order_id) ??
      normalizeClaimOrderNumber(row.orderId);
    if (orderNumber === null) continue;
    const ref: ClaimRef = {
      claim_id: String(row._id),
      user_id: userId,
      order_number: orderNumber,
      status,
      programme: programmeOf(row.offer_snapshot),
      provider_offer_id: providerOfferIdOf(row.offer_snapshot),
      filed_at: filedAtOf(row.createdAt),
    };
    const list = byOrderNumber.get(orderNumber) ?? [];
    list.push(ref);
    byOrderNumber.set(orderNumber, list);
  }
  return byOrderNumber;
}

/**
 * The claims that name any of the order's numbers: one entry per claim (a claim
 * under two numbers counts once), earliest filing first, then by claim id. The
 * claimants are the distinct member ids, sorted.
 */
export function matchClaims(
  orderNumbers: readonly string[],
  byOrderNumber: ReadonlyMap<string, readonly ClaimRef[]>,
): ClaimMatch {
  const seen = new Map<string, ClaimRef>();
  for (const orderNumber of orderNumbers) {
    for (const ref of byOrderNumber.get(orderNumber) ?? []) {
      if (!seen.has(ref.claim_id)) seen.set(ref.claim_id, ref);
    }
  }
  const claims = [...seen.values()].sort(byFiling);
  const claimantIds = [...new Set(claims.map((ref) => ref.user_id))].sort();
  return { claims, claimant_ids: claimantIds };
}

/**
 * The first fence that refuses an Attach member, in the order the screen names
 * them, or null when the attach may go on. `match` is null when the claims could
 * not be read: that refuses, it never reads as "no claim".
 */
export function claimFenceRefusal(input: {
  orderNumbers: readonly string[];
  orderId: string;
  userId: string;
  match: ClaimMatch | null;
}): ClaimFenceRefusal | null {
  if (input.orderNumbers.length === 0) return 'no_order_number';
  const named = normalizeClaimOrderNumber(input.orderId);
  if (named === null || !input.orderNumbers.includes(named)) {
    return 'order_number_not_on_order';
  }
  if (input.match === null) return 'claims_unreadable';
  if (input.match.claimant_ids.length >= 2) return 'claims_conflict';
  if (
    input.match.claimant_ids.length === 1 &&
    input.match.claimant_ids[0] !== input.userId.trim().toLowerCase()
  ) {
    return 'claimed_by_other_member';
  }
  return null;
}

/**
 * What an attach preview is bound to, with the claims: every claim's id, member,
 * status and order number. A claim filed, withdrawn or moved since the preview
 * changes this and refuses the apply.
 */
export function claimMatchState(match: ClaimMatch): string[][] {
  return match.claims.map((ref) => [
    ref.claim_id,
    ref.user_id,
    ref.status,
    ref.order_number,
  ]);
}

/**
 * Why the Unclaimed list offers no Attach member button for a row, in the
 * order the screen names them, or null when the row can be attached. The
 * partner status must be one the reviewed release can restore, and a missing
 * source counts as Involve (legacy rows).
 */
export function unclaimedAttachBlock(input: {
  source: unknown;
  partnerStatus: unknown;
  awaitingFx: boolean;
  orderNumbers: readonly string[];
  match: ClaimMatch | null;
}): UnclaimedAttachBlock | null {
  if (
    input.source !== undefined &&
    input.source !== null &&
    input.source !== 'involve'
  ) {
    return 'not_involve';
  }
  if (isRejectedConversionStatus(input.partnerStatus)) {
    return 'partner_rejected';
  }
  if (!isReleasableOriginalConversionStatus(input.partnerStatus)) {
    return 'partner_status_unknown';
  }
  if (input.awaitingFx) return 'fx_pending';
  if (input.orderNumbers.length === 0) return 'no_order_number';
  if (input.match === null) return 'claims_unreadable';
  if (input.match.claimant_ids.length >= 2) return 'claims_conflict';
  return null;
}

function byFiling(a: ClaimRef, b: ClaimRef): number {
  return (
    compareText(a.filed_at ?? '', b.filed_at ?? '') ||
    compareText(a.claim_id, b.claim_id)
  );
}

function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function offerSnapshotField(snapshot: unknown, key: string): unknown {
  return snapshot && typeof snapshot === 'object'
    ? (snapshot as Record<string, unknown>)[key]
    : undefined;
}

function programmeOf(snapshot: unknown): string | null {
  const name = offerSnapshotField(snapshot, 'name');
  return typeof name === 'string' && name.trim() !== '' ? name : null;
}

function providerOfferIdOf(snapshot: unknown): number | null {
  const raw = offerSnapshotField(snapshot, 'provider_offer_id');
  if (typeof raw !== 'number' && typeof raw !== 'string') return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function filedAtOf(createdAt: unknown): string | null {
  if (!(createdAt instanceof Date) && typeof createdAt !== 'string') {
    return null;
  }
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
