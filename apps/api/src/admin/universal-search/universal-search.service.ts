import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { canonicalConversionStatus } from 'src/common/conversion-status';
import { escapeRegexLiteral } from 'src/common/escape-regex';
import {
  isWithdrawRejectionCode,
  type WithdrawRejectionCode,
} from 'src/withdraw/withdraw-rejection-code';
import {
  mongoFilter,
  mongoIn,
  mongoNumberOrTextIn,
  requireTrimmedString,
} from 'src/common/mongo-query';
import {
  TRACKED_ORDER_PROJECTION,
  normalizeClaimOrderNumber,
  trackedOrderFilter,
  trackedOrderIdentity,
} from 'src/offer/missing-order-tracked-order';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import {
  looksLikeMerchantOrderId,
  readMerchantOrder,
} from 'src/quest-task-engine/merchant-order-claim';
import {
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TrackingTap,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import { maskTail } from 'src/user/mycashback-backfill-claims';
import { User } from 'src/user/schemas/user.schema';
import {
  CONVERSION_ORDER_NUMBER_KEYS_FIELD,
  CONVERSION_ORDER_NUMBER_KEYS_INDEX,
  Conversion,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  isEmptyCountryAssignment,
  isHqCountrySet,
  mergeMarketScope,
  type AdminGeoAccess,
} from '../scope/admin-geo-scope';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';

/** Longest accepted query, the same bound as the missing-order list search. */
export const UNIVERSAL_SEARCH_QUERY_MAX_LENGTH = 120;
const UNIVERSAL_SEARCH_DEFAULT_LIMIT = 5;
export const UNIVERSAL_SEARCH_MAX_LIMIT = 20;
/** Rows per collection read while following links from the matched members. */
const EXPAND_LIMIT = 20;
/** Rows of one kind shown on one linked chain. */
const PER_CHAIN_LIMIT = 10;
/**
 * Claims whose own order number is traced to the claimant's records, when the
 * order-key read did not show the claimant a record of it.
 */
const CLAIM_ORDER_TRACE_LIMIT = 5;
/** Every read is bounded: a slow plan fails instead of holding the pool. */
const READ_MAX_TIME_MS = 3_000;

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** A tap id as conversions carry it in `aff_sub3` (#3109): `t_<id>`. */
const TAP_REF = /^t_([0-9a-f]{24})$/i;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_SHAPE = /^\+?[\d\s-]+$/;
// Up to 16 digits: a network-derived id reaches 2^53 - 1 (#3110). A value past
// Number.MAX_SAFE_INTEGER rounds, so every caller also checks isSafeInteger.
const CONVERSION_ID_SHAPE = /^\d{1,16}$/;
// Control characters never belong in an id, email, phone or order number.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * What the query was looked up as. Each kind reads indexed fields only,
 * except `order_number` on claims (see `findClaims`).
 */
export type UniversalSearchQueryKind =
  | 'member_id'
  | 'email'
  | 'phone'
  | 'partner_record'
  | 'claim_id'
  | 'order_number'
  | 'tap_id'
  | 'payout_id';

/** Which seed row put a chain in the results. */
export type UniversalSearchMatchKind =
  | 'member'
  | 'partner_record'
  | 'claim'
  | 'order_number'
  | 'tap'
  | 'payout'
  | 'order_key';

/**
 * A member as the search returns it. `email` and `mobile` are MASKED the way
 * the money-operations claimant list masks them (`a***@domain`, `***1234`);
 * the full values stay on the member screen.
 */
export type UniversalSearchMember = {
  _id: string;
  /** Masked like the email when it is the email's local part (email OTP sign-ups). */
  username?: string;
  email?: string;
  mobile?: string;
  market?: string;
};

export type UniversalSearchConversion = {
  conversion_id: string;
  offer_name?: string;
  status?: string;
  /**
   * The shop's order number, read per network as the merchant-order reader
   * reads it (#3093), whatever the record's merchant id, as its order key is.
   */
  order_number?: string;
  market?: string;
  datetime_conversion?: string;
  /** #3109: the tap this order came from. */
  tap_id?: string;
};

export type UniversalSearchClaim = {
  _id: string;
  order_id?: string;
  status?: string;
  offer_name?: string;
  purchase_date?: string;
  created_at?: string;
  /** #3115: the partner record's own status, when the sync found one. */
  partner_record_status?: string;
};

export type UniversalSearchTap = {
  _id: string;
  offer_id?: number;
  partner?: string;
  flow?: string;
  result?: string;
  occurred_at?: string;
};

export type UniversalSearchPayout = {
  _id: string;
  status?: string;
  /** Why the system ended the payout, when it did (#3473). */
  rejection_code?: WithdrawRejectionCode;
  amount_net?: number;
  currency?: string;
  market?: string;
  created_at?: string;
};

/**
 * #3114: a compensation credited to a member for a partner order. Only these
 * eight fields leave the API; the reason, reference, admin and idempotency
 * fields never do.
 */
export type UniversalSearchCompensation = {
  _id: string;
  amount?: number;
  currency?: string;
  created_at?: string;
  order_partner?: string;
  shop_offer_id?: number;
  shop_name?: string;
  order_number?: string;
};

export type UniversalSearchChain = {
  /** Null on the chain of records with no member this admin may see. */
  member: UniversalSearchMember | null;
  /** True when the records name a member id that has no member record. */
  member_missing: boolean;
  matched_by: UniversalSearchMatchKind[];
  conversions: UniversalSearchConversion[];
  claims: UniversalSearchClaim[];
  taps: UniversalSearchTap[];
  payouts: UniversalSearchPayout[];
  compensations: UniversalSearchCompensation[];
};

export type UniversalSearchResult = {
  query: string;
  searched_as: UniversalSearchQueryKind[];
  chains: UniversalSearchChain[];
  /** True when a cap cut rows or chains; open the linked screens for the rest. */
  truncated: boolean;
  /** Present when the member tap read failed; taps are then unknown, not none. */
  taps_unavailable?: true;
  /** Present when a claims read failed; claims are then unknown, not none. */
  claims_unavailable?: true;
  /** Present when the compensation read failed; compensations are then unknown, not none. */
  compensations_unavailable?: true;
  /** Present when the caller may not open the Rewards history, so compensations were not read. */
  compensations_hidden?: true;
  /**
   * #3132: present when the order-key read failed (for example its index is
   * not built yet); order numbers were then matched on claims only.
   */
  order_key_unavailable?: true;
};

type Row = Record<string, unknown>;
type Seeded<T> = {
  hit: T;
  userId?: string;
  seed?: UniversalSearchMatchKind;
  /** A claim's partner record ids (#3115): followed, never returned. */
  recordIds?: string[];
};
/** The order-key read; `cut` when rows past its cap may be missing. */
type OrderKeyRead = { rows: Seeded<UniversalSearchConversion>[]; cut: boolean };

/**
 * #3132 — one admin search box. A member, a partner record, a claim, a tap or
 * a payout, and everything linked to it, grouped by member. Read-only.
 *
 * Reads only what an index serves (docs/mongo-index-baseline.md):
 * - members: `_id`, `email_1`, `mobile_1`, `uniq_user_verified_phone_e164`
 *   (exact values; no partial-text search, that stays on the Members screen);
 * - partner records: `conversion_id_1`, then `user_id_1` for a member's rows;
 * - taps: `_id`, then the member index `{ user_id, offer_id, occurred_at }`
 *   (hinted, as the missing-order tracer hints it);
 * - payouts: `_id`, then the `{ user_id, ... }` compounds;
 * - compensations: `walletadjustments` by `user_id`, credits of kind
 *   compensation only, for members already in scope, and only for a caller
 *   whose rank may open the Rewards history.
 * The exception is the claims collection (`missionorders`), which has no index
 * on `order_id` or `user_id`: claims are matched by exact order number and by
 * member there, the same fields the Missing Conversions list already searches.
 * An order number is looked up across partner records only through their
 * stored order-number keys (`order_number_keys`, #3132), pinned to
 * `conversion_order_number_keys_v1` with a hint, so a missing index fails
 * closed instead of scanning; a record counts only when the merchant-order
 * reader names the number as its order. A claim is shown as a claim, and the
 * records it links by id are followed (#3115). Its own order number is traced
 * to the claimant's records (#3094, `user_id` first) only when the key read did
 * not show the claimant a record of it: a stored key can go stale when two
 * writes of one record overlap, and a claim found by its id has no key read.
 * Compensations are never searched by order number.
 *
 * Country scope: users, partner records and payouts carry `market` and are
 * filtered by it; claims, taps and compensations are kept only when their
 * member is in scope. An admin with no assigned country gets nothing.
 */
@Injectable()
export class UniversalSearchService {
  private readonly logger = new Logger(UniversalSearchService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(MissionOrder.name)
    private readonly claimModel: Model<MissionOrder>,
    @InjectModel(TrackingTap.name)
    private readonly tapModel: Model<TrackingTap>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(WalletAdjustment.name)
    private readonly walletAdjustmentModel: Model<WalletAdjustment>,
  ) {}

  async search(
    rawQuery: unknown,
    options: { limit?: unknown; includeCompensations?: boolean },
    access: AdminGeoAccess,
  ): Promise<UniversalSearchResult> {
    const query = requireSearchQuery(rawQuery);
    const limit = clampLimit(options.limit);
    // Compensations are money records: read only when the caller's rank may
    // open the Rewards history. Anything but an explicit `true` reads none.
    const allowCompensations = options.includeCompensations === true;
    const kinds = classifyUniversalQuery(query);
    const searched_as = [...kinds];
    if (isEmptyCountryAssignment(access.countrySet) || kinds.size === 0) {
      return { query, searched_as, chains: [], truncated: false };
    }
    const hq = isHqCountrySet(access.countrySet);
    const orderKey = kinds.has('order_number')
      ? normalizeClaimOrderNumber(query)
      : null;

    // 1. Seeds: rows the query itself names.
    const [
      seedMembers,
      seedConversions,
      seedClaimRead,
      seedTaps,
      seedPayouts,
      seedOrderKeyRead,
    ] = await Promise.all([
      this.findMembers(query, kinds, limit, access),
      this.findConversionsById(query, kinds, limit, access),
      this.findClaims(query, kinds, limit),
      this.findTaps(query, kinds, limit),
      this.findPayoutsById(query, kinds, limit, access),
      // Last, so the conversion-id read stays the first partner-record read.
      this.findConversionsByOrderKey(orderKey, limit, access),
    ]);
    const seedOrderKeyConversions = seedOrderKeyRead?.rows ?? [];
    const seedClaims = seedClaimRead ?? [];

    // 2. The members those rows belong to, inside this admin's scope.
    // Capped like every other read; rows of members past the cap are left
    // out (and the result says it was cut) rather than shown unlinked.
    const seedUserIds = uniqueIds([
      ...seedMembers.map((row) => row.userId),
      ...seedConversions.map((row) => row.userId),
      ...seedOrderKeyConversions.map((row) => row.userId),
      ...seedClaims.map((row) => row.userId),
      ...seedTaps.map((row) => row.userId),
      ...seedPayouts.map((row) => row.userId),
    ]).slice(0, EXPAND_LIMIT);
    const members = new Map<string, UniversalSearchMember>();
    for (const row of seedMembers) members.set(row.hit._id, row.hit);
    const missing = seedUserIds.filter((id) => !members.has(id));
    for (const member of await this.membersByIds(missing, access)) {
      members.set(member._id, member);
    }

    // Seeded members first, then members in the order their rows matched.
    const expandIds = seedUserIds
      .filter((id) => members.has(id))
      .slice(0, limit);

    // 3. Follow the links from those members (indexed by member id).
    // An in-scope claim's own order number is traced to the claimant's records
    // only when the key read did not show the claimant a record of it: a stored
    // key can go stale when two writes of one record overlap (#6299 review
    // M2), and a claim found by its id has no key read.
    const keyShownClaimants = new Set(
      uniqueIds(seedOrderKeyConversions.map((row) => row.userId)),
    );
    const tracedClaims = seedClaims
      .filter((row) => {
        if (!row.userId || !members.has(row.userId)) return false;
        const keyShown =
          orderKey !== null &&
          normalizeClaimOrderNumber(row.hit.order_id) === orderKey &&
          keyShownClaimants.has(row.userId);
        return !keyShown;
      })
      .slice(0, CLAIM_ORDER_TRACE_LIMIT);
    // A claim outside this admin's scope never leads to its partner records.
    // A record with no member of its own (an untagged order) joins the
    // claimant's chain.
    const claimantByRecordId = new Map<string, string | undefined>();
    for (const row of seedClaims) {
      if (!hq && !(row.userId && members.has(row.userId))) continue;
      for (const id of row.recordIds ?? []) {
        if (!claimantByRecordId.has(id)) claimantByRecordId.set(id, row.userId);
      }
    }
    const [
      linkedConversions,
      linkedClaimRead,
      memberTaps,
      linkedPayouts,
      linkedCompensationRead,
      recordRead,
      claimOrderConversions,
    ] = await Promise.all([
      this.conversionsForMembers(expandIds, access),
      this.claimsForMembers(expandIds),
      this.tapsForMembers(expandIds),
      this.payoutsForMembers(expandIds, access),
      this.compensationsForMembers(allowCompensations ? expandIds : []),
      this.conversionsByIds([...claimantByRecordId.keys()], access),
      this.conversionsForClaimOrders(tracedClaims, access),
    ]);
    this.reportOrderKeyMisses(
      orderKey,
      seedOrderKeyRead,
      claimOrderConversions,
    );
    const linkedClaims = linkedClaimRead ?? [];
    const linkedCompensations = linkedCompensationRead ?? [];
    const recordConversions = recordRead.map((row) => ({
      ...row,
      userId: row.userId ?? claimantByRecordId.get(row.hit.conversion_id),
    }));

    // 4. Group by member. Claims and taps only reach the results through an
    // in-scope member; partner records and payouts are already market-scoped.
    const builder = new ChainBuilder(members, new Set(seedUserIds), hq);
    if (
      [
        linkedConversions,
        linkedClaims,
        memberTaps ?? [],
        linkedPayouts,
        linkedCompensations,
      ].some((rows) => rows.length >= EXPAND_LIMIT) ||
      seedOrderKeyRead?.cut
    ) {
      builder.markCut();
    }
    for (const row of seedMembers) builder.member(row);
    for (const row of [
      ...seedConversions,
      ...seedOrderKeyConversions,
      ...recordConversions,
      ...claimOrderConversions,
      ...linkedConversions,
    ]) {
      builder.add('conversions', row, (hit) => hit.conversion_id, true);
    }
    for (const row of [...seedClaims, ...linkedClaims]) {
      builder.add('claims', row, (hit) => hit._id, false);
    }
    for (const row of [...seedTaps, ...(memberTaps ?? [])]) {
      builder.add('taps', row, (hit) => hit._id, false);
    }
    for (const row of [...seedPayouts, ...linkedPayouts]) {
      builder.add('payouts', row, (hit) => hit._id, true);
    }
    for (const row of linkedCompensations) {
      builder.add('compensations', row, (hit) => hit._id, false);
    }
    const { chains, truncated } = builder.build(limit);
    // Hidden only when there was a member to expand: a search with none to
    // expand has no compensations to hide.
    const hidden = !allowCompensations && expandIds.length > 0;
    return {
      query,
      searched_as,
      chains,
      truncated,
      ...(memberTaps === null ? { taps_unavailable: true } : {}),
      ...(seedOrderKeyRead === null ? { order_key_unavailable: true } : {}),
      ...(seedClaimRead === null || linkedClaimRead === null
        ? { claims_unavailable: true }
        : {}),
      ...(linkedCompensationRead === null
        ? { compensations_unavailable: true }
        : {}),
      ...(hidden ? { compensations_hidden: true } : {}),
    };
  }

  private async findMembers(
    query: string,
    kinds: ReadonlySet<UniversalSearchQueryKind>,
    limit: number,
    access: AdminGeoAccess,
  ): Promise<Seeded<UniversalSearchMember>[]> {
    const or: Row[] = [];
    if (kinds.has('member_id')) {
      or.push({ _id: new Types.ObjectId(query) });
    }
    if (kinds.has('email')) {
      or.push({ email: mongoIn(uniqueStrings([query, query.toLowerCase()])) });
    }
    if (kinds.has('phone')) {
      const compact = query.replace(/[\s-]/g, '');
      or.push({ mobile: mongoIn(uniqueStrings([query, compact])) });
      if (compact.startsWith('+')) {
        or.push({ verified_phone_e164: mongoIn([compact]) });
      }
    }
    if (or.length === 0) return [];
    const rows = await this.userModel
      .find(mergeMarketScope(mongoFilter({ $or: or }), access.countrySet))
      .select(MEMBER_PROJECTION)
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec();
    return rows.map((row) => {
      const hit = toMember(row);
      return { hit, userId: hit._id, seed: 'member' as const };
    });
  }

  private async membersByIds(
    ids: string[],
    access: AdminGeoAccess,
  ): Promise<UniversalSearchMember[]> {
    if (ids.length === 0) return [];
    const rows = await this.userModel
      .find(
        mergeMarketScope(
          mongoFilter({ _id: mongoIn(toObjectIds(ids)) }),
          access.countrySet,
        ),
      )
      .select(MEMBER_PROJECTION)
      .limit(Math.min(ids.length, EXPAND_LIMIT))
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec();
    return rows.map(toMember);
  }

  private async findConversionsById(
    query: string,
    kinds: ReadonlySet<UniversalSearchQueryKind>,
    limit: number,
    access: AdminGeoAccess,
  ): Promise<Seeded<UniversalSearchConversion>[]> {
    if (!kinds.has('partner_record')) return [];
    const rows = await this.readConversions(
      { conversion_id: mongoNumberOrTextIn(query) },
      limit,
      access,
    );
    return rows.map((row) => ({ ...row, seed: 'partner_record' as const }));
  }

  /**
   * #3132: partner records whose stored order-number keys hold the query's key
   * (`order_number_keys`, written by the ingest and the backfill). Pinned to
   * its index with a hint: until `migrate:conversion-order-number-keys-index`
   * has run here the hint fails, nothing is scanned, and this answers null,
   * which the result reports as `order_key_unavailable`.
   *
   * The keys are the compensation hold's list: every `|` part of every adv_sub
   * field, so a Shopee checkout id, a Shopee TH shop id or a product code is a
   * key as well. A record counts only when the merchant-order reader names the
   * number as its order (#3093), read merchant-blind as the key is. Up to
   * EXPAND_LIMIT candidates are read for that check; `cut` says the read came
   * back full or kept more than `limit`, so rows may be missing.
   *
   * On a database where the backfill has not run, a row stored before the
   * ingest keyed it has no key; only a claim's trace or link, its partner
   * record id or its member reaches it.
   */
  private async findConversionsByOrderKey(
    key: string | null,
    limit: number,
    access: AdminGeoAccess,
  ): Promise<OrderKeyRead | null> {
    if (key === null) return { rows: [], cut: false };
    try {
      const rows = (await this.conversionModel
        .find(
          mergeMarketScope(
            mongoFilter({ [CONVERSION_ORDER_NUMBER_KEYS_FIELD]: key }),
            access.countrySet,
          ),
        )
        .select(CONVERSION_PROJECTION)
        .sort({ datetime_conversion: -1 })
        .limit(EXPAND_LIMIT)
        .maxTimeMS(READ_MAX_TIME_MS)
        .hint(CONVERSION_ORDER_NUMBER_KEYS_INDEX)
        .lean()
        .exec()) as unknown as Row[];
      const named = rows.filter((row) => recordOrderNumber(row) === key);
      return {
        rows: named.slice(0, limit).map((row) => ({
          ...toConversion(row),
          seed: 'order_key' as const,
        })),
        cut: rows.length >= EXPAND_LIMIT || named.length > limit,
      };
    } catch (error) {
      this.logger.warn(
        `universal search: order key read failed (${
          error instanceof Error ? error.name : 'unknown'
        })`,
      );
      return null;
    }
  }

  private async conversionsByIds(
    ids: string[],
    access: AdminGeoAccess,
  ): Promise<Seeded<UniversalSearchConversion>[]> {
    const numeric = uniqueStrings(ids)
      .filter((id) => CONVERSION_ID_SHAPE.test(id))
      .map(Number)
      .filter((id) => Number.isSafeInteger(id))
      .slice(0, EXPAND_LIMIT);
    if (numeric.length === 0) return [];
    return this.readConversions(
      { conversion_id: mongoIn(numeric) },
      EXPAND_LIMIT,
      access,
    );
  }

  private async conversionsForMembers(
    userIds: string[],
    access: AdminGeoAccess,
  ): Promise<Seeded<UniversalSearchConversion>[]> {
    if (userIds.length === 0) return [];
    return this.readConversions(
      { user_id: mongoIn(toObjectIds(userIds)) },
      EXPAND_LIMIT,
      access,
    );
  }

  /**
   * #3094 — the claimant's own records that are the claim's order. `user_id`
   * leads, so Mongo seeks on `user_id_1` and the order pattern only filters
   * that member's rows; the merchant-order reader then decides row by row.
   * Only sent for a claim whose order the key read did not show (see search).
   */
  private async conversionsForClaimOrders(
    claims: Seeded<UniversalSearchClaim>[],
    access: AdminGeoAccess,
  ): Promise<Seeded<UniversalSearchConversion>[]> {
    const reads = claims.map(async (claim) => {
      const orderNumber = normalizeClaimOrderNumber(claim.hit.order_id);
      if (!orderNumber || !claim.userId) return [];
      const rows = (await this.conversionModel
        .find(
          mergeMarketScope(
            trackedOrderFilter(
              new Types.ObjectId(claim.userId),
              orderNumber,
            ) as Row,
            access.countrySet,
          ),
        )
        .select(CONVERSION_PROJECTION)
        .sort({ datetime_conversion: -1 })
        .limit(PER_CHAIN_LIMIT)
        .maxTimeMS(READ_MAX_TIME_MS)
        .lean()
        .exec()) as unknown as Row[];
      return rows
        .filter((row) => trackedOrderIdentity(row, orderNumber))
        .map(toConversion);
    });
    return (await Promise.all(reads)).flat();
  }

  /**
   * A record the trace found for the query's own order number that a complete
   * key read did not return has a stale or missing key (#6299 review M2). The
   * backfill only keys a record with no list at all, so the record ids are
   * logged for a re-key; the order number is not.
   */
  private reportOrderKeyMisses(
    orderKey: string | null,
    keyRead: OrderKeyRead | null,
    traced: Seeded<UniversalSearchConversion>[],
  ): void {
    if (orderKey === null || keyRead === null || keyRead.cut) return;
    const shown = new Set(keyRead.rows.map((row) => row.hit.conversion_id));
    const missed = uniqueStrings(
      traced
        .filter(
          (row) =>
            row.hit.order_number?.toUpperCase() === orderKey &&
            !shown.has(row.hit.conversion_id),
        )
        .map((row) => row.hit.conversion_id),
    );
    if (missed.length === 0) return;
    this.logger.warn(
      `universal search: the order key missed ${missed.length} claimed partner record(s), stale or missing order_number_keys (conversion_id=${missed.slice(0, CLAIM_ORDER_TRACE_LIMIT).join(',')})`,
    );
  }

  private async readConversions(
    filter: Row,
    limit: number,
    access: AdminGeoAccess,
  ): Promise<Seeded<UniversalSearchConversion>[]> {
    const rows = (await this.conversionModel
      .find(mergeMarketScope(mongoFilter(filter), access.countrySet))
      .select(CONVERSION_PROJECTION)
      .sort({ datetime_conversion: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as Row[];
    return rows.map(toConversion);
  }

  /**
   * Claims by id (indexed) and by exact order number. `missionorders` has no
   * index on `order_id`; this is the one unindexed read, on the claims
   * collection the Missing Conversions list already searches by order number.
   * The pattern is the whole value, escaped, case-blind, as #3094 compares it.
   */
  private async findClaims(
    query: string,
    kinds: ReadonlySet<UniversalSearchQueryKind>,
    limit: number,
  ): Promise<Seeded<UniversalSearchClaim>[] | null> {
    const or: Row[] = [];
    if (kinds.has('claim_id')) {
      or.push({ _id: new Types.ObjectId(query) });
    }
    if (kinds.has('order_number')) {
      const pattern = {
        $regex: `^\\s*${escapeRegexLiteral(query)}\\s*$`,
        $options: 'i',
      };
      or.push({ order_id: pattern }, { orderId: pattern });
    }
    if (or.length === 0) return [];
    const rows = await this.readClaims({ $or: or }, limit);
    return rows?.map((row) => ({
      ...row,
      seed: row.hit._id === query.toLowerCase() ? 'claim' : 'order_number',
    }));
  }

  private async claimsForMembers(
    userIds: string[],
  ): Promise<Seeded<UniversalSearchClaim>[] | null> {
    if (userIds.length === 0) return [];
    return this.readClaims(
      { user_id: mongoIn(toObjectIds(userIds)) },
      EXPAND_LIMIT,
    );
  }

  /**
   * Null when the read fails (the claims reads are the unindexed ones and the
   * likeliest to pass `maxTimeMS`): the result then says claims could not be
   * read, and everything else still answers.
   */
  private async readClaims(
    filter: Row,
    limit: number,
  ): Promise<Seeded<UniversalSearchClaim>[] | null> {
    try {
      const rows = (await this.claimModel
        .find(mongoFilter(filter))
        .select(CLAIM_PROJECTION)
        .sort({ createdAt: -1 })
        .limit(limit)
        .maxTimeMS(READ_MAX_TIME_MS)
        .lean()
        .exec()) as unknown as Row[];
      return rows.map(toClaim);
    } catch (error) {
      this.logger.warn(
        `universal search: claim read failed (${
          error instanceof Error ? error.name : 'unknown'
        })`,
      );
      return null;
    }
  }

  private async findTaps(
    query: string,
    kinds: ReadonlySet<UniversalSearchQueryKind>,
    limit: number,
  ): Promise<Seeded<UniversalSearchTap>[]> {
    if (!kinds.has('tap_id')) return [];
    const hex = TAP_REF.exec(query)?.[1] ?? query;
    const rows = await this.readTaps({ _id: new Types.ObjectId(hex) }, limit);
    return rows.map((row) => ({ ...row, seed: 'tap' as const }));
  }

  /**
   * Pinned to the member index `{ user_id, offer_id, occurred_at }`, as the
   * missing-order tracer pins it (#3096), so the planner never walks every
   * member's taps through `{ result, occurred_at }` for the sort. That index
   * is partial (rows with a `user_id`) and the read keeps its `user_id`
   * match, so the hint drops nothing. Null when the read fails (for example
   * the index migration has not run here): the result then says taps could
   * not be read instead of showing none.
   */
  private async tapsForMembers(
    userIds: string[],
  ): Promise<Seeded<UniversalSearchTap>[] | null> {
    if (userIds.length === 0) return [];
    try {
      const rows = (await this.tapModel
        .find(mongoFilter({ user_id: mongoIn(toObjectIds(userIds)) }))
        .select(TAP_PROJECTION)
        .sort({ occurred_at: -1 })
        .limit(EXPAND_LIMIT)
        .maxTimeMS(READ_MAX_TIME_MS)
        .hint(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX)
        .lean()
        .exec()) as unknown as Row[];
      return rows.map(toTap);
    } catch (error) {
      this.logger.warn(
        `universal search: member tap read failed (${
          error instanceof Error ? error.name : 'unknown'
        })`,
      );
      return null;
    }
  }

  private async readTaps(
    filter: Row,
    limit: number,
  ): Promise<Seeded<UniversalSearchTap>[]> {
    const rows = (await this.tapModel
      .find(mongoFilter(filter))
      .select(TAP_PROJECTION)
      .sort({ occurred_at: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as Row[];
    return rows.map(toTap);
  }

  private async findPayoutsById(
    query: string,
    kinds: ReadonlySet<UniversalSearchQueryKind>,
    limit: number,
    access: AdminGeoAccess,
  ): Promise<Seeded<UniversalSearchPayout>[]> {
    if (!kinds.has('payout_id')) return [];
    const rows = await this.readPayouts(
      { _id: new Types.ObjectId(query) },
      limit,
      access,
    );
    return rows.map((row) => ({ ...row, seed: 'payout' as const }));
  }

  private async payoutsForMembers(
    userIds: string[],
    access: AdminGeoAccess,
  ): Promise<Seeded<UniversalSearchPayout>[]> {
    if (userIds.length === 0) return [];
    return this.readPayouts(
      { user_id: mongoIn(toObjectIds(userIds)) },
      EXPAND_LIMIT,
      access,
    );
  }

  private async readPayouts(
    filter: Row,
    limit: number,
    access: AdminGeoAccess,
  ): Promise<Seeded<UniversalSearchPayout>[]> {
    const rows = (await this.withdrawModel
      .find(mergeMarketScope(mongoFilter(filter), access.countrySet))
      .select(PAYOUT_PROJECTION)
      .sort({ createdAt: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as Row[];
    return rows.map(toPayout);
  }

  /**
   * #3114: the compensations credited to the given members, on the `user_id`
   * index of `walletadjustments`: credits of kind compensation only, never a
   * debit or another reward. Callers pass only members already in scope, and
   * only for a caller who may open the Rewards history; with no member, no read
   * is made. Null when the read fails, so the result says compensations could
   * not be read instead of showing none.
   */
  private async compensationsForMembers(
    userIds: string[],
  ): Promise<Seeded<UniversalSearchCompensation>[] | null> {
    if (userIds.length === 0) return [];
    try {
      const rows = (await this.walletAdjustmentModel
        .find(
          mongoFilter({
            user_id: mongoIn(toObjectIds(userIds)),
            type: 'credit',
            reward_kind: 'compensation',
          }),
        )
        .select(COMPENSATION_PROJECTION)
        .sort({ createdAt: -1 })
        .limit(EXPAND_LIMIT)
        .maxTimeMS(READ_MAX_TIME_MS)
        .lean()
        .exec()) as unknown as Row[];
      return rows.map(toCompensation);
    } catch (error) {
      this.logger.warn(
        `universal search: compensation read failed (${
          error instanceof Error ? error.name : 'unknown'
        })`,
      );
      return null;
    }
  }
}

const MEMBER_PROJECTION = {
  _id: 1,
  username: 1,
  email: 1,
  mobile: 1,
  verified_phone_e164: 1,
  market: 1,
} as const;

/** What the merchant-order reader needs, plus scope and the tap link. */
const CONVERSION_PROJECTION = `${TRACKED_ORDER_PROJECTION} source provider_account user_id market tap_id`;

const CLAIM_PROJECTION = {
  _id: 1,
  order_id: 1,
  orderId: 1,
  status: 1,
  user_id: 1,
  purchase_date: 1,
  createdAt: 1,
  'offer_snapshot.name': 1,
  partner_record_status: 1,
  partner_record_conversion_ids: 1,
} as const;

const TAP_PROJECTION = {
  _id: 1,
  user_id: 1,
  offer_id: 1,
  partner: 1,
  flow: 1,
  result: 1,
  occurred_at: 1,
} as const;

const PAYOUT_PROJECTION = {
  _id: 1,
  user_id: 1,
  status: 1,
  rejection_code: 1,
  amount_net: 1,
  currency: 1,
  market: 1,
  createdAt: 1,
} as const;

/** The eight fields the search shows: never the reason, reference or admin fields. */
const COMPENSATION_PROJECTION = {
  _id: 1,
  user_id: 1,
  amount: 1,
  currency: 1,
  createdAt: 1,
  'compensation_order.partner': 1,
  'compensation_order.shop_offer_id': 1,
  'compensation_order.shop_name': 1,
  'compensation_order.order_number': 1,
} as const;

/** Validate the raw query: a non-empty string, bounded, no control characters. */
function requireSearchQuery(raw: unknown): string {
  const query = requireTrimmedString(
    raw,
    UNIVERSAL_SEARCH_QUERY_MAX_LENGTH,
    'search',
  );
  if (CONTROL_CHARS.test(query)) {
    throw new BadRequestException('The search you provided is not valid.');
  }
  return query;
}

/**
 * Which lookups a query runs. Every kind is an exact match on a strict shape,
 * so a query never becomes a pattern over a whole collection. One value can
 * be several kinds (`763322654` is a partner record id, a phone number and an
 * order number shape), and each kind runs.
 */
export function classifyUniversalQuery(
  query: string,
): Set<UniversalSearchQueryKind> {
  const kinds = new Set<UniversalSearchQueryKind>();
  if (OBJECT_ID_HEX.test(query)) {
    for (const kind of [
      'member_id',
      'claim_id',
      'tap_id',
      'payout_id',
    ] as const) {
      kinds.add(kind);
    }
    return kinds;
  }
  if (TAP_REF.test(query)) {
    kinds.add('tap_id');
    return kinds;
  }
  if (query.includes('@')) {
    if (query.length <= 254 && EMAIL_SHAPE.test(query)) kinds.add('email');
    return kinds;
  }
  const digits = query.replace(/\D/g, '');
  if (PHONE_SHAPE.test(query) && digits.length >= 8 && digits.length <= 15) {
    kinds.add('phone');
  }
  if (CONVERSION_ID_SHAPE.test(query) && Number.isSafeInteger(Number(query))) {
    kinds.add('partner_record');
  }
  if (looksLikeMerchantOrderId(query)) kinds.add('order_number');
  return kinds;
}

/** `a***@domain`; shared with the command palette lookup (#5796). */
export function maskSearchEmail(email: unknown): string {
  if (typeof email !== 'string' || !email.includes('@')) return '(none)';
  const [local, domain] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

function clampLimit(value: unknown): number {
  if (value === undefined || value === null || value === '') {
    return UNIVERSAL_SEARCH_DEFAULT_LIMIT;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new BadRequestException('The limit you provided is not valid.');
  }
  return Math.min(UNIVERSAL_SEARCH_MAX_LIMIT, n);
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function uniqueIds(values: Array<string | undefined>): string[] {
  return uniqueStrings(values.filter((id): id is string => Boolean(id)));
}

function toObjectIds(ids: string[]): Types.ObjectId[] {
  return ids
    .filter((id) => OBJECT_ID_HEX.test(id))
    .map((id) => new Types.ObjectId(id));
}

function hexId(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return OBJECT_ID_HEX.test(value) ? value.toLowerCase() : undefined;
  }
  if (value instanceof Types.ObjectId) return value.toHexString();
  return undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isoDate(value: unknown): string | undefined {
  const date =
    value instanceof Date
      ? value
      : typeof value === 'string'
        ? new Date(value)
        : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString() : undefined;
}

function toMember(row: unknown): UniversalSearchMember {
  const data = row as Row;
  const phone = text(data.mobile) ?? text(data.verified_phone_e164);
  return {
    _id: hexId(data._id) ?? '',
    username: maskSearchUsername(data.username, data.email),
    email: text(data.email) ? maskSearchEmail(data.email) : undefined,
    mobile: phone ? maskTail(phone) : undefined,
    market: text(data.market),
  };
}

/**
 * Email OTP sign-ups get the email's local part as their username, which
 * would undo the email mask next to it. Such a username, or one that is an
 * email or a phone number itself, is masked the same way.
 */
export function maskSearchUsername(
  username: unknown,
  email: unknown,
): string | undefined {
  const name = text(username);
  if (!name) return undefined;
  const local =
    typeof email === 'string' ? email.split('@')[0]?.trim().toLowerCase() : '';
  const revealing =
    name.includes('@') ||
    /^\+?[\d\s-]{6,}$/.test(name) ||
    (Boolean(local) && name.toLowerCase() === local);
  return revealing ? `${name.slice(0, 1)}***` : name;
}

/**
 * The order number a partner record names, upper case as its key holds it:
 * the merchant-order reader's (#3093), merchant-blind like the stored keys.
 */
function recordOrderNumber(row: Row): string | null {
  const reading = readMerchantOrder(row);
  return reading ? reading.normalizedOrderId.toUpperCase() : null;
}

function toConversion(row: Row): Seeded<UniversalSearchConversion> {
  const status = canonicalConversionStatus(row.conversion_status);
  return {
    userId: hexId(row.user_id),
    hit: {
      conversion_id: String(row.conversion_id ?? ''),
      offer_name: text(row.offer_name),
      status: status || undefined,
      order_number: readMerchantOrder(row)?.normalizedOrderId,
      market: text(row.market),
      datetime_conversion: isoDate(row.datetime_conversion),
      tap_id: hexId(row.tap_id),
    },
  };
}

function toClaim(row: Row): Seeded<UniversalSearchClaim> {
  const snapshot = row.offer_snapshot as { name?: unknown } | undefined;
  const recordIds = Array.isArray(row.partner_record_conversion_ids)
    ? row.partner_record_conversion_ids.filter(
        (id): id is string => typeof id === 'string' && id.trim() !== '',
      )
    : undefined;
  return {
    userId: hexId(row.user_id),
    recordIds,
    hit: {
      _id: hexId(row._id) ?? '',
      order_id: text(row.order_id) ?? text(row.orderId),
      status: text(row.status),
      offer_name: text(snapshot?.name),
      purchase_date: isoDate(row.purchase_date),
      created_at: isoDate(row.createdAt),
      partner_record_status: text(row.partner_record_status),
    },
  };
}

function toTap(row: Row): Seeded<UniversalSearchTap> {
  return {
    userId: hexId(row.user_id),
    hit: {
      _id: hexId(row._id) ?? '',
      offer_id: typeof row.offer_id === 'number' ? row.offer_id : undefined,
      partner: text(row.partner),
      flow: text(row.flow),
      result: text(row.result),
      occurred_at: isoDate(row.occurred_at),
    },
  };
}

function toPayout(row: Row): Seeded<UniversalSearchPayout> {
  return {
    userId: hexId(row.user_id),
    hit: {
      _id: hexId(row._id) ?? '',
      status: text(row.status),
      rejection_code: isWithdrawRejectionCode(row.rejection_code)
        ? row.rejection_code
        : undefined,
      amount_net:
        typeof row.amount_net === 'number' ? row.amount_net : undefined,
      currency: text(row.currency),
      market: text(row.market),
      created_at: isoDate(row.createdAt),
    },
  };
}

/** Only the eight shown fields; `compensation_order` is read when it is an object. */
function toCompensation(row: Row): Seeded<UniversalSearchCompensation> {
  const order =
    row.compensation_order && typeof row.compensation_order === 'object'
      ? (row.compensation_order as Row)
      : undefined;
  const offerId = order?.shop_offer_id;
  return {
    userId: hexId(row.user_id),
    hit: {
      _id: hexId(row._id) ?? '',
      amount:
        typeof row.amount === 'number' && Number.isFinite(row.amount)
          ? row.amount
          : undefined,
      currency: text(row.currency),
      created_at: isoDate(row.createdAt),
      order_partner: text(order?.partner),
      shop_offer_id:
        typeof offerId === 'number' && Number.isSafeInteger(offerId)
          ? offerId
          : undefined,
      shop_name: text(order?.shop_name),
      order_number: text(order?.order_number),
    },
  };
}

type ChainList =
  'conversions' | 'claims' | 'taps' | 'payouts' | 'compensations';
type ChainHit<K extends ChainList> = UniversalSearchChain[K][number];

type WorkingChain = UniversalSearchChain & { keys: Set<string> };

const NO_MEMBER = 'no-member';

/** Groups rows by member, deduplicates them and applies the scope rules. */
class ChainBuilder {
  private readonly chains = new Map<string, WorkingChain>();
  private cut = false;

  /**
   * `members` holds the in-scope members found; `lookedUp` every member id
   * that was asked for, so "no member record" is only said of an id that was
   * actually looked up.
   */
  constructor(
    private readonly members: ReadonlyMap<string, UniversalSearchMember>,
    private readonly lookedUp: ReadonlySet<string>,
    private readonly hq: boolean,
  ) {}

  /** A capped read came back full, so rows past the cap may be missing. */
  markCut(): void {
    this.cut = true;
  }

  member(row: Seeded<UniversalSearchMember>): void {
    const chain = this.chain(row.hit._id);
    if (row.seed) addKind(chain, row.seed);
  }

  /**
   * `marketScoped` rows (partner records, payouts) were already filtered by
   * market, so they may stay without a visible member. Claims, taps and
   * compensations carry no market: outside head office they stay only with an
   * in-scope member.
   */
  add<K extends ChainList>(
    list: K,
    row: Seeded<ChainHit<K>>,
    keyOf: (hit: ChainHit<K>) => string,
    marketScoped: boolean,
  ): void {
    const userId = row.userId;
    let chainKey: string;
    if (userId && this.members.has(userId)) {
      chainKey = userId;
    } else if (userId && !this.lookedUp.has(userId)) {
      this.cut = true;
      return;
    } else if (this.hq) {
      chainKey = userId ?? NO_MEMBER;
    } else if (marketScoped) {
      chainKey = NO_MEMBER;
    } else {
      return;
    }
    const chain = this.chain(chainKey);
    const key = `${list}:${keyOf(row.hit)}`;
    if (row.seed) addKind(chain, row.seed);
    if (chain.keys.has(key)) return;
    chain.keys.add(key);
    (chain[list] as ChainHit<K>[]).push(row.hit);
  }

  build(limit: number): { chains: UniversalSearchChain[]; truncated: boolean } {
    let truncated = this.cut;
    const ordered = [...this.chains.values()].sort(
      (a, b) => b.matched_by.length - a.matched_by.length,
    );
    if (ordered.length > limit) truncated = true;
    const chains = ordered.slice(0, limit).map((chain) => {
      const cap = <T>(rows: T[]): T[] => {
        if (rows.length > PER_CHAIN_LIMIT) truncated = true;
        return rows.slice(0, PER_CHAIN_LIMIT);
      };
      return {
        member: chain.member,
        member_missing: chain.member_missing,
        matched_by: chain.matched_by,
        conversions: cap(chain.conversions),
        claims: cap(chain.claims),
        taps: cap(chain.taps),
        payouts: cap(chain.payouts),
        compensations: cap(chain.compensations),
      };
    });
    return { chains, truncated };
  }

  private chain(key: string): WorkingChain {
    let chain = this.chains.get(key);
    if (!chain) {
      const member = this.members.get(key) ?? null;
      chain = {
        member,
        member_missing: !member && key !== NO_MEMBER,
        matched_by: [],
        conversions: [],
        claims: [],
        taps: [],
        payouts: [],
        compensations: [],
        keys: new Set(),
      };
      this.chains.set(key, chain);
    }
    return chain;
  }
}

function addKind(
  chain: UniversalSearchChain,
  kind: UniversalSearchMatchKind,
): void {
  if (!chain.matched_by.includes(kind)) chain.matched_by.push(kind);
}
