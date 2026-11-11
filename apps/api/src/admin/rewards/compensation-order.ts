import mongoose from 'mongoose';
/**
 * #3114: a compensation names the partner order it pays for.
 *
 * A compensation credits a member for an order the partner never tracked. Unless
 * the credit is linked to that order, a later partner confirmation of the same
 * order pays the member a second time. This module owns the one link (the
 * `compensation_order` record), the one key builder (`orderNumberKeysOf`) and the
 * grant-time refusals. The grant check, the ingest hold and the claim-attach all
 * read their keys from that builder, so they cannot drift apart.
 *
 * The match is on the member and the order number only. Partner and shop are
 * recorded for the books and never narrow the match, so a wrong sibling offer
 * or the other network a brand runs on cannot reopen a second payment. Every
 * lookup is scoped to one member: their `user_id`, or the legacy `aff_sub1` tag
 * the balance also counts.
 *
 * Residual risk (review of #3114): a partner row is keyed only when an adv_sub
 * field holds its order number as a whole value or as one `|` part, and that
 * part passes the order-number rule (4 to 64 letters, digits, dots, slashes or
 * hyphens, with at least one digit, and not a date). The AccessTrade and
 * Optimise mappers write no adv_sub field, so every AccessTrade and Optimise row
 * gets neither the grant check nor the hold. So does an Involve row whose order
 * number sits in no adv_sub field in that form. For that reason compensation is
 * open for Involve orders only.
 *
 * #4179 (founder decision A): a compensation for a problem with no order is
 * marked not for an order and names its support ticket in `reference`
 * (`readCompensationNotForOrder`). It names no order field, so none of the
 * checks above apply to it and it holds no partner row.
 */
import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_CODE,
  ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_MESSAGE,
  adminV2CompensationNotForOrderProblem,
  type AdminV2CompensationNotForOrderInput,
} from '@gogocash/contracts';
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
import { buildUserConversionScopeFilter } from 'src/withdraw/conversion-user-id.util';
import {
  isSyntheticReward,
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
 * #4179: true when a request sends the not-for-an-order mark at all: any
 * value but undefined, null and false. Such a request is checked by
 * `readCompensationNotForOrder`, which refuses every mark but `true` on a
 * compensation with its ticket.
 */
export function sendsNotForOrderMark(value: unknown): boolean {
  return value !== undefined && value !== null && value !== false;
}

/**
 * #4179: true when the grant is a compensation marked not for an order whose
 * `reference` names a support ticket; false when it is not marked
 * (`not_for_order` absent, null or false), which keeps today's rules. Any
 * other mark is refused with 400 and the contract's code and words
 * (`adminV2CompensationNotForOrderProblem`): not a boolean, on another kind,
 * with an order field, or without a ticket. Pass the kind and the reference
 * as the grant normalized them. Body checks only, so they may run before the
 * key is read: they refuse the same body every time.
 */
export function readCompensationNotForOrder(
  input: AdminV2CompensationNotForOrderInput,
): boolean {
  const problem = adminV2CompensationNotForOrderProblem(input);
  if (problem) throw refuse(problem.code, problem.message);
  return input.not_for_order === true;
}

/**
 * #4179: Create Reward's 503 for a compensation marked not for an order
 * while its reward record switch is off. The grant would be a conversion,
 * which keeps no kind, mark or ticket. Nothing is written, and the same
 * request gives the compensation once the switch is on.
 */
export function compensationNotForOrderOffRefusal(): ServiceUnavailableException {
  return new ServiceUnavailableException({
    // Written out so the error filter's allowlist pin finds it; `satisfies`
    // keeps it equal to the contract's code.
    code: 'COMPENSATION_NOT_FOR_ORDER_OFF' satisfies typeof ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_CODE,
    message: ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_OFF_MESSAGE,
  });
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
    {
      offer_id: input.shop_offer_id,
      source: mongoose.trusted({ $exists: false }),
    },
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
 * Every field `orderNumberKeysOf` reads. The hold looks up the union of the
 * write's keys and the stored row's keys (#3114 round 3), and the stored-row
 * read selects exactly these fields, so the projection and the key builder
 * cannot drift apart.
 */
export const ORDER_NUMBER_KEY_FIELDS = [
  'conversion_id',
  'provider_conversion_id',
  'merchant_id',
  'offer_name',
  ...MERCHANT_ORDER_ADV_SUB_FIELDS,
  'quest_synthetic_reward',
  'reward_idempotency_key',
  'quest_payout_key',
] as const;

/**
 * Every order-number key a partner row names: the reader's key first, then each
 * adv_sub1 to adv_sub5 value and each `|` part of it, NFKC-folded, trimmed and
 * upper case, kept only when `normalizeClaimOrderNumber` accepts it. A synthetic
 * reward names no order, so it has no keys. The grant check, the ingest hold and
 * claim-attach all read this one list (#3114 round 2).
 */
export function orderNumberKeysOf(row: Record<string, unknown>): string[] {
  if (isSyntheticReward(row)) return [];
  const keys = new Set<string>();
  const readerKey = conversionOrderNumberKey(row);
  if (readerKey !== null) keys.add(readerKey);
  for (const field of MERCHANT_ORDER_ADV_SUB_FIELDS) {
    const value = row[field];
    if (typeof value !== 'string') continue;
    for (const part of value.split('|')) {
      const key = normalizeClaimOrderNumber(
        part.normalize('NFKC').trim().toUpperCase(),
      );
      if (key !== null) keys.add(key);
    }
  }
  return [...keys];
}

/**
 * True when the row names the order number, by the key builder the hold and
 * claim-attach share. It reads every adv_sub field, not only the one the reader
 * keys (#3114 review). The Mongo filter only narrows the read.
 */
function namesOrderNumber(
  row: Record<string, unknown>,
  orderNumberKey: string,
): boolean {
  return orderNumberKeysOf(row).includes(orderNumberKey);
}

/**
 * The one filter for "this member was compensated for this order", for the grant
 * check. It seeks the `user_id` index; there is deliberately no index on the
 * order key (a deploy never builds indexes).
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

/**
 * The member's compensations for any of the given order keys, for the ingest
 * hold and claim-attach (#3114): one `$in` read on the `user_id` index. Callers
 * make no read when there are no keys.
 */
export function orderCompensationKeysFilter(
  userId: Types.ObjectId,
  orderNumberKeys: readonly string[],
) {
  return {
    user_id: userId,
    type: 'credit' as const,
    reward_kind: 'compensation' as const,
    'compensation_order.order_number_key': mongoose.trusted({
      $in: [...orderNumberKeys],
    }),
  };
}

/** The day of a compensation in Bangkok time, the day the admin and the member read. */
function dayOf(value: unknown): string {
  const at =
    value instanceof Date
      ? value
      : typeof value === 'string' || typeof value === 'number'
        ? new Date(value)
        : null;
  return at && Number.isFinite(at.getTime())
    ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(at)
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

  // The member's rows for the order, in the scope the balance reads: their
  // user_id, or the legacy aff_sub1 tag that has no user_id (#3114 round 2).
  const rows = (await models.conversionModel
    .find(
      {
        $and: [
          buildUserConversionScopeFilter(target.userId),
          { $or: trackedOrderFilter(target.userId, target.orderNumberKey).$or },
        ],
      } as never,
      TRACKED_ORDER_PROJECTION,
    )
    .session(session ?? null)
    .lean()) as unknown as Record<string, unknown>[];
  // The Mongo filter only narrows the read, and the refusal never narrows below
  // it: a row counts when an adv_sub field holds the number as a whole value or
  // as one `|` part, whatever the reader keys (orderNumberKeysOf). A Shopee
  // checkout id, or an order beside a product label in adv_sub2, still names the
  // order (#3114 review).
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
