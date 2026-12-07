import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import { Types, type ClientSession, type Model } from 'mongoose';
import type { Pool } from 'pg';
import type { AdminV2BrandMatchPartner } from '@gogocash/contracts';

import {
  requirePlainString,
  requireStrictFiniteNumber,
} from 'src/common/mongo-query';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { Brand } from 'src/brand/schemas/brand.schema';
import { BrandRoute } from 'src/brand/schemas/brand-route.schema';
import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import {
  duplicateIn,
  isMongoDuplicateKey,
  mongoSessionOf,
  POSTGRES_POOL_MISSING_MESSAGE,
} from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';
import { plainRows } from 'src/offer/offer-plain-rows';
import { Offer } from 'src/offer/schemas/offer.schema';

import {
  BrandJoinPort,
  type BrandRow,
  type JoinActorRow,
  type JoinRow,
  type NewJoin,
  type ProgramAsRead,
  type ProgramRow,
  type ProgramStatus,
} from './brand-join.port';
import { PostgresBrandJoinAdapter } from './brand-join.postgres.adapter';
import { BrandJoin } from './brand-join.schema';

/** The campaign row: identity, holder, countries, and what Undo guards. */
const CAMPAIGN_FIELDS =
  'source offer_id offer_name offer_name_display brand_id countries countries_iso is_global status disabled';
const BRAND_FIELDS =
  'brand_name is_global default_country disabled switched_off';
const PROGRAM_FIELDS =
  'brand_id status disabled countries countries_iso is_global';
const STATE_FIELDS = 'brand_id status disabled';
const MARKET_FIELDS = 'countries countries_iso';

/**
 * The ObjectId of an id's text. Anything that is not text rejects the call:
 * `new Types.ObjectId(null)` (or `undefined`, or a number) would make an id
 * instead of refusing one.
 */
const oid = (value: string): Types.ObjectId => {
  if (typeof value !== 'string') {
    throw new TypeError('an id must be the text of an ObjectId');
  }
  return new Types.ObjectId(value);
};

/** The session of a transaction, or null: `.session(null)` is the query's "none". */
const sessionOrNull = (tx: TransactionToken | null): ClientSession | null =>
  tx ? mongoSessionOf(tx) : null;

/** A write's options: the session, or nothing at all, as the service passed them. */
const optionsOf = (
  tx: TransactionToken | null,
): { session: ClientSession } | undefined =>
  tx ? { session: mongoSessionOf(tx) } : undefined;

const rowOf = <T>(row: unknown): T => plainRows([row])[0] as T;
const rowsOf = <T>(rows: readonly unknown[]): T[] => plainRows(rows) as T[];

/**
 * A program's state as read, in the order the service's filter named it: each
 * value the program had none of is null, which MongoDB matches against a
 * missing field and a null one alike.
 */
const statusFilter = (status: ProgramStatus) => ({
  status: status.status ?? null,
  disabled: status.disabled ?? null,
});
const asReadFilter = (asRead: ProgramAsRead) => ({
  ...statusFilter(asRead),
  countries_iso: asRead.countries_iso ?? null,
  countries: asRead.countries ?? null,
  is_global: asRead.is_global ?? null,
});

/**
 * `BrandJoinPort` on MongoDB (#6402 Part 38): the `offers`, `brands`,
 * `brand_routes` and `brand_joins` collections. Each method sends the call
 * `BrandJoinService` sent before the move, call for call: the same filter
 * (its keys in the same order), projection, limit and options, the same
 * chain in the same order (and the same `.lean()`, `.exec()` or awaited
 * query), and the same number of arguments (a write that ran in the unit
 * passes its options, which are absent without a session; a put-back after a
 * legacy failure passes none):
 * - reads are lean and leave as plain rows, each ObjectId as its text
 *   (`offer-plain-rows.ts`); a read inside the unit chains
 *   `.session(session ?? null)`;
 * - a write inside the unit passes `{ session }`, or `undefined`, as its last
 *   argument; a conditional write answers whether `matchedCount` was 1;
 * - the campaign rows are sorted oldest first (by id) after the read, as the
 *   service sorted them;
 * - `createJoin` is the only call a unique key can refuse: a duplicate
 *   (11000, 11001 or a duplicate among `writeErrors`) becomes
 *   `DuplicateKeyError`, and ends the transaction when there is one. The
 *   service read only 11000 before the move; the other two forms come from
 *   old servers and bulk writes, and no write here sends them.
 */
@Injectable()
export class MongoBrandJoinAdapter extends BrandJoinPort {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<Offer>,
    @InjectModel(Brand.name) private readonly brandModel: Model<Brand>,
    @InjectModel(BrandJoin.name) private readonly joinModel: Model<BrandJoin>,
    @InjectModel(BrandRoute.name)
    private readonly routeModel: Model<BrandRoute>,
  ) {
    super();
  }

  // -------------------------------------------------------------------
  // Reads outside a transaction
  // -------------------------------------------------------------------

  async joinByRequest(requestId: string): Promise<JoinRow | null> {
    const safeRequestId = requirePlainString(requestId, 'request id');
    const row = await this.joinModel
      .findOne({ request_id: safeRequestId })
      .lean();
    return row ? rowOf<JoinRow>(row) : null;
  }

  async joinById(joinId: string): Promise<JoinRow | null> {
    const row = await this.joinModel.findById(oid(joinId)).lean();
    return row ? rowOf<JoinRow>(row) : null;
  }

  async campaignRows(
    partner: AdminV2BrandMatchPartner,
    campaignId: number,
  ): Promise<ProgramRow[]> {
    const safePartner = requirePlainString(
      partner,
      'partner',
    ) as AdminV2BrandMatchPartner;
    const safeCampaignId = requireStrictFiniteNumber(campaignId, 'campaign id');
    const source =
      safePartner === 'involve' ? { $in: ['involve', null] } : safePartner;
    const rows = await this.offerModel
      .find({ source, offer_id: safeCampaignId } as Record<string, unknown>)
      .select(CAMPAIGN_FIELDS)
      .limit(2)
      .lean()
      .exec();
    return rowsOf<ProgramRow>(rows).sort((a, b) =>
      a._id < b._id ? -1 : a._id > b._id ? 1 : 0,
    );
  }

  async brandById(brandId: string): Promise<BrandRow | null> {
    const row = await this.brandModel
      .findById(oid(brandId))
      .select(BRAND_FIELDS)
      .lean()
      .exec();
    return row ? rowOf<BrandRow>(row) : null;
  }

  async programsOfBrand(brandId: string): Promise<ProgramRow[]> {
    const rows = await this.offerModel
      .find({ brand_id: oid(brandId) })
      .select(MARKET_FIELDS)
      .lean()
      .exec();
    return rowsOf<ProgramRow>(rows);
  }

  async programById(programId: string): Promise<ProgramRow | null> {
    const row = await this.offerModel
      .findById(oid(programId))
      .select(PROGRAM_FIELDS)
      .lean()
      .exec();
    return row ? rowOf<ProgramRow>(row) : null;
  }

  // -------------------------------------------------------------------
  // Reads inside the write unit
  // -------------------------------------------------------------------

  async countRoutesToProgram(
    brandId: string,
    programId: string,
    tx: TransactionToken | null,
  ): Promise<number> {
    return this.routeModel
      .countDocuments({
        brand_id: oid(brandId),
        integration_id: oid(programId),
      })
      .session(sessionOrNull(tx))
      .exec();
  }

  async programState(
    programId: string,
    tx: TransactionToken | null,
  ): Promise<ProgramRow | null> {
    const row = await this.offerModel
      .findById(oid(programId))
      .select(STATE_FIELDS)
      .session(sessionOrNull(tx))
      .lean()
      .exec();
    return row ? rowOf<ProgramRow>(row) : null;
  }

  // -------------------------------------------------------------------
  // Writes inside the write unit
  // -------------------------------------------------------------------

  async claimProgram(
    programId: string,
    brandId: string,
    asRead: ProgramAsRead,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const res = await this.offerModel.updateOne(
      {
        _id: oid(programId),
        brand_id: null,
        ...asReadFilter(asRead),
      } as Record<string, unknown>,
      { $set: { brand_id: oid(brandId) } },
      optionsOf(tx),
    );
    return res.matchedCount === 1;
  }

  async holdCampaignRow(
    offerId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const res = await this.offerModel.updateOne(
      { _id: oid(offerId), brand_id: null },
      { $set: { updatedAt: new Date() } },
      optionsOf(tx),
    );
    return res.matchedCount === 1;
  }

  async touchLiveBrand(
    brandId: string,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const res = await this.brandModel.updateOne(
      { _id: oid(brandId), disabled: { $ne: true } },
      { $set: { updatedAt: new Date() } },
      optionsOf(tx),
    );
    return res.matchedCount === 1;
  }

  async createJoin(
    record: NewJoin,
    tx: TransactionToken | null,
  ): Promise<string> {
    const options = optionsOf(tx);
    const stored: BrandJoin = {
      request_id: record.request_id,
      payload_hash: record.payload_hash,
      partner: record.partner,
      campaign_id: record.campaign_id,
      program_id: oid(record.program_id),
      brand_id: oid(record.brand_id),
      brand_name: record.brand_name,
      countries: [...record.countries],
      program_before: record.program_before,
      status: record.status,
      joined_by: record.joined_by,
      joined_at: record.joined_at,
    };
    try {
      const [created] = await this.joinModel.create([stored], options);
      return String(created._id);
    } catch (error) {
      // A unique key refused it: in a transaction that ends it (`duplicateIn`
      // poisons the token); outside one it is the same error with nothing to
      // end. Any other error leaves as the store threw it.
      if (!isMongoDuplicateKey(error)) throw error;
      throw tx
        ? duplicateIn(tx, error)
        : new DuplicateKeyError(undefined, { cause: error });
    }
  }

  async releaseProgram(
    programId: string,
    brandId: string,
    asRead: ProgramAsRead,
    tx: TransactionToken | null,
  ): Promise<boolean> {
    const res = await this.offerModel.updateOne(
      {
        _id: oid(programId),
        brand_id: oid(brandId),
        ...asReadFilter(asRead),
      } as Record<string, unknown>,
      { $unset: { brand_id: 1 } },
      optionsOf(tx),
    );
    return res.matchedCount === 1;
  }

  async markJoinUndone(
    joinId: string,
    by: JoinActorRow,
    at: Date,
    tx: TransactionToken | null,
  ): Promise<JoinRow | null> {
    const done = await this.joinModel
      .findOneAndUpdate(
        { _id: oid(joinId), status: 'joined' },
        {
          $set: {
            status: 'undone',
            undone_by: { id: by.id, label: by.label },
            undone_at: at,
          },
        },
        { ...optionsOf(tx), returnDocument: 'after' },
      )
      .lean();
    return done ? rowOf<JoinRow>(done) : null;
  }

  // -------------------------------------------------------------------
  // Put-backs after a legacy failure
  // -------------------------------------------------------------------

  async unclaimProgram(
    programId: string,
    brandId: string,
    status: ProgramStatus,
  ): Promise<boolean> {
    const res = await this.offerModel.updateOne(
      {
        _id: oid(programId),
        brand_id: oid(brandId),
        ...statusFilter(status),
      } as Record<string, unknown>,
      { $unset: { brand_id: 1 } },
    );
    return res.matchedCount === 1;
  }

  async discardJoin(joinId: string): Promise<void> {
    await this.joinModel.deleteOne({ _id: oid(joinId) });
  }

  async reclaimProgram(
    programId: string,
    brandId: string,
    status: ProgramStatus,
  ): Promise<boolean> {
    const res = await this.offerModel.updateOne(
      {
        _id: oid(programId),
        brand_id: null,
        ...statusFilter(status),
      } as Record<string, unknown>,
      { $set: { brand_id: oid(brandId) } },
    );
    return res.matchedCount === 1;
  }

  async reopenJoin(joinId: string): Promise<void> {
    await this.joinModel.updateOne(
      { _id: oid(joinId) },
      {
        $set: { status: 'joined' },
        $unset: { undone_by: 1, undone_at: 1 },
      },
    );
  }
}

export const BRAND_JOIN_PORT_PROVIDER: Provider = {
  provide: BrandJoinPort,
  useFactory: (
    pool?: Pool | null,
    offerModel?: Model<Offer>,
    brandModel?: Model<Brand>,
    joinModel?: Model<BrandJoin>,
    routeModel?: Model<BrandRoute>,
  ): BrandJoinPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresBrandJoinAdapter(pool);
    }
    if (!offerModel || !brandModel || !joinModel || !routeModel) {
      throw new Error('Models are missing for BrandJoinPort');
    }
    return new MongoBrandJoinAdapter(
      offerModel,
      brandModel,
      joinModel,
      routeModel,
    );
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(Offer.name), optional: true },
    { token: getModelToken(Brand.name), optional: true },
    { token: getModelToken(BrandJoin.name), optional: true },
    { token: getModelToken(BrandRoute.name), optional: true },
  ],
};
