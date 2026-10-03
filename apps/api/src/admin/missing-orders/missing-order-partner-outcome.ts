/**
 * What the partner answered for claims admin has submitted. Our side ends at
 * Submit; the partner approves or rejects the ORDER, and that answer arrives
 * as its own conversion carrying the shop's order number in one of the
 * partner's order fields (Involve Shopee: adv_sub2; Shopee TH may send
 * `checkout_id | order_id`, #3093). One order can arrive as several
 * conversions, one per item. Which parts of a conversion are order numbers is
 * the shared reading in `offer/missing-order-tracked-order.ts` (#3094).
 *
 * A claim only ever reads the claimant's own conversions: two members can
 * type the same order number, and one member's answer is not the other's.
 */
import {
  conversionOrderNumbers,
  normalizeClaimOrderNumber,
} from 'src/offer/missing-order-tracked-order';

export interface OutcomeConversion {
  user_id?: unknown;
  conversion_status?: string;
  adv_sub1?: string;
  adv_sub2?: string;
  adv_sub3?: string;
  adv_sub4?: string;
  adv_sub5?: string;
}

export interface OutcomeClaim {
  user_id?: unknown;
  order_id?: string;
  /** Legacy claims kept the order number here. */
  orderId?: string;
}

const APPROVED_STATUSES = new Set(['approved', 'paid']);
const REJECTED_STATUS = 'rejected';
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** The member id as 24 hex characters, or '' when there is none. */
function memberKey(userId: unknown): string {
  if (userId === null || userId === undefined) return '';
  const key = String(userId);
  return OBJECT_ID_HEX.test(key) ? key.toLowerCase() : '';
}

/**
 * Each claimant's order numbers, in the shared normalized reading. Claims with
 * no member, or an order number too short or unsafe to look up, are left out
 * and count in neither approved nor rejected.
 */
export function claimOrderNumbersByUser(
  claims: readonly OutcomeClaim[],
): Map<string, Set<string>> {
  const byUser = new Map<string, Set<string>>();
  for (const claim of claims) {
    const member = memberKey(claim.user_id);
    const order = normalizeClaimOrderNumber(claim.order_id ?? claim.orderId);
    if (!member || !order) continue;
    const orders = byUser.get(member) ?? new Set<string>();
    orders.add(order);
    byUser.set(member, orders);
  }
  return byUser;
}

/**
 * Approved when any item of the order is approved or paid; rejected when every
 * item the partner reported is rejected; otherwise the partner has not
 * answered yet and the claim counts in neither. A claim reads only the
 * conversions of its own member.
 */
export function partnerOutcomeCounts(
  claims: readonly OutcomeClaim[],
  conversions: readonly OutcomeConversion[],
): { submitted: number; approved: number; rejected: number } {
  const statusesByMemberOrder = new Map<string, string[]>();
  for (const conversion of conversions) {
    const member = memberKey(conversion.user_id);
    if (!member) continue;
    const status = String(conversion.conversion_status ?? '')
      .trim()
      .toLowerCase();
    for (const order of conversionOrderNumbers(conversion)) {
      const key = `${member}:${order}`;
      statusesByMemberOrder.set(key, [
        ...(statusesByMemberOrder.get(key) ?? []),
        status,
      ]);
    }
  }

  let approved = 0;
  let rejected = 0;
  for (const claim of claims) {
    const member = memberKey(claim.user_id);
    const order = normalizeClaimOrderNumber(claim.order_id ?? claim.orderId);
    const statuses =
      member && order
        ? (statusesByMemberOrder.get(`${member}:${order}`) ?? [])
        : [];
    if (statuses.some((status) => APPROVED_STATUSES.has(status))) {
      approved += 1;
    } else if (
      statuses.length > 0 &&
      statuses.every((status) => status === REJECTED_STATUS)
    ) {
      rejected += 1;
    }
  }
  return { submitted: claims.length, approved, rejected };
}
