import { Injectable, type Provider } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import {
  Conversion,
  ConversionDocument,
} from 'src/withdraw/schemas/conversion.schema';

import {
  ConversionLifecyclePort,
  type LegacyConversionKey,
  type LegacyConversionRow,
  type LegacyReadState,
  type LegacyUpdateConditions,
} from './conversion-lifecycle.port';

/**
 * #6358 Part 2 (A1): the fields the guarded legacy write must always still
 * find on the row as the read saw it. `updatedAt` moves on a write through
 * the model in a later millisecond; status and payout are compared as well,
 * because some bookkeeping writers pass `timestamps: false`.
 *
 * #7121: Mongoose stamps `updatedAt` from the clock, to the millisecond, so
 * a rival write in the same millisecond keeps it. The guard therefore also
 * compares every field the write itself sets (`legacyReadState`), so a
 * rival change to one of those fields is never written over, whatever the
 * clock reads.
 */
const LEGACY_READ_STATE_FIELDS = [
  'updatedAt',
  'conversion_status',
  'payout',
] as const;

/**
 * #6358 Part 2 (A1b): the guard's clause, built from the row as stored (a
 * lean read), never as the model casts it. A1 compared the cast values, so
 * a row whose payout is stored as text, NaN or Decimal128, or whose
 * `updatedAt` is not a date (written outside the model), never matched its
 * own unchanged read and answered `stale` on every write.
 *
 * It is an `$expr`, because Mongoose casts a plain equality to the schema
 * type (text `'40'` becomes the number 40, which never matches). Mongoose also
 * casts `$expr` comparisons whose left side is a bare `'$path'`, even through
 * `$literal` (`helpers/query/cast$expr.js`, mongoose 9.11.4); a left side of
 * `$ifNull` is not cast. `$ifNull` also makes a missing field read as null,
 * and a value the read did not see is null, so missing and null match each
 * other as before. `$literal` keeps a stored text that starts with `$` from
 * reading as a field path.
 *
 * `writtenFields` are the fields the guarded write sets (#7121). The
 * first-attribution backfill is not one of them: its own `$exists: false`
 * fence guards it, with its own answer.
 */
function legacyReadState({
  stored,
  writtenFields,
}: LegacyReadState): Record<string, unknown> {
  const fields = new Set<string>([
    ...LEGACY_READ_STATE_FIELDS,
    ...writtenFields,
  ]);
  return {
    $expr: {
      $and: [...fields].map((field) => ({
        $eq: [
          { $ifNull: [`$${field}`, null] },
          { $literal: stored[field] ?? null },
        ],
      })),
    },
  };
}

/**
 * The legacy lifecycle path's conversion reads and writes (#6403 Part 9b,
 * PR B). Each method sends exactly the query the service sent on main.
 */
@Injectable()
export class MongoConversionLifecycleAdapter extends ConversionLifecyclePort {
  constructor(
    @InjectModel(Conversion.name)
    private readonly conversions: Model<ConversionDocument>,
  ) {
    super();
  }

  /**
   * A hydrated document leaves as `toObject()` with only the fields its
   * schema declares: a stored field the schema does not declare stays in the
   * document's data but was never readable through it. A stand-in model
   * that answers plain rows passes them through.
   */
  private castRow(document: unknown): LegacyConversionRow | null {
    if (!document) return null;
    const candidate = document as { toObject?: () => LegacyConversionRow };
    if (typeof candidate.toObject !== 'function') {
      return document as LegacyConversionRow;
    }
    const schema = this.conversions.schema;
    return Object.fromEntries(
      Object.entries(candidate.toObject()).filter(
        ([field]) => schema.pathType(field) !== 'adhocOrUndefined',
      ),
    );
  }

  async findLegacyConversion(
    key: LegacyConversionKey,
  ): Promise<LegacyConversionRow | null> {
    return this.castRow(await this.conversions.findOne(key));
  }

  async findLegacyConversionAsStored(
    key: LegacyConversionKey,
  ): Promise<{ stored: LegacyConversionRow; row: LegacyConversionRow } | null> {
    const stored = (await this.conversions.findOne(key, null, {
      lean: true,
    })) as unknown as LegacyConversionRow | null;
    if (!stored) return null;
    return {
      stored,
      row: this.castRow(this.conversions.hydrate(stored))!,
    };
  }

  async legacyConversionMatchesGuard(
    key: LegacyConversionKey,
    onlyIfStoredMatches: Record<string, unknown>,
  ): Promise<boolean> {
    return Boolean(
      await this.conversions.findOne(
        { ...key, $and: [onlyIfStoredMatches] },
        { _id: 1 },
      ),
    );
  }

  async legacyConversionStillAsRead(
    key: LegacyConversionKey,
    readState: LegacyReadState,
  ): Promise<boolean> {
    return Boolean(
      await this.conversions.findOne(
        { ...key, $and: [legacyReadState(readState)] },
        { _id: 1 },
      ),
    );
  }

  /**
   * #6358 Part 2 (A1): an answer that does not say whether the upsert
   * inserted is uncertain storage state, not permission to go on with a
   * money write.
   */
  async insertLegacyConversionIfAbsent(
    key: LegacyConversionKey,
    fields: LegacyConversionRow,
  ): Promise<boolean> {
    const now = new Date();
    const result = await this.conversions.findOneAndUpdate(
      key,
      { $setOnInsert: { ...fields, createdAt: now, updatedAt: now } },
      { upsert: true, includeResultMetadata: true, timestamps: false },
    );
    const updatedExisting = result?.lastErrorObject?.updatedExisting;
    if (typeof updatedExisting !== 'boolean') {
      throw new Error('Conversion first write could not be verified.');
    }
    return !updatedExisting;
  }

  async upsertFirstLegacyConversion(
    key: LegacyConversionKey,
    immutable: LegacyConversionRow,
    mutable: LegacyConversionRow,
  ): Promise<void> {
    await this.conversions.findOneAndUpdate(
      firstWriteFilter(key, immutable),
      {
        $set: mutable,
        ...(Object.keys(immutable).length > 0
          ? { $setOnInsert: immutable }
          : {}),
      },
      { upsert: true, returnDocument: 'after' },
    );
  }

  async retryFirstLegacyConversion(
    key: LegacyConversionKey,
    immutable: LegacyConversionRow,
    mutable: LegacyConversionRow,
  ): Promise<boolean> {
    return Boolean(
      await this.conversions.findOneAndUpdate(
        firstWriteFilter(key, immutable),
        { $set: mutable },
        { upsert: false, returnDocument: 'after' },
      ),
    );
  }

  async updateLegacyConversion(
    key: LegacyConversionKey,
    set: LegacyConversionRow,
    { absentFields, onlyIfStoredMatches, readState }: LegacyUpdateConditions,
  ): Promise<boolean> {
    const writeConditions = [
      ...absentFields.map((field) => ({ [field]: { $exists: false } })),
      ...(onlyIfStoredMatches ? [onlyIfStoredMatches] : []),
      ...(readState ? [legacyReadState(readState)] : []),
    ];
    return Boolean(
      await this.conversions.findOneAndUpdate(
        {
          ...key,
          ...(writeConditions.length > 0 ? { $and: writeConditions } : {}),
        },
        { $set: set },
        { upsert: false, returnDocument: 'after' },
      ),
    );
  }
}

/** The key plus each immutable field by equality, in the bundle's order. */
function firstWriteFilter(
  key: LegacyConversionKey,
  immutable: LegacyConversionRow,
): Record<string, unknown> {
  return {
    ...key,
    $and: Object.entries(immutable).map(([field, value]) => ({
      [field]: value,
    })),
  };
}

export const CONVERSION_LIFECYCLE_PORT_PROVIDER: Provider = {
  provide: ConversionLifecyclePort,
  useClass: MongoConversionLifecycleAdapter,
};
