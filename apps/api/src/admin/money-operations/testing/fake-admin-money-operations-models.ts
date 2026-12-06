import mongoose, { type Schema, Types } from 'mongoose';

import {
  MISSION_ORDER_COLLECTION,
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

import type { IndexShape } from '../admin-money-operations.port.contract';
import {
  AdminMoneyOperation,
  AdminMoneyOperationPreview,
  AdminMoneyOperationPreviewSchema,
  AdminMoneyOperationSchema,
} from '../schemas/admin-money-operation.schema';
import { FakeReadModel } from './fake-money-operations-read-models';

/**
 * #6405 Part 3: in-memory stand-ins for the run journal and preview models,
 * for the port contract in CI. They answer only the call shapes
 * `MongoAdminMoneyOperationsAdapter` sends and refuse every other one:
 *
 * - `create(doc)` checks the row against the real schema (required fields,
 *   enums, casts) on an unconnected Mongoose model, as `Model.create` does;
 * - `findOne(filter).lean().exec()`, `updateOne(filter, update).exec()` and
 *   `updateMany(filter, update).exec()`, with filters of plain equality and
 *   `$lt`, and updates of `$set` and `$push`;
 * - `createIndexes()` builds the schema's own indexes. As on a collection
 *   made with `autoIndex: false`, no unique fence holds before it.
 *
 * Values compare within one type, as MongoDB compares them: a string matches
 * only an equal string and a Date only an equal Date. A unique refusal
 * raises MongoDB's own duplicate code, 11000. A broken store rejects every
 * call.
 */
type Row = Record<string, unknown>;

const offline = new mongoose.Mongoose();
offline.set('strictQuery', true);

function clone<T>(value: T): T {
  if (value instanceof Types.ObjectId) {
    return new Types.ObjectId(value.toHexString()) as T;
  }
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) return value.map((item) => clone(item)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, clone(item)]),
    ) as T;
  }
  return value;
}

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Types.ObjectId || b instanceof Types.ObjectId) {
    return (
      a instanceof Types.ObjectId && b instanceof Types.ObjectId && a.equals(b)
    );
  }
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  return a === b;
}

function matches(row: Row, filter: Row): boolean {
  return Object.entries(filter).every(([field, condition]) => {
    if (field.startsWith('$')) {
      throw new Error(`fake store: unsupported filter operator ${field}`);
    }
    const value = row[field];
    if (
      condition !== null &&
      typeof condition === 'object' &&
      !(condition instanceof Date) &&
      !(condition instanceof Types.ObjectId)
    ) {
      const entries = Object.entries(condition as Row);
      if (entries.length !== 1 || entries[0][0] !== '$lt') {
        throw new Error(`fake store: unsupported condition on ${field}`);
      }
      const bound = entries[0][1];
      if (!(bound instanceof Date)) {
        throw new Error(`fake store: $lt takes a Date on ${field}`);
      }
      return value instanceof Date && value.getTime() < bound.getTime();
    }
    return same(value, condition);
  });
}

function duplicateKeyError(collection: string, keys: Row, row: Row): Error {
  const keyValue = Object.fromEntries(
    Object.keys(keys).map((key) => [key, row[key]]),
  );
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: ${collection} dup key: ${JSON.stringify(keyValue)}`,
    ),
    { code: 11000, keyPattern: keys, keyValue },
  );
}

class FakeModel {
  private stored: Row[] = [];
  private built = false;
  private readonly validator: new (doc: Row) => mongoose.Document;

  constructor(
    readonly collectionName: string,
    private readonly schema: Schema,
    modelName: string,
    private readonly broken: boolean,
  ) {
    this.validator = (offline.models[modelName] ??
      offline.model(modelName, schema)) as unknown as new (
      doc: Row,
    ) => mongoose.Document;
  }

  // ---- what the harness reads and writes outside the port ----

  rows(): Row[] {
    return this.stored.map((row) => clone(row));
  }

  seed(rows: readonly Row[]): void {
    for (const row of rows) {
      this.assertUnique(row, null);
      this.stored.push(clone(row));
    }
  }

  clear(): void {
    this.stored = [];
  }

  dropIndexes(): void {
    this.built = false;
  }

  indexShapes(): IndexShape[] {
    if (!this.built) return [];
    return this.schema.indexes().map(([keys, options]) => {
      const shape: IndexShape = {
        keys: keys as Record<string, 1 | -1>,
        unique: options.unique === true,
      };
      if (options.partialFilterExpression) {
        shape.onlyWhere = options.partialFilterExpression as Row;
      }
      if (typeof options.expireAfterSeconds === 'number') {
        shape.forgetAfterSeconds = options.expireAfterSeconds;
      }
      return shape;
    });
  }

  // ---- the model calls the adapter sends ----

  async createIndexes(...extra: unknown[]): Promise<void> {
    this.refuseExtra('createIndexes', extra);
    this.failIfBroken();
    this.built = true;
  }

  async create(doc: Row, ...extra: unknown[]): Promise<Row> {
    this.refuseExtra('create', extra);
    if (Array.isArray(doc)) throw new Error('fake store: create takes one row');
    this.failIfBroken();
    const document = new this.validator(doc);
    await document.validate();
    const now = new Date();
    const row: Row = {
      ...(document.toObject() as Row),
      createdAt: now,
      updatedAt: now,
      __v: 0,
    };
    this.assertUnique(row, null);
    this.stored.push(row);
    return clone(row);
  }

  findOne(filter: Row, ...extra: unknown[]) {
    this.refuseExtra('findOne', extra);
    return {
      lean: (...leanExtra: unknown[]) => {
        this.refuseExtra('lean', leanExtra);
        return {
          exec: async () => {
            this.failIfBroken();
            const found = this.stored.find((row) => matches(row, filter));
            return found ? clone(found) : null;
          },
        };
      },
    };
  }

  updateOne(filter: Row, update: Row, ...extra: unknown[]) {
    this.refuseExtra('updateOne', extra);
    return { exec: async () => this.update(filter, update, false) };
  }

  updateMany(filter: Row, update: Row, ...extra: unknown[]) {
    this.refuseExtra('updateMany', extra);
    return { exec: async () => this.update(filter, update, true) };
  }

  // ---- internals ----

  private update(filter: Row, update: Row, many: boolean) {
    this.failIfBroken();
    const targets = this.stored.filter((row) => matches(row, filter));
    const chosen = many ? targets : targets.slice(0, 1);
    for (const row of chosen) {
      const next = this.applied(row, update);
      this.assertUnique(next, row);
      Object.assign(row, next);
    }
    return {
      acknowledged: true,
      matchedCount: chosen.length,
      modifiedCount: chosen.length,
    };
  }

  private applied(row: Row, update: Row): Row {
    const next: Row = clone(row);
    for (const [operator, fields] of Object.entries(update)) {
      for (const [field, value] of Object.entries(fields as Row)) {
        // Mongoose drops a path its schema does not hold (strict mode).
        if (this.schema.path(field) === undefined) continue;
        if (operator === '$set') {
          next[field] = clone(value);
        } else if (operator === '$push') {
          const list = Array.isArray(next[field])
            ? (next[field] as unknown[])
            : [];
          next[field] = [...list, clone(value)];
        } else {
          throw new Error(`fake store: unsupported update ${operator}`);
        }
      }
    }
    next.updatedAt = new Date();
    return next;
  }

  private assertUnique(row: Row, self: Row | null): void {
    if (!this.built) return;
    for (const [keys, options] of this.schema.indexes()) {
      if (options.unique !== true) continue;
      const partial = options.partialFilterExpression as Row | undefined;
      if (partial && !matches(row, partial)) continue;
      const fields = Object.keys(keys);
      const clash = this.stored.some(
        (other) =>
          other !== self &&
          (!partial || matches(other, partial)) &&
          fields.every((field) => same(other[field], row[field])),
      );
      if (clash) throw duplicateKeyError(this.collectionName, keys, row);
    }
  }

  private failIfBroken(): void {
    if (this.broken) {
      throw new Error(`fake store: ${this.collectionName} is failing`);
    }
  }

  private refuseExtra(call: string, extra: unknown[]): void {
    if (extra.length > 0) {
      throw new Error(`fake store: ${call} takes no further argument`);
    }
  }
}

export class FakeAdminMoneyOperationsStore {
  readonly operationModel: FakeModel;
  readonly previewModel: FakeModel;
  /** #6405 Part 4b: the conversion and missing-order claim reads. */
  readonly conversionModel: FakeReadModel;
  readonly claimModel: FakeReadModel;

  private constructor(broken: boolean) {
    this.operationModel = new FakeModel(
      'admin_money_operations',
      AdminMoneyOperationSchema,
      AdminMoneyOperation.name,
      broken,
    );
    this.previewModel = new FakeModel(
      'admin_money_operation_previews',
      AdminMoneyOperationPreviewSchema,
      AdminMoneyOperationPreview.name,
      broken,
    );
    this.conversionModel = new FakeReadModel(
      'conversions',
      Conversion.name,
      ConversionSchema,
      broken,
    );
    this.claimModel = new FakeReadModel(
      MISSION_ORDER_COLLECTION,
      MissionOrder.name,
      MissionOrderSchema,
      broken,
    );
  }

  static working(): FakeAdminMoneyOperationsStore {
    return new FakeAdminMoneyOperationsStore(false);
  }

  static broken(): FakeAdminMoneyOperationsStore {
    return new FakeAdminMoneyOperationsStore(true);
  }

  /** Empties every collection and keeps the journal's indexes built. */
  async reset(): Promise<void> {
    this.operationModel.clear();
    this.previewModel.clear();
    this.conversionModel.clear();
    this.claimModel.clear();
    await this.operationModel.createIndexes();
    await this.previewModel.createIndexes();
  }
}
