import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import {
  mongoFilter,
  mongoIn,
  mongoNumberOrTextIn,
} from 'src/common/mongo-query';
import {
  TRACKED_ORDER_PROJECTION,
  trackedOrderFilter,
} from 'src/offer/missing-order-tracked-order';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
import {
  TRACKING_TAP_MEMBER_OFFER_TIME_INDEX,
  TrackingTap,
} from 'src/tracking-tap/schemas/tracking-tap.schema';
import {
  CONVERSION_ORDER_NUMBER_KEYS_FIELD,
  CONVERSION_ORDER_NUMBER_KEYS_INDEX,
  Conversion,
} from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';
import {
  mergeMarketScope,
  type AdminCountrySet,
} from '../scope/admin-geo-scope';
import { WalletAdjustment } from '../wallets/schemas/wallet-adjustment.schema';
import {
  UniversalSearchPort,
  type UniversalSearchClaimMatch,
  type UniversalSearchRow,
} from './universal-search.port';
import { PostgresUniversalSearchAdapter } from './universal-search.postgres.adapter';

/** Every read is bounded: a slow plan fails instead of holding the pool. */
const READ_MAX_TIME_MS = 3_000;

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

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

type Stored = Record<string, unknown>;

/** The fields that hold an id, and so cross the port as text. */
const ID_FIELDS = new Set(['_id', 'user_id', 'tap_id']);

/**
 * A stored row as the port answers it: an id held as an ObjectId becomes its
 * 24 lower-case hex characters, and every other value stays as stored. With
 * `withId` false the row's own `_id` is left out.
 */
function plainRows(rows: Stored[], withId = true): UniversalSearchRow[] {
  return rows.map((row) => {
    const plain: UniversalSearchRow = {};
    for (const [key, value] of Object.entries(row)) {
      if (key === '_id' && !withId) continue;
      plain[key] =
        ID_FIELDS.has(key) && value instanceof Types.ObjectId
          ? value.toHexString()
          : value;
    }
    return plain;
  });
}

/** Member ids as the store holds them; a text that is not an id matches nothing. */
function toObjectIds(ids: readonly string[]): Types.ObjectId[] {
  return ids
    .filter((id) => OBJECT_ID_HEX.test(id))
    .map((id) => new Types.ObjectId(id));
}

/**
 * #6402 Part 8: the MongoDB side of `UniversalSearchPort`, and the only file
 * of `admin/universal-search` that injects a model. Every query is the one
 * `UniversalSearchService` sent before the move: the same filters with their
 * keys in the same order, the same projections, sorts, limits, hints, lean
 * reads, 3-second `maxTimeMS` and `.exec()`.
 *
 * Each method is `async`, so a query that cannot even be built rejects, as it
 * did inside the service's own `async` methods. Each calls its model before
 * its first `await`, so the search's two `Promise.all` arrays still build
 * their queries in the order they are written (the recorded failure steps
 * count the calls of each model in that order).
 */
@Injectable()
export class MongoUniversalSearchAdapter extends UniversalSearchPort {
  constructor(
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
  ) {
    super();
  }

  async findConversionsById(
    conversionId: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    return plainRows(
      await this.readConversions(
        { conversion_id: mongoNumberOrTextIn(conversionId) },
        countrySet,
        limit,
      ),
      false,
    );
  }

  async findConversionsByIds(
    conversionIds: readonly number[],
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    return plainRows(
      await this.readConversions(
        { conversion_id: mongoIn(conversionIds) },
        countrySet,
        limit,
      ),
      false,
    );
  }

  async findConversionsOfMembers(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    return plainRows(
      await this.readConversions(
        { user_id: mongoIn(toObjectIds(userIds)) },
        countrySet,
        limit,
      ),
      false,
    );
  }

  async findConversionsByOrderKey(
    key: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const rows = (await this.conversionModel
      .find(
        mergeMarketScope(
          mongoFilter({ [CONVERSION_ORDER_NUMBER_KEYS_FIELD]: key }),
          countrySet,
        ),
      )
      .select(CONVERSION_PROJECTION)
      .sort({ datetime_conversion: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .hint(CONVERSION_ORDER_NUMBER_KEYS_INDEX)
      .lean()
      .exec()) as unknown as Stored[];
    return plainRows(rows, false);
  }

  async findMemberConversionsForOrder(
    userId: string,
    orderNumber: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const rows = (await this.conversionModel
      .find(
        mergeMarketScope(
          trackedOrderFilter(new Types.ObjectId(userId), orderNumber) as Stored,
          countrySet,
        ),
      )
      .select(CONVERSION_PROJECTION)
      .sort({ datetime_conversion: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as Stored[];
    return plainRows(rows, false);
  }

  async findClaims(
    match: UniversalSearchClaimMatch,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const or: Stored[] = [];
    if (match.claimId !== undefined) {
      or.push({ _id: new Types.ObjectId(match.claimId) });
    }
    if (match.orderNumber !== undefined) {
      const pattern = {
        $regex: `^\\s*${escapeRegexLiteral(match.orderNumber)}\\s*$`,
        $options: 'i',
      };
      or.push({ order_id: pattern }, { orderId: pattern });
    }
    return plainRows(await this.readClaims({ $or: or }, limit));
  }

  async findClaimsOfMembers(
    userIds: readonly string[],
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    return plainRows(
      await this.readClaims({ user_id: mongoIn(toObjectIds(userIds)) }, limit),
    );
  }

  async findTapById(
    tapId: string,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const rows = (await this.tapModel
      .find(mongoFilter({ _id: new Types.ObjectId(tapId) }))
      .select(TAP_PROJECTION)
      .sort({ occurred_at: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as Stored[];
    return plainRows(rows);
  }

  async findTapsOfMembers(
    userIds: readonly string[],
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    const rows = (await this.tapModel
      .find(mongoFilter({ user_id: mongoIn(toObjectIds(userIds)) }))
      .select(TAP_PROJECTION)
      .sort({ occurred_at: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .hint(TRACKING_TAP_MEMBER_OFFER_TIME_INDEX)
      .lean()
      .exec()) as unknown as Stored[];
    return plainRows(rows);
  }

  async findPayoutById(
    payoutId: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    return plainRows(
      await this.readPayouts(
        { _id: new Types.ObjectId(payoutId) },
        countrySet,
        limit,
      ),
    );
  }

  async findPayoutsOfMembers(
    userIds: readonly string[],
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<UniversalSearchRow[]> {
    return plainRows(
      await this.readPayouts(
        { user_id: mongoIn(toObjectIds(userIds)) },
        countrySet,
        limit,
      ),
    );
  }

  async findCompensationsOfMembers(
    userIds: readonly string[],
    limit: number,
  ): Promise<UniversalSearchRow[]> {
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
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as Stored[];
    return plainRows(rows);
  }

  /** Partner records in the admin's markets, newest first. */
  private readConversions(
    filter: Stored,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<Stored[]> {
    return this.conversionModel
      .find(mergeMarketScope(mongoFilter(filter), countrySet))
      .select(CONVERSION_PROJECTION)
      .sort({ datetime_conversion: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec() as unknown as Promise<Stored[]>;
  }

  /** Claims, newest first. `missionorders` has no index on `order_id`. */
  private readClaims(filter: Stored, limit: number): Promise<Stored[]> {
    return this.claimModel
      .find(mongoFilter(filter))
      .select(CLAIM_PROJECTION)
      .sort({ createdAt: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec() as unknown as Promise<Stored[]>;
  }

  /** Payouts in the admin's markets, newest first. */
  private readPayouts(
    filter: Stored,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<Stored[]> {
    return this.withdrawModel
      .find(mergeMarketScope(mongoFilter(filter), countrySet))
      .select(PAYOUT_PROJECTION)
      .sort({ createdAt: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec() as unknown as Promise<Stored[]>;
  }
}

export const UNIVERSAL_SEARCH_PORT_PROVIDER: Provider = {
  provide: UniversalSearchPort,
  useFactory: (
    pool: Pool | null | undefined,
    conversionModel: Model<Conversion> | undefined,
    claimModel: Model<MissionOrder> | undefined,
    tapModel: Model<TrackingTap> | undefined,
    withdrawModel: Model<Withdraw> | undefined,
    walletAdjustmentModel: Model<WalletAdjustment> | undefined,
  ): UniversalSearchPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresUniversalSearchAdapter(pool);
    }
    if (
      !conversionModel ||
      !claimModel ||
      !tapModel ||
      !withdrawModel ||
      !walletAdjustmentModel
    ) {
      throw new Error(
        'UniversalSearch Mongoose models are required when DATA_STORE is mongo',
      );
    }
    return new MongoUniversalSearchAdapter(
      conversionModel,
      claimModel,
      tapModel,
      withdrawModel,
      walletAdjustmentModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(MissionOrder.name), optional: true },
    { token: getModelToken(TrackingTap.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(WalletAdjustment.name), optional: true },
  ],
};
