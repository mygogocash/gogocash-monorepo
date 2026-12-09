/**
 * UserService's member identity and account route data (#6399 Parts 7a and
 * 7b-1).
 *
 * The service builds the filter and the update. This port sends them
 * unchanged, and `user-account.port.contract.ts` holds every store to what
 * main's model calls did:
 * - a row is a plain object. A read, and a write without `lean`, answer
 *   main's hydrated row (`Model.hydrate(row).toJSON()`): the stored fields
 *   plus the schema's defaults, ObjectIds and Dates as such, no `id`
 *   virtual. A `lean` write answers the stored row itself;
 * - a filter matches as MongoDB matches it: `null` matches a row that lacks
 *   the field, and an array field matches a value it holds;
 * - a write answers the row from before it unless `returnDocument` is
 *   `'after'`. It stamps `updatedAt`; a plain field beside operators is a
 *   `$set`; `$addToSet` takes `$each`. An upsert's insert also stores the
 *   filter's equality fields, the schema's defaults, `createdAt` and
 *   `__v: 0`;
 * - an `exists` with a hint fails when the store has no index of that name,
 *   rather than scanning;
 * - a duplicate unique key throws `DuplicateKeyError`; a bad id throws
 *   Mongoose's `CastError`; any other store failure throws the store's own
 *   error. A missing row is null.
 */

import type { Types } from 'mongoose';

import type { User } from './schemas/user.schema';

export type UserAccountReadRow = Partial<User> & { _id: Types.ObjectId };

export type UserAccountWriteOptions = {
  upsert?: boolean;
  returnDocument?: 'before' | 'after';
  runValidators?: boolean;
  lean?: boolean;
};

export type UserAccountProjection = Readonly<Record<string, 1>>;

export abstract class UserAccountPort {
  /** All hydrated matches in store order, as plain rows. */
  abstract findMany(
    filter: Record<string, unknown>,
    projection?: UserAccountProjection,
  ): Promise<UserAccountReadRow[]>;

  /** All projected matches as stored, including legacy field types. */
  abstract findManyLean(
    filter: Record<string, unknown>,
    projection: UserAccountProjection,
  ): Promise<Record<string, unknown>[]>;

  /** The projected account as stored, or null when absent. */
  abstract findByIdLean(
    id: unknown,
    projection: UserAccountProjection,
  ): Promise<Record<string, unknown> | null>;

  /** Update the first match, preserving store errors and ignoring a miss. */
  abstract updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { strict: false },
  ): Promise<void>;

  /** Update all matches, preserving store errors and ignoring a miss. */
  abstract updateMany(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<void>;

  /** `findOne(filter)`, unprojected. */
  abstract findOne(
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null>;

  /** `findById(id)`, unprojected. */
  abstract findById(id: unknown): Promise<Record<string, unknown> | null>;

  /** Read only the selected stored fields, including _id, without defaults. */
  abstract findByIdSelect(
    id: unknown,
    fields: string,
  ): Promise<Record<string, unknown> | null>;

  /** Read an inclusive projection of the stored row by id, without defaults. */
  abstract findByIdProject(
    id: unknown,
    projection: UserAccountProjection,
  ): Promise<Record<string, unknown> | null>;

  /** Read the first match's selected stored fields, without defaults. */
  abstract findOneSelect(
    filter: Record<string, unknown>,
    fields: string,
  ): Promise<Record<string, unknown> | null>;

  /** A page in store order with the projected paths' hydrated defaults. */
  abstract findPage(
    filter: Record<string, unknown>,
    projection: UserAccountProjection,
    skip: number,
    limit: number,
  ): Promise<Record<string, unknown>[]>;

  /** Count every match, independently of the page size. */
  abstract countAll(filter: Record<string, unknown>): Promise<number>;

  /** The first hydrated row in store order, or an empty list. */
  abstract findFirst(
    filter: Record<string, unknown>,
  ): Promise<Record<string, unknown>[]>;

  /** `countDocuments(filter, { limit })`. */
  abstract count(
    filter: Record<string, unknown>,
    limit: number,
  ): Promise<number>;

  /**
   * `exists(filter)`, then `.hint(hint)` when a hint is given.
   * True when a row matches.
   */
  abstract exists(
    filter: Record<string, unknown>,
    hint?: string,
  ): Promise<boolean>;

  /** `findByIdAndUpdate(id, update, options)`. */
  abstract modifyById(
    id: unknown,
    update: Record<string, unknown>,
    options: UserAccountWriteOptions,
  ): Promise<Record<string, unknown> | null>;

  /** `findOneAndUpdate(filter, update, options)`. */
  abstract modifyOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options: UserAccountWriteOptions,
  ): Promise<Record<string, unknown> | null>;

  /** Clear undeliverable mail marks matching `addresses` and `fingerprint`. */
  abstract clearMemberAddressUndeliverable(input: {
    addresses: readonly string[];
    fingerprint: string;
    clearedAt: Date;
  }): Promise<number>;
}
