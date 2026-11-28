import { raw, sqltag as sql } from '@prisma/client/runtime/client';
import { Types } from 'mongoose';

import type { PostgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';

import type {
  TrackingTestOrderPlatform,
  TrackingTestOrderResult,
} from './schemas/tracking-test-order.schema';
import {
  type StoredTrackingTestOrder,
  type TrackingTestOrderResultUpdate,
  TrackingTestOrdersPort,
} from './tracking-test-orders.port';

/** A schema name is validated against this before it is written into a statement. */
const SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;

/** 24 hex characters. MongoDB's ObjectId cast accepts either case, then stores lower. */
const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

const PLATFORMS = new Set<string>(['android', 'ios']);
const RESULTS = new Set<string>(['waiting', 'tracked', 'not_tracked']);

/**
 * Instants come back as text. `timestamptz AT TIME ZONE 'UTC'` is a
 * zone-less timestamp; node-pg (under Prisma) would parse that into a Date
 * in the process zone, so the instant would move outside UTC. `to_char`
 * returns the UTC wall time with a Z, and `new Date` reads that as UTC.
 */
const SELECT_LIST = raw(
  `id,
   to_char(tested_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS tested_at,
   platform, app_version, device, shop_name, offer_id, order_number, result,
   conversion_id, note, recorded_by_id, recorded_by_label,
   to_char(result_updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS result_updated_at,
   result_updated_by_id, result_updated_by_label,
   to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at,
   to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated_at`,
);

/** The Prisma client members the adapter uses. */
export type TrackingTestOrdersPrisma = Pick<
  PostgresTransactionClient,
  '$queryRaw'
>;

/** A row as the raw read returns it. Absent optionals are null. Times are UTC text. */
interface RawOrder {
  id: string;
  tested_at: string;
  platform: string;
  app_version: string;
  device: string | null;
  shop_name: string;
  offer_id: number | null;
  order_number: string | null;
  result: string;
  conversion_id: string | null;
  note: string | null;
  recorded_by_id: string;
  recorded_by_label: string;
  result_updated_at: string | null;
  result_updated_by_id: string | null;
  result_updated_by_label: string | null;
  created_at: string | null;
  updated_at: string | null;
}

/**
 * `TrackingTestOrdersPort` on PostgreSQL through Prisma's raw client (#6417
 * Part 4a), from `data-access/postgres/migrations/0010_tracking_test_orders.sql`.
 * It does the same as `MongoTrackingTestOrdersAdapter`: one statement for
 * each call, every value a bound parameter. Today only tests build it: no
 * module provides it.
 *
 * `schema` is the schema to read and write when it is not the connection's
 * default. It is written into each statement as a quoted identifier, after it
 * matches `SCHEMA_NAME` (the one place an identifier is built into SQL here).
 *
 * `@prisma/adapter-pg` 7.10.1 sends a bound `Date` as wall time with no
 * offset, so each instant is bound as ISO text and cast `::timestamptz`.
 * Reads use `to_char(... AT TIME ZONE 'UTC', ...)` so the text is already
 * UTC. A null optional is left out of the row, as MongoDB omits a field it
 * did not store.
 *
 * `list` orders by `tested_at` descending, then `id` descending, and stops
 * at `limit`. No secondary index serves it: the collection has none. `record`
 * inserts one row and returns it. `updateResult` updates the one row with
 * that id and returns it; zero rows is null, and the write has no time
 * predicate, so an equal or earlier `result_updated_at` still wins.
 */
export class PostgresTrackingTestOrdersAdapter extends TrackingTestOrdersPort {
  private readonly table: ReturnType<typeof raw>;

  constructor(
    private readonly prisma: TrackingTestOrdersPrisma,
    schema?: string,
  ) {
    super();
    if (schema !== undefined && !SCHEMA_NAME.test(schema)) {
      throw new Error('a schema name is lowercase letters, digits and _');
    }
    this.table = raw(
      schema ? `"${schema}".tracking_test_orders` : 'tracking_test_orders',
    );
  }

  /** Newest `tested_at` first, then the id descending, at most `limit` rows. */
  async list(limit: number): Promise<StoredTrackingTestOrder[]> {
    const rows = await this.prisma.$queryRaw<RawOrder[]>(
      sql`SELECT ${SELECT_LIST}
          FROM ${this.table}
          ORDER BY tested_at DESC, id DESC
          LIMIT ${limit}`,
    );
    return rows.map(toStored);
  }

  /** One new row. The schema's rules run first, so a refused row is not stored. */
  async record(doc: Record<string, unknown>): Promise<StoredTrackingTestOrder> {
    const input = recordInput(doc);
    const at = new Date().toISOString();
    const rows = await this.prisma.$queryRaw<RawOrder[]>(
      sql`INSERT INTO ${this.table} (
            id, tested_at, platform, app_version, device, shop_name, offer_id,
            order_number, result, conversion_id, note, recorded_by_id,
            recorded_by_label, result_updated_at, result_updated_by_id,
            result_updated_by_label, created_at, updated_at
          ) VALUES (
            ${new Types.ObjectId().toHexString()},
            ${input.testedAt.toISOString()}::timestamptz,
            ${input.platform},
            ${input.appVersion},
            ${input.device},
            ${input.shopName},
            ${input.offerId},
            ${input.orderNumber},
            ${input.result},
            ${input.conversionId},
            ${input.note},
            ${input.recordedById},
            ${input.recordedByLabel},
            ${input.resultUpdatedAt === null ? null : input.resultUpdatedAt.toISOString()}::timestamptz,
            ${input.resultUpdatedById},
            ${input.resultUpdatedByLabel},
            ${at}::timestamptz,
            ${at}::timestamptz
          )
          RETURNING ${SELECT_LIST}`,
    );
    const row = rows[0];
    if (row === undefined) throw new Error('the insert returned no row');
    return toStored(row);
  }

  /**
   * The row with this id, after the result write. An equal or earlier
   * `updatedAt` still replaces the stored result: there is no time fence.
   * Null when no row has the id.
   */
  async updateResult(
    id: string,
    change: TrackingTestOrderResultUpdate,
  ): Promise<StoredTrackingTestOrder | null> {
    const key = orderId(id);
    const input = updateInput(change);
    const at = new Date().toISOString();
    const rows = await this.prisma.$queryRaw<RawOrder[]>(
      sql`UPDATE ${this.table}
          SET result = ${change.result},
              result_updated_at = ${change.updatedAt.toISOString()}::timestamptz,
              result_updated_by_id = ${change.updatedById},
              result_updated_by_label = ${change.updatedByLabel},
              conversion_id = CASE
                WHEN ${input.conversion} = 'set' THEN ${input.conversionValue}
                WHEN ${input.conversion} = 'clear' THEN NULL
                ELSE conversion_id
              END,
              note = CASE
                WHEN ${input.setNote} THEN ${input.note}
                ELSE note
              END,
              updated_at = ${at}::timestamptz
          WHERE id = ${key}
          RETURNING ${SELECT_LIST}`,
    );
    const row = rows[0];
    return row === undefined ? null : toStored(row);
  }
}

function orderId(id: string): string {
  if (!OBJECT_ID_HEX.test(id)) {
    throw new Error(
      `Cast to ObjectId failed for value "${id}" (type string) at path "_id"`,
    );
  }
  return id.toLowerCase();
}

function refuse(field: string, message: string): never {
  throw new Error(`Path \`${field}\` ${message}`);
}

function requireText(value: unknown, field: string, max?: number): string {
  if (typeof value !== 'string' || value.length === 0) {
    refuse(field, 'is required.');
  }
  if (max !== undefined && value.length > max) {
    refuse(field, `is longer than the maximum allowed length (${max}).`);
  }
  return value;
}

function optionalText(
  value: unknown,
  field: string,
  max?: number,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') refuse(field, 'must be a string.');
  if (max !== undefined && value.length > max) {
    refuse(field, `is longer than the maximum allowed length (${max}).`);
  }
  return value;
}

function optionalOffer(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 1) {
    refuse('offer_id', 'is below the minimum allowed value (1).');
  }
  return value;
}

function recordInput(doc: Record<string, unknown>): {
  testedAt: Date;
  platform: string;
  appVersion: string;
  device: string | null;
  shopName: string;
  offerId: number | null;
  orderNumber: string | null;
  result: string;
  conversionId: string | null;
  note: string | null;
  recordedById: string;
  recordedByLabel: string;
  resultUpdatedAt: Date | null;
  resultUpdatedById: string | null;
  resultUpdatedByLabel: string | null;
} {
  const testedAt = doc.tested_at;
  if (!(testedAt instanceof Date) || Number.isNaN(testedAt.getTime())) {
    refuse('tested_at', 'is required.');
  }
  if (typeof doc.platform !== 'string' || !PLATFORMS.has(doc.platform)) {
    refuse('platform', 'is not a valid enum value.');
  }
  const resultRaw = doc.result === undefined ? 'waiting' : doc.result;
  if (typeof resultRaw !== 'string' || !RESULTS.has(resultRaw)) {
    refuse('result', 'is not a valid enum value.');
  }
  return {
    testedAt,
    platform: doc.platform,
    appVersion: requireText(doc.app_version, 'app_version', 32),
    device: optionalText(doc.device, 'device', 80),
    shopName: requireText(doc.shop_name, 'shop_name', 120),
    offerId: optionalOffer(doc.offer_id),
    orderNumber: optionalText(doc.order_number, 'order_number', 64),
    result: resultRaw,
    conversionId: optionalText(doc.conversion_id, 'conversion_id', 16),
    note: optionalText(doc.note, 'note', 500),
    recordedById: requireText(doc.recorded_by_id, 'recorded_by_id'),
    recordedByLabel: requireText(doc.recorded_by_label, 'recorded_by_label'),
    resultUpdatedAt: optionalInstant(doc.result_updated_at),
    resultUpdatedById: optionalText(
      doc.result_updated_by_id,
      'result_updated_by_id',
    ),
    resultUpdatedByLabel: optionalText(
      doc.result_updated_by_label,
      'result_updated_by_label',
    ),
  };
}

function optionalInstant(value: unknown): Date | null {
  if (value === undefined || value === null) return null;
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    refuse('result_updated_at', 'must be a time.');
  }
  return value;
}

function updateInput(change: TrackingTestOrderResultUpdate): {
  conversion: 'set' | 'clear' | 'keep';
  conversionValue: string | null;
  setNote: boolean;
  note: string | null;
} {
  if (!RESULTS.has(change.result)) {
    refuse('result', 'is not a valid enum value.');
  }
  if (
    !(change.updatedAt instanceof Date) ||
    Number.isNaN(change.updatedAt.getTime())
  ) {
    refuse('result_updated_at', 'is required.');
  }
  let conversion: 'set' | 'clear' | 'keep' = 'keep';
  let conversionValue: string | null = null;
  if (change.conversionId === null) {
    conversion = 'clear';
  } else if (
    typeof change.conversionId === 'string' &&
    change.conversionId.length > 0
  ) {
    if (change.conversionId.length > 16) {
      refuse(
        'conversion_id',
        'is longer than the maximum allowed length (16).',
      );
    }
    conversion = 'set';
    conversionValue = change.conversionId;
  }
  let setNote = false;
  let note: string | null = null;
  if (typeof change.note === 'string' && change.note.length > 0) {
    if (change.note.length > 500) {
      refuse('note', 'is longer than the maximum allowed length (500).');
    }
    setNote = true;
    note = change.note;
  }
  return { conversion, conversionValue, setNote, note };
}

function at(value: string | null): Date | undefined {
  if (value === null) return undefined;
  return new Date(value);
}

function toStored(row: RawOrder): StoredTrackingTestOrder {
  const stored: StoredTrackingTestOrder = {
    _id: row.id,
    tested_at: new Date(row.tested_at),
    platform: row.platform as TrackingTestOrderPlatform,
    app_version: row.app_version,
    shop_name: row.shop_name,
    result: row.result as TrackingTestOrderResult,
    recorded_by_id: row.recorded_by_id,
    recorded_by_label: row.recorded_by_label,
  };
  if (row.device !== null) stored.device = row.device;
  if (row.offer_id !== null) stored.offer_id = row.offer_id;
  if (row.order_number !== null) stored.order_number = row.order_number;
  if (row.conversion_id !== null) stored.conversion_id = row.conversion_id;
  if (row.note !== null) stored.note = row.note;
  const resultUpdatedAt = at(row.result_updated_at);
  if (resultUpdatedAt !== undefined) stored.result_updated_at = resultUpdatedAt;
  if (row.result_updated_by_id !== null) {
    stored.result_updated_by_id = row.result_updated_by_id;
  }
  if (row.result_updated_by_label !== null) {
    stored.result_updated_by_label = row.result_updated_by_label;
  }
  const createdAt = at(row.created_at);
  if (createdAt !== undefined) stored.createdAt = createdAt;
  const updatedAt = at(row.updated_at);
  if (updatedAt !== undefined) stored.updatedAt = updatedAt;
  return stored;
}
