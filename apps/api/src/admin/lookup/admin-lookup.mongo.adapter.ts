import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { Pool } from 'pg';

import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';

import { mongoFilter, mongoNumberOrTextIn } from 'src/common/mongo-query';
import { TRACKED_ORDER_PROJECTION } from 'src/offer/missing-order-tracked-order';
import { MissionOrder } from 'src/offer/schemas/missing-order.schema';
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
import { AdminLookupPort, type AdminLookupRow } from './admin-lookup.port';
import { PostgresAdminLookupAdapter } from './admin-lookup.postgres.adapter';

/** A slow plan fails instead of holding the pool, as in the universal search. */
const READ_MAX_TIME_MS = 3_000;

/** What the order-number reader needs, plus scope and the member. */
const CONVERSION_PROJECTION = `${TRACKED_ORDER_PROJECTION} user_id market`;

const PAYOUT_PROJECTION = {
  _id: 1,
  user_id: 1,
  status: 1,
  market: 1,
  createdAt: 1,
} as const;

const CLAIM_PROJECTION = {
  _id: 1,
  user_id: 1,
  order_id: 1,
  orderId: 1,
  status: 1,
  createdAt: 1,
  'offer_snapshot.name': 1,
} as const;

type Stored = Record<string, unknown>;

/** The fields that hold an id, and so cross the port as text. */
const ID_FIELDS = new Set(['_id', 'user_id']);

/**
 * A stored row as the port answers it: an id held as an ObjectId becomes its
 * 24 lower-case hex characters, and every other value stays as stored. With
 * `withId` false the row's own `_id` is left out.
 */
function plainRows(rows: Stored[], withId = true): AdminLookupRow[] {
  return rows.map((row) => {
    const plain: AdminLookupRow = {};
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

/**
 * #6402 Part 6: the MongoDB side of `AdminLookupPort`, and the only file of
 * `admin/lookup` that injects a model. Every query is the one
 * `AdminLookupService` sent before the move: the same filters with their keys
 * in the same order, the same projections, sorts, limits, hint, lean reads,
 * 3-second `maxTimeMS` and `.exec()`.
 *
 * Each read calls its model before its first `await`, so the lookup's reads
 * are built in the order they are written (the recorded failure steps pick a
 * read by its filter). The two partner-record reads are `async`, as the
 * service's own methods around them were, so a read that cannot even be
 * built rejects. The payout and claim reads are not: they sat in one
 * `Promise.all` array, where a read that cannot be built threw at once and
 * the other was never started, and they still do.
 */
@Injectable()
export class MongoAdminLookupAdapter extends AdminLookupPort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversionModel: Model<Conversion>,
    @InjectModel(Withdraw.name)
    private readonly withdrawModel: Model<Withdraw>,
    @InjectModel(MissionOrder.name)
    private readonly claimModel: Model<MissionOrder>,
  ) {
    super();
  }

  async findConversionsById(
    conversionId: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<AdminLookupRow[]> {
    const filter: Stored = { conversion_id: mongoNumberOrTextIn(conversionId) };
    const rows = (await this.conversionModel
      .find(mergeMarketScope(mongoFilter(filter), countrySet))
      .select(CONVERSION_PROJECTION)
      .sort({ datetime_conversion: -1 })
      .limit(limit)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec()) as unknown as Stored[];
    return plainRows(rows, false);
  }

  async findConversionsByOrderKey(
    key: string,
    countrySet: AdminCountrySet,
    limit: number,
  ): Promise<AdminLookupRow[]> {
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

  findPayoutById(
    payoutId: string,
    countrySet: AdminCountrySet,
  ): Promise<AdminLookupRow[]> {
    const read = this.withdrawModel
      .find(
        mergeMarketScope(
          mongoFilter({ _id: new Types.ObjectId(payoutId) }),
          countrySet,
        ),
      )
      .select(PAYOUT_PROJECTION)
      .limit(1)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec() as unknown as Promise<Stored[]>;
    return read.then((rows) => plainRows(rows));
  }

  findClaimById(claimId: string): Promise<AdminLookupRow[]> {
    const read = this.claimModel
      .find(mongoFilter({ _id: new Types.ObjectId(claimId) }))
      .select(CLAIM_PROJECTION)
      .limit(1)
      .maxTimeMS(READ_MAX_TIME_MS)
      .lean()
      .exec() as unknown as Promise<Stored[]>;
    return read.then((rows) => plainRows(rows));
  }
}

export const ADMIN_LOOKUP_PORT_PROVIDER: Provider = {
  provide: AdminLookupPort,
  useFactory: (
    pool?: Pool | null,
    conversionModel?: Model<Conversion>,
    withdrawModel?: Model<Withdraw>,
    claimModel?: Model<MissionOrder>,
  ): AdminLookupPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) {
        throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      }
      return new PostgresAdminLookupAdapter(pool);
    }
    if (!conversionModel || !withdrawModel || !claimModel) {
      throw new Error(
        'Conversion, Withdraw, and MissionOrder Mongoose models are required when DATA_STORE is not postgres',
      );
    }
    return new MongoAdminLookupAdapter(
      conversionModel,
      withdrawModel,
      claimModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Conversion.name), optional: true },
    { token: getModelToken(Withdraw.name), optional: true },
    { token: getModelToken(MissionOrder.name), optional: true },
  ],
};
