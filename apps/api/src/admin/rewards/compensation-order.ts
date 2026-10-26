/**
 * #3114: a compensation names the partner order it pays for.
 *
 * A compensation credits a member for an order the partner never tracked. Unless
 * the credit is linked to that order, a later partner confirmation of the same
 * order pays the member a second time. This module owns the one link (the
 * `compensation_order` record), the one match key, and the grant-time refusals.
 * The ingest hold and the claim-attach read the same filter, so the grant and
 * the hold cannot drift apart.
 *
 * The match is on the member and the order number only. Partner and shop are
 * recorded for the books and never narrow the match, so a wrong sibling offer
 * or the other network a brand runs on cannot reopen a second payment. Every
 * lookup is scoped to one member's `user_id`.
 *
 * Residual risk (review of #3114): a partner row is keyed only when the #3093
 * reader finds its order number in an adv_sub field. The AccessTrade and
 * Optimise mappers write no adv_sub field, so every AccessTrade and Optimise
 * row, and an Involve row whose adv_sub2 is not order-shaped, gets neither the
 * grant check nor the hold. For that reason compensation is open for Involve
 * orders only.
 */
import { BadRequestException, ConflictException } from '@nestjs/common';
import type { ClientSession, Model, Types } from 'mongoose';
import {
  canonicalConversionStatus,
  isRejectedConversionStatus,
} from 'src/common/conversion-status';
import type { WalletAdjustment } from 'src/admin/wallets/schemas/wallet-adjustment.schema';
import type { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import type { Offer } from 'src/offer/schemas/offer.schema';
import {
  claimedOrderFilter,
  normalizeClaimOrderNumber,
  TRACKED_ORDER_PROJECTION,
  trackedOrderFilter,
} from 'src/offer/missing-order-tracked-order';
import type { Conversion } from 'src/withdraw/schemas/conversion.schema';
import {
  MERCHANT_ORDER_ADV_SUB_FIELDS,
  readMerchantOrder,
} from 'src/quest-task-engine/merchant-order-claim';

/**
 * The partners a compensation's order can come from. Involve only: its rows
 * carry the order number in an adv_sub field, which the #3093 reader keys.
 * AccessTrade and Optimise rows do not (their mappers write no adv_sub field),
 * so a compensation for them would be neither checked nor held. Widen this list
 * only with a mapper change that carries the order number into an adv_sub field.
 */
export const COMPENSATION_PARTNERS = ['involve'] as const;
export type CompensationPartner = (typeof COMPENSATION_PARTNERS)[number];

/** Partners refused until their rows carry the order number. */
const PARTNERS_WITHOUT_ORDER_NUMBER = ['accesstrade', 'optimise'] as const;

/** Shop names are cut to this length when they are stored on the link. */
const COMPENSATION_SHOP_NAME_MAX = 200;

/** What the admin types: the partner, the shop's offer ID, the order number. */
export type CompensationOrderInput = {
  partner: CompensationPartner;
  shop_offer_id: number;
  order_number: string;
};

/** The link stored on the credit: the input, the shop read from the catalogue, and the match key. */
export type CompensationOrderRecord = CompensationOrderInput & {
  shop_merchant_id: number;
  shop_name: string;
  order_number_key: string;
};

export type CompensationOrderFields = {
  order_partner?: unknown;
  order_shop_offer_id?: unknown;
  order_number?: unknown;
};

function refuse(code: string, message: string): BadRequestException {
  return new BadRequestException({ code, message });
}

/**
 * The order the admin named, validated, or null when the request names no
 * order. Naming some of the three fields is refused: a half-named order links to
 * nothing.
 */
export function readCompensationOrderInput(
  dto: CompensationOrderFields,
): CompensationOrderInput | null {
  const named = [
    dto.order_partner,
    dto.order_shop_offer_id,
    dto.order_number,
  ].filter((value) => value !== undefined && value !== null);
  if (named.length === 0) return null;
  if (named.length < 3) {
    throw refuse(
      'COMPENSATION_ORDER_REQUIRED',
      'A compensation must name its order: partner, shop offer ID and order number. Nothing was credited.',
    );
  }
  const partner =
    typeof dto.order_partner === 'string'
      ? dto.order_partner.trim().toLowerCase()
      : '';
  if ((PARTNERS_WITHOUT_ORDER_NUMBER as readonly string[]).includes(partner)) {
    throw refuse(
      'COMPENSATION_PARTNER_UNSUPPORTED',
      'Compensation is open for Involve orders only: AccessTrade and Optimise rows do not carry the order number yet. Nothing was credited.',
    );
  }
  if (!(COMPENSATION_PARTNERS as readonly string[]).includes(partner)) {
    throw refuse(
      'COMPENSATION_PARTNER_INVALID',
      'The partner must be involve. Nothing was credited.',
    );
  }
  const shopOfferId = dto.order_shop_offer_id;
  if (
    typeof shopOfferId !== 'number' ||
    !Number.isSafeInteger(shopOfferId) ||
    shopOfferId < 1
  ) {
    throw refuse(
      'COMPENSATION_SHOP_INVALID',
      'The shop offer ID must be a whole number of 1 or more. Nothing was credited.',
    );
  }
  const typed = typeof dto.order_number === 'string' ? dto.order_number : '';
  if (normalizeClaimOrderNumber(typed) === null) {
    throw refuse(
      'COMPENSATION_ORDER_NUMBER_INVALID',
      'The order number must be 4 to 64 letters, digits, dots, slashes or hyphens, with at least one digit, and not a date. Nothing was credited.',
    );
  }
  return {
    partner: partner as CompensationPartner,
    shop_offer_id: shopOfferId,
    order_number: typed.normalize('NFKC').trim(),
  };
}

/**
 * The shop the admin's offer ID names, read from the offers catalogue. Involve
 * asks its own offers first and then the legacy rows that carry no source,
 * which is the explicit-then-legacy order of the ingest's merchant lookup
 * (without its relink step: the admin types the catalogue's own offer ID).
 */
export async function resolveCompensationShop(
  offerModel: Model<Offer>,
  input: CompensationOrderInput,
): Promise<CompensationOrderRecord> {
  const lookups: Record<string, unknown>[] = [
    { offer_id: input.shop_offer_id, source: 'involve' },
    { offer_id: input.shop_offer_id, source: { $exists: false } },
  ];
  let offer: { merchant_id?: unknown; offer_name?: unknown } | null = null;
  for (const filter of lookups) {
    offer = (await offerModel
      .findOne(filter as never)
      .select('merchant_id offer_name')
      .lean()) as unknown as {
      merchant_id?: unknown;
      offer_name?: unknown;
    } | null;
    if (offer) break;
  }
  const merchantId = Number(offer?.merchant_id);
  const shopName =
    typeof offer?.offer_name === 'string'
      ? offer.offer_name.trim().slice(0, COMPENSATION_SHOP_NAME_MAX)
      : '';
  if (
    !offer ||
    !Number.isSafeInteger(merchantId) ||
    merchantId <= 0 ||
    !shopName
  ) {
    throw refuse(
      'COMPENSATION_SHOP_NOT_FOUND',
      'That shop offer ID is not in the partner catalogue. Check the offer ID and try again. Nothing was credited.',
    );
  }
  const orderNumberKey = normalizeClaimOrderNumber(input.order_number);
  if (orderNumberKey === null) {
    throw refuse(
      'COMPENSATION_ORDER_NUMBER_INVALID',
      'The order number must be 4 to 64 letters, digits, dots, slashes or hyphens, with at least one digit, and not a date. Nothing was credited.',
    );
  }
  return {
    ...input,
    shop_merchant_id: merchantId,
    shop_name: shopName,
    order_number_key: orderNumberKey,
  };
}

/**
 * The match key of a partner row: the order number the reader finds on it,
 * upper case, or null when the row names no order. Merchant-blind, so a row
 * whose merchant id is 0 or missing still keys (see readMerchantOrder).
 */
export function conversionOrderNumberKey(
  row: Record<string, unknown>,
): string | null {
  const reading = readMerchantOrder(row);
  return reading ? reading.normalizedOrderId.toUpperCase() : null;
}

/**
 * True when an adv_sub field of the row holds the order number as a whole value
 * or as one `|` part, NFKC-folded, trimmed and upper case. This is the shape
 * `trackedOrderFilter` selects, so the refusal never narrows below the filter.
 * It reads every adv_sub field, not only the one the reader keys (#3114 review).
 */
function namesOrderNumber(
  row: Record<string, unknown>,
  orderNumberKey: string,
): boolean {
  return MERCHANT_ORDER_ADV_SUB_FIELDS.some((field) => {
    const value = row[field];
    return (
      typeof value === 'string' &&
      value
        .split('|')
        .some(
          (part) =>
            part.normalize('NFKC').trim().toUpperCase() === orderNumberKey,
        )
    );
  });
}

/**
 * The one filter for "this member was compensated for this order". Shared by
 * the grant check, the ingest hold and claim-attach. It seeks the `user_id`
 * index; there is deliberately no index on the order key (a deploy never builds
 * indexes).
 */
export function orderCompensationFilter(
  userId: Types.ObjectId,
  orderNumberKey: string,
) {
  return {
    user_id: userId,
    type: 'credit' as const,
    reward_kind: 'compensation' as const,
    'compensation_order.order_number_key': orderNumberKey,
  };
}

function dayOf(value: unknown): string {
  const at =
    value instanceof Date
      ? value
      : typeof value === 'string' || typeof value === 'number'
        ? new Date(value)
        : null;
  return at && Number.isFinite(at.getTime())
    ? at.toISOString().slice(0, 10)
    : 'an earlier date';
}

/**
 * The three grant-time refusals, in order. Each is scoped to the member:
 * an earlier compensation for the order, a partner row for the order that is
 * not rejected, and a missing-order claim on the number that is not rejected.
 */
export async function assertCompensationAllowed(
  models: {
    conversionModel: Model<Conversion>;
    walletAdjustmentModel: Model<WalletAdjustment>;
    missionOrderModel: Model<MissionOrder>;
  },
  target: { userId: Types.ObjectId; orderNumberKey: string },
  session: ClientSession | undefined,
): Promise<void> {
  const earlier = (await models.walletAdjustmentModel
    .findOne(
      orderCompensationFilter(target.userId, target.orderNumberKey) as never,
    )
    .sort({ createdAt: 1 })
    .session(session ?? null)
    .lean()) as unknown as { createdAt?: unknown } | null;
  if (earlier) {
    throw new ConflictException({
      code: 'ORDER_ALREADY_COMPENSATED',
      message: `This member was already compensated for this order on ${dayOf(earlier.createdAt)}. Nothing was credited.`,
    });
  }

  const rows = (await models.conversionModel
    .find(
      trackedOrderFilter(target.userId, target.orderNumberKey) as never,
      TRACKED_ORDER_PROJECTION,
    )
    .session(session ?? null)
    .lean()) as unknown as Record<string, unknown>[];
  // The Mongo filter only narrows the read, and the refusal never narrows below
  // it: a row counts when an adv_sub field holds the number as a whole value or
  // as one `|` part, whatever the reader keys. A Shopee checkout id, or an order
  // beside a product label in adv_sub2, still names the order (#3114 review).
  const open = rows.find(
    (row) =>
      namesOrderNumber(row, target.orderNumberKey) &&
      !isRejectedConversionStatus(row.conversion_status),
  );
  if (open) {
    const status =
      canonicalConversionStatus(open.conversion_status) || 'no status';
    throw new ConflictException({
      code: 'ORDER_ALREADY_TRACKED',
      message: `The partner already sent this order for this member (status: ${status}). Compensation is for a missing order. Nothing was credited.`,
    });
  }

  const claim = (await models.missionOrderModel
    .findOne(claimedOrderFilter(target.userId, target.orderNumberKey) as never)
    .session(session ?? null)
    .lean()) as unknown as { status?: unknown } | null;
  if (claim) {
    throw new ConflictException({
      code: 'ORDER_CLAIM_OPEN',
      message: `This member has a claim on this order that is not rejected (status: ${String(claim.status ?? 'open')}). Finish the claim first. Nothing was credited.`,
    });
  }
}
