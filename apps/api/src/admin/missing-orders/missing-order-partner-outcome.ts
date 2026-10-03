/**
 * What the partner answered for claims admin has submitted. Our side ends at
 * Submit; the partner approves or rejects the ORDER, and that answer arrives
 * as its own conversion carrying the shop's order number in one of the
 * partner's order fields (Involve Shopee: adv_sub2; Shopee TH may send
 * `checkout_id | order_id`, #3093). One order can arrive as several
 * conversions, one per item. Which parts of a conversion are order numbers is
 * the shared reading in `offer/missing-order-tracked-order.ts` (#3094).
 */
import { conversionOrderNumbers } from 'src/offer/missing-order-tracked-order';

export interface OutcomeConversion {
  conversion_status?: string;
  adv_sub1?: string;
  adv_sub2?: string;
  adv_sub3?: string;
  adv_sub4?: string;
  adv_sub5?: string;
}

export interface OutcomeClaim {
  order_id?: string;
  /** Legacy claims kept the order number here. */
  orderId?: string;
}

export const PARTNER_ORDER_FIELDS = [
  'adv_sub1',
  'adv_sub2',
  'adv_sub3',
  'adv_sub4',
  'adv_sub5',
] as const;

const APPROVED_STATUSES = new Set(['approved', 'paid']);
const REJECTED_STATUS = 'rejected';

/** Order numbers compare trimmed and case-blind: customers type them by hand. */
function normalizeOrderNumber(value: unknown): string {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

function claimOrderNumber(claim: OutcomeClaim): string {
  return normalizeOrderNumber(claim.order_id ?? claim.orderId);
}

/**
 * The values to look an order up by in the conversion store, which keeps the
 * partner's own spelling: as typed, and in upper case.
 */
export function orderNumberLookupValues(
  claims: readonly OutcomeClaim[],
): string[] {
  const values = new Set<string>();
  for (const claim of claims) {
    const typed = String(claim.order_id ?? claim.orderId ?? '').trim();
    if (!typed) continue;
    values.add(typed);
    values.add(typed.toUpperCase());
  }
  return [...values];
}

/**
 * Approved when any item of the order is approved or paid; rejected when every
 * item the partner reported is rejected; otherwise the partner has not
 * answered yet and the claim counts in neither.
 */
export function partnerOutcomeCounts(
  claims: readonly OutcomeClaim[],
  conversions: readonly OutcomeConversion[],
): { submitted: number; approved: number; rejected: number } {
  const statusesByOrder = new Map<string, string[]>();
  for (const conversion of conversions) {
    const status = String(conversion.conversion_status ?? '')
      .trim()
      .toLowerCase();
    for (const order of conversionOrderNumbers(conversion)) {
      statusesByOrder.set(order, [
        ...(statusesByOrder.get(order) ?? []),
        status,
      ]);
    }
  }

  let approved = 0;
  let rejected = 0;
  for (const claim of claims) {
    const statuses = statusesByOrder.get(claimOrderNumber(claim)) ?? [];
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
