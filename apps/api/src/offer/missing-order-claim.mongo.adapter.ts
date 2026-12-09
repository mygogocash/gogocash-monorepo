import { type FactoryProvider, Injectable } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { type Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import { TrackingTap } from 'src/tracking-tap/schemas/tracking-tap.schema';
import {
  TAP_SNAPSHOT_SOURCE_FIELDS,
  buildTapSnapshot,
  type TapSnapshotSource,
} from 'src/tracking-tap/tap-snapshot';
import { User } from 'src/user/schemas/user.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';

import {
  CLAIM_MEMBER_FIELDS,
  CLAIM_OFFER_FIELDS,
  MissingOrderClaimPort,
  type ClaimListQuery,
  type ClaimMemberRow,
  type ClaimOfferRow,
  type ClaimPage,
  type ClaimTapLookup,
  type ClaimTapSnapshot,
  type ClaimWithRefsRow,
  type MissingOrderClaimRow,
  type NewMissingOrderClaim,
  type TrackedOrderCandidateRow,
} from './missing-order-claim.port';
import {
  MISSING_ORDER_TRACKED_LOOKUP_LIMIT,
  TRACKED_ORDER_PROJECTION,
  claimedOrderFilter,
  trackedOrderFilter,
} from './missing-order-tracked-order';
import { plainRows } from './offer-plain-rows';
import { MissionOrder } from './schemas/missing-order.schema';
import { Offer } from './schemas/offer.schema';

type Row = Record<string, unknown>;

const DAY_MS = 24 * 60 * 60 * 1000;
/** The claim's tap read sits on the member's submit; it uses the member index. */
const CLAIM_TAP_LOOKUP_MAX_TIME_MS = 500;

/** Convert known identifiers and preserve stored types in the other fields. */
function withHexIds(row: object, fields: readonly string[]): Row {
  const plain: Row = { ...row };
  for (const field of fields) {
    const value = plain[field];
    if (value instanceof Types.ObjectId) plain[field] = value.toHexString();
  }
  return plain;
}

/**
 * A read built now and sent when its answer is first asked for, as the
 * Mongoose query it stands for was when the service's `Promise.all` took it,
 * whose answer is mapped once it arrives: sent once, however often it is
 * asked for. A read that could not be built has already thrown. The form of
 * `mappedWhenAwaited` in `dashboard-engagement.mongo.adapter.ts` (#6402 Part
 * 11b) and `policy-aggregate.mongo.adapter.ts` (#6462 Part 12).
 */
function mappedWhenAwaited<T, R>(
  read: PromiseLike<T>,
  map: (answer: T) => R,
): Promise<R> {
  let mapped: Promise<R> | undefined;
  const answer = () => (mapped ??= Promise.resolve(read.then(map)));
  return {
    then: (onFulfilled, onRejected) => answer().then(onFulfilled, onRejected),
    catch: (onRejected) => answer().catch(onRejected),
    finally: (onFinally) => answer().finally(onFinally),
    [Symbol.toStringTag]: 'Promise',
  } as Promise<R>;
}

/**
 * `MissingOrderClaimPort` on MongoDB (#6463 Part 12). Each method sends the
 * commands `OfferService` sent before the move, and nothing else:
 *
 * - `findClaimOffer`: `Offer.findById(id).select(4 fields).lean()`;
 * - `findClaimMember` (#6463 Part 18): `User.findOne({ _id }).select(6
 *   fields).lean()`;
 * - `findTrackedOrderCandidates` (#6463 Part 18):
 *   `Conversion.find(trackedOrderFilter(...)).select(TRACKED_ORDER_PROJECTION)
 *   .limit(MISSING_ORDER_TRACKED_LOOKUP_LIMIT).lean()`;
 * - `findClaimTapSnapshot` (#6398 Part 9a): `TrackingTap.findOne(...)
 *   .sort({ occurred_at: -1 }).select(TAP_SNAPSHOT_SOURCE_FIELDS)
 *   .maxTimeMS(500).lean()`, the read `readClaimTapSnapshot` in
 *   `tracking-tap/tap-snapshot.ts` sent before it moved here: the same filter,
 *   sort, fields and half-second limit, nothing read for a provider id that
 *   is not a finite number, and a tap log that cannot answer is no failure;
 * - `hasOpenClaimForOrder`: `findOne(claimedOrderFilter(...)).select('_id')
 *   .lean()`;
 * - `createMissingOrderClaim`: `new MissionOrder({ ... }).save()`, one insert,
 *   with no read before it. The unique `dedupe_key` can refuse it, and that
 *   error leaves here as it came, as it always escaped the service;
 * - `listClaims`: `find(filter).skip().limit().lean()`, no sort, then one
 *   `find` of the offers the page names (`offer_name`) and one of the members
 *   (`name`, `email`), started together. This is what `populate('offer_id')`
 *   and `populate('user_id')` sent. The claim's `offer_id` and `user_id` are
 *   `Mixed` paths (the schema declares them with the bson `ObjectId` class, not
 *   with the schema type), so Mongoose casts nothing when a row is read and
 *   populate met the stored values: `idsNamedBy` and `joined` follow its rules
 *   for them (a stored `null` adds `null`, text for an id is sent as text, an
 *   id and the same id as text are two entries, an array adds its elements, an
 *   object adds its `_id`). The page's rows are then made
 *   into documents, as `find()` made them, so the schema's defaults still fill
 *   in `status`, `currency` and `remarks`, and a field the schema does not
 *   declare is not shown, as a document never showed it;
 * - `countClaims`: `countDocuments(filter)`.
 *
 * A store error is rethrown. An id is built here with `new Types.ObjectId`,
 * before any command, so an id that is not an id throws and sends nothing.
 * IDs leave as hex strings. Member and tracked-order rows keep the stored
 * types of their other fields for the snapshot and repeat-claim guard.
 *
 * `findClaimOffer` and `hasOpenClaimForOrder` are not `async` on purpose. The
 * service read each of them inside a `Promise.all` beside another read, where
 * a model that throws while its query is built stops the array before the
 * other read starts. An `async` method would turn that throw into a rejection
 * and let the other read start; these two throw at the call as the service's
 * own calls did.
 *
 * `findClaimMember` and `findTrackedOrderCandidates` are the other read of
 * each of those two arrays (#6463 Part 18). The service handed `Promise.all`
 * their unsent Mongoose queries, which went out when it took them, after the
 * read beside them, which these two send at their call. So these two build
 * the query at the call, and throw there as the model does, but send it only
 * when the answer is first asked for (`mappedWhenAwaited`): an `async` method,
 * or a `.then(map)` at the call, would send it first and change the order the
 * recordings hold.
 */
@Injectable()
export class MongoMissingOrderClaimAdapter extends MissingOrderClaimPort {
  constructor(
    @InjectModel(MissionOrder.name)
    private readonly missionOrderModel: Model<MissionOrder>,
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    // #6399: the member's name and e-mail beside each claim in the list.
    @InjectModel(User.name) private readonly userModel: Model<User>,
    // #6398: the tap a new claim copies.
    @InjectModel(TrackingTap.name)
    private readonly trackingTapModel: Model<TrackingTap>,
    // #6405: the conversions that may already hold a claimed order (#3094).
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
  ) {
    super();
  }

  findClaimMember(userId: string): Promise<ClaimMemberRow | null> {
    return mappedWhenAwaited(
      this.userModel
        .findOne({ _id: new Types.ObjectId(userId) })
        .select(CLAIM_MEMBER_FIELDS.join(' '))
        .lean(),
      (row) =>
        row === null
          ? null
          : (withHexIds(row, ['_id', 'merged_into_user_id']) as ClaimMemberRow),
    );
  }

  findTrackedOrderCandidates(
    userId: string,
    orderNumber: string,
  ): Promise<TrackedOrderCandidateRow[]> {
    return mappedWhenAwaited(
      this.conversionModel
        .find(
          trackedOrderFilter(new Types.ObjectId(userId), orderNumber) as never,
        )
        .select(TRACKED_ORDER_PROJECTION)
        .limit(MISSING_ORDER_TRACKED_LOOKUP_LIMIT)
        .lean(),
      (rows) =>
        rows.map(
          (row) =>
            withHexIds(row, [
              '_id',
              'conversion_id',
              'provider_conversion_id',
            ]) as TrackedOrderCandidateRow,
        ),
    );
  }

  findClaimOffer(offerId: string): Promise<ClaimOfferRow | null> {
    return this.offerModel
      .findById(new Types.ObjectId(offerId))
      .select(CLAIM_OFFER_FIELDS.join(' '))
      .lean()
      .then((row) =>
        row === null ? null : (plainRows([row])[0] as ClaimOfferRow),
      );
  }

  async findClaimTapSnapshot(
    lookup: ClaimTapLookup,
  ): Promise<ClaimTapSnapshot | undefined> {
    // Built before the read and outside its catch: an id that is not an id
    // throws and reads nothing, as it did before the move.
    const userId = new Types.ObjectId(lookup.userId);
    const snapshot = await this.readClaimTapSnapshot(userId, lookup);
    return snapshot === undefined
      ? undefined
      : (plainRows([snapshot])[0] as unknown as ClaimTapSnapshot);
  }

  /**
   * #3109: the member's latest successful tap on this partner programme up to
   * the end of the purchase day (the date may carry no time). Served by
   * `tracking_tap_member_offer_time_v1`. Never throws: a claim is saved
   * without a snapshot when the tap log cannot answer.
   */
  private async readClaimTapSnapshot(
    userId: Types.ObjectId,
    lookup: ClaimTapLookup,
  ) {
    try {
      if (!Number.isFinite(lookup.providerOfferId)) return undefined;
      const tap = (await this.trackingTapModel
        .findOne({
          user_id: userId,
          offer_id: lookup.providerOfferId,
          partner: lookup.partner,
          result: 'success',
          occurred_at: {
            $lt: new Date(lookup.purchaseDate.getTime() + DAY_MS),
          },
        })
        .sort({ occurred_at: -1 })
        .select(TAP_SNAPSHOT_SOURCE_FIELDS)
        .maxTimeMS(CLAIM_TAP_LOOKUP_MAX_TIME_MS)
        .lean()) as TapSnapshotSource | null;
      return buildTapSnapshot(tap);
    } catch {
      return undefined;
    }
  }

  hasOpenClaimForOrder(userId: string, orderNumber: string): Promise<boolean> {
    return this.missionOrderModel
      .findOne(
        claimedOrderFilter(new Types.ObjectId(userId), orderNumber) as never,
      )
      .select('_id')
      .lean()
      .then((row) => row != null);
  }

  async createMissingOrderClaim(
    claim: NewMissingOrderClaim,
  ): Promise<MissingOrderClaimRow> {
    const document = new this.missionOrderModel({
      ...claim,
      user_id: new Types.ObjectId(claim.user_id),
      offer_id: new Types.ObjectId(claim.offer_id),
      ...(claim.tap_id === undefined
        ? {}
        : { tap_id: new Types.ObjectId(claim.tap_id) }),
    });
    const saved = await document.save();
    return plainRows([saved.toObject()])[0] as MissingOrderClaimRow;
  }

  async listClaims(
    userId: string,
    query: ClaimListQuery,
    page: ClaimPage,
  ): Promise<ClaimWithRefsRow[]> {
    const claims = (await this.missionOrderModel
      .find(claimListFilter(userId, query) as never)
      .skip(page.skip)
      .limit(page.limit)
      .lean()) as unknown as Row[];

    // Both lookups start before either is awaited: a failure of one does not
    // stop the other from being sent, as the two populates ran side by side.
    const [offers, members] = await Promise.all([
      this.readOffers(idsNamedBy(claims, 'offer_id')),
      this.readMembers(idsNamedBy(claims, 'user_id')),
    ]);
    const offerById = new Map(
      offers.map((offer) => [String(offer._id), offer] as const),
    );
    const memberById = new Map(
      members.map((member) => [String(member._id), member] as const),
    );

    // The offer and the member go where the ids were, so each key keeps its
    // place. A claim that stores no id stays without one, and a stored null
    // stays null.
    const shown = claims.map((claim) => {
      const row = this.declaredFields(
        this.missionOrderModel.hydrate(claim).toObject() as unknown as Row,
      );
      return {
        ...row,
        ...joined('offer_id', claim.offer_id, offerById),
        ...joined('user_id', claim.user_id, memberById),
      };
    });
    return plainRows(shown) as unknown as ClaimWithRefsRow[];
  }

  async countClaims(userId: string, query: ClaimListQuery): Promise<number> {
    return this.missionOrderModel.countDocuments(
      claimListFilter(userId, query) as never,
    );
  }

  /**
   * What a document of the claim schema shows: the fields the schema declares.
   * A stored field it does not declare, such as the legacy `created_at`, is kept
   * in the document but never read through it, and `toObject()` would show it,
   * so it is left out here. `__v` is the version key Mongoose adds.
   */
  private declaredFields(row: Row): Row {
    return Object.fromEntries(
      Object.entries(row).filter(
        ([key]) =>
          key === '__v' ||
          this.missionOrderModel.schema.path(key) !== undefined,
      ),
    );
  }

  private async readOffers(ids: unknown[]): Promise<Row[]> {
    if (ids.length === 0) return [];
    return (await this.offerModel
      .find({ _id: { $in: ids } } as never)
      .select('offer_name')
      .lean()) as unknown as Row[];
  }

  private async readMembers(ids: unknown[]): Promise<Row[]> {
    if (ids.length === 0) return [];
    return (await this.userModel
      .find({ _id: { $in: ids } } as never)
      .select('name email')
      .lean()) as unknown as Row[];
  }
}

/**
 * The filter of a member's claim list, key for key as the service built it:
 * the escaped search on the order id and on its legacy field, then the status
 * and the purchase dates when given, and the member last.
 */
function claimListFilter(userId: string, query: ClaimListQuery) {
  const safeSearch = escapeRegexLiteral(query.search);
  const purchaseDateRange = {
    ...(query.purchasedFrom ? { $gte: query.purchasedFrom } : {}),
    ...(query.purchasedTo ? { $lte: query.purchasedTo } : {}),
  };
  return {
    $or: [
      { order_id: { $regex: safeSearch, $options: 'i' } },
      { orderId: { $regex: safeSearch, $options: 'i' } },
    ],
    ...(query.status ? { status: query.status } : {}),
    ...(Object.keys(purchaseDateRange).length
      ? { purchase_date: purchaseDateRange }
      : {}),
    user_id: new Types.ObjectId(userId),
  };
}

/**
 * The ids a page of claims names in `field`, as `populate` collected them (the
 * claim's `offer_id` and `user_id` are `Mixed` paths, so nothing is cast when a
 * row is read and populate meets the value as it is stored):
 * - a key that is missing adds nothing, a stored `null` adds `null`;
 * - an object that holds an `_id` adds that `_id`;
 * - an array adds each of its elements, nested arrays included, and an empty
 *   array adds nothing;
 * - the list is made unique the way Mongoose makes it: text, numbers and `null`
 *   by value (so an id and the same id as text stay apart), ids by their hex,
 *   and every other value, objects included, each time it appears.
 * Mongoose casts the text to an id when it sends the query. When every value is
 * `null`, nothing is read.
 */
function idsNamedBy(rows: readonly Row[], field: string): unknown[] {
  const seenValues = new Set<unknown>();
  const seenIds = new Set<string>();
  const ids: unknown[] = [];
  for (const id of rows.flatMap((row) => populatedIds(row[field]))) {
    if (typeof id === 'number' || typeof id === 'string' || id == null) {
      if (seenValues.has(id)) continue;
      seenValues.add(id);
    } else if (isObjectId(id)) {
      if (seenIds.has(id.toHexString())) continue;
      seenIds.add(id.toHexString());
    }
    ids.push(id);
  }
  return ids.every((id) => id === null) ? [] : ids;
}

/** What one stored value names: see `idsNamedBy`. */
function populatedIds(stored: unknown): unknown[] {
  if (stored === undefined) return [];
  const named = holdsId(stored) ? stored._id : stored;
  return Array.isArray(named) ? deepFlatten(named) : [named];
}

function deepFlatten(list: readonly unknown[]): unknown[] {
  return list.flatMap((item) =>
    Array.isArray(item) ? deepFlatten(item) : item === undefined ? [] : [item],
  );
}

/** An object other than an id that holds an `_id`, such as `{ _id: <id> }`. */
function holdsId(value: unknown): value is { _id: unknown } {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    !isObjectId(value) &&
    (value as { _id?: unknown })._id != null
  );
}

function isObjectId(value: unknown): value is { toHexString(): string } {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  );
}

/**
 * `{ [field]: what the claim names }`: the stored value is replaced by the
 * document of the id it names, or by `null` when that id is not stored; a claim
 * that stores no key keeps none, and an empty array stays as it is. A stored
 * array names its FIRST element, as populate joined it, except a stored array
 * whose first element is an array or an object holding an `_id`, which populate
 * joins differently; see the fuzz spec
 * (`missing-order-claim.populate-fuzz.mongo.spec.ts`).
 */
function joined(
  field: 'offer_id' | 'user_id',
  stored: unknown,
  byId: ReadonlyMap<string, Row>,
): Row {
  if (stored === undefined) return {};
  const named = holdsId(stored) ? stored._id : stored;
  if (Array.isArray(named)) {
    if (named.length === 0) return {};
    return { [field]: documentOf(named[0], byId) };
  }
  return { [field]: documentOf(named, byId) };
}

function documentOf(id: unknown, byId: ReadonlyMap<string, Row>) {
  return id === null ? null : (byId.get(String(id)) ?? null);
}

import { PostgresMissingOrderClaimAdapter } from './missing-order-claim.postgres.adapter';

/** The claims port, switched on `DATA_STORE`, for OfferModule's providers. */
export const MISSING_ORDER_CLAIM_PORT_PROVIDER: FactoryProvider = {
  provide: MissingOrderClaimPort,
  useFactory: (
    pool: Pool | null | undefined,
    missionOrderModel: Model<MissionOrder>,
    offerModel: Model<Offer>,
    userModel: Model<User>,
    trackingTapModel: Model<TrackingTap>,
    conversionModel: Model<Conversion>,
  ) => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresMissingOrderClaimAdapter(pool);
    }
    return new MongoMissingOrderClaimAdapter(
      missionOrderModel,
      offerModel,
      userModel,
      trackingTapModel,
      conversionModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(MissionOrder.name), optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(User.name), optional: true },
    { token: getModelToken(TrackingTap.name), optional: true },
    { token: getModelToken(Conversion.name), optional: true },
  ],
};
