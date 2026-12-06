import { Types } from 'mongoose';

import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';

import { isTextMemberId } from './mint-reservation-rows';

/**
 * The raw driver collection `MongoInvolveMintReservationAdapter` sends its
 * commands to, in memory (#6465 Part 7b), so CI runs the port's contract on
 * the real adapter. `involve-mint-reservation.port.contract.mongo.spec.ts`
 * runs the same contract on a real replica set.
 *
 * It answers the four commands the adapter sends, as the driver does, and
 * refuses every other method, option and update operator, so a changed
 * command fails a named contract case here and not only on a real store:
 *
 * - `insertOne(row)` stores the row as given and refuses an `_id` that is
 *   stored already with MongoDB's own duplicate-key code, as the `_id`
 *   index does.
 * - `findOne(filter)` answers the first stored row that matches, or `null`.
 * - `findOneAndUpdate(filter, update, { returnDocument })` changes the
 *   first row that matches and answers it after the update, or before it
 *   when `returnDocument` is `'before'` or left out (the driver's default),
 *   or `null`.
 * - `updateOne(filter, update)` changes the first row that matches and
 *   answers how many matched.
 * - An update takes `$set` and `$unset` only.
 *
 * "First" is the order the rows were stored in, as a collection scan reads
 * them, so a filter that lost its `_id` lands on the neighbour the contract
 * stored first. Values are compared as MongoDB compares them, within one
 * type (`mongoFilterMatches`): an ObjectId matches only an equal ObjectId,
 * never its hex text. An `undefined` in a command is sent as null, as the
 * driver serializes it. Each command reads and writes in one step on a later
 * turn of the event loop, so two commands sent at once both start before
 * either lands, and land one after the other. Every answer is a copy. The
 * order of the keys a `$set` adds is not modelled (MongoDB sorts them); no
 * contract case reads it. A broken collection refuses every command.
 */

type Doc = Record<string, unknown>;

/** A copy that shares nothing and keeps every ObjectId and Date as one. */
function copy<T>(value: T): T {
  if (value instanceof Types.ObjectId) {
    return new Types.ObjectId(value.toHexString()) as T;
  }
  if (value instanceof Date) return new Date(value.getTime()) as T;
  if (Array.isArray(value)) return value.map((item) => copy(item)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copy(item)]),
    ) as T;
  }
  return value;
}

/** A command's value as the driver sends it: `undefined` becomes null. */
function asSent<T>(value: T): T {
  if (value === undefined) return null as T;
  if (
    value === null ||
    typeof value !== 'object' ||
    value instanceof Types.ObjectId ||
    value instanceof Date
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => asSent(item)) as T;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, asSent(item)]),
  ) as T;
}

const refuse = (what: string): never => {
  throw new Error(`the fake mint reservation collection refuses ${what}`);
};

/** The error a refused command carries: a store error that is no duplicate. */
function storeDown(): Error {
  return Object.assign(new Error('the mint reservation store is down'), {
    code: 166,
  });
}

function duplicateKey(id: unknown): Error {
  return Object.assign(
    new Error(
      `E11000 duplicate key error collection: affiliate_mint_reservations index: _id_ dup key: { _id: ${JSON.stringify(id)} }`,
    ),
    { code: 11000, keyPattern: { _id: 1 }, keyValue: { _id: id } },
  );
}

function noOptions(options: unknown, command: string): void {
  if (options !== undefined) refuse(`options on ${command}`);
}

export class FakeMintReservationCollection {
  /** The rows, in the order they were stored. */
  private readonly rows: Doc[] = [];

  constructor(private readonly broken = false) {}

  /** Empties the collection. */
  reset(): void {
    this.rows.length = 0;
  }

  /** Stores rows as given, in this order, outside the adapter. */
  seed(rows: readonly Doc[]): void {
    for (const row of rows) {
      if (this.rows.some((stored) => stored._id === row._id)) {
        throw duplicateKey(row._id);
      }
      this.rows.push(copy(row));
    }
  }

  /** Every stored row, copied, in the order of `_id`. */
  storedById(): Doc[] {
    return this.rows
      .map((row) => copy(row))
      .sort((a, b) => (String(a._id) < String(b._id) ? -1 : 1));
  }

  async insertOne(row: Doc, options?: unknown): Promise<unknown> {
    noOptions(options, 'insertOne');
    const sent = copy(asSent(row));
    return this.command(() => {
      if (this.rows.some((stored) => stored._id === sent._id)) {
        throw duplicateKey(sent._id);
      }
      this.rows.push(sent);
      return { acknowledged: true, insertedId: sent._id };
    });
  }

  async findOne(filter: Doc, options?: unknown): Promise<Doc | null> {
    noOptions(options, 'findOne');
    return this.command(() => {
      const found = this.first(filter);
      return found ? copy(found) : null;
    });
  }

  async findOneAndUpdate(
    filter: Doc,
    update: Doc,
    options?: { returnDocument?: unknown },
  ): Promise<Doc | null> {
    const { returnDocument = 'before', ...rest } = options ?? {};
    if (Object.keys(rest).length > 0) {
      refuse(`findOneAndUpdate options ${Object.keys(rest).join(', ')}`);
    }
    if (returnDocument !== 'before' && returnDocument !== 'after') {
      refuse(`returnDocument ${String(returnDocument)}`);
    }
    return this.command(() => {
      const found = this.first(filter);
      if (!found) return null;
      const before = copy(found);
      applyUpdate(found, update);
      return returnDocument === 'after' ? copy(found) : before;
    });
  }

  async updateOne(
    filter: Doc,
    update: Doc,
    options?: unknown,
  ): Promise<unknown> {
    noOptions(options, 'updateOne');
    return this.command(() => {
      const found = this.first(filter);
      if (found) applyUpdate(found, update);
      const matched = found ? 1 : 0;
      return {
        acknowledged: true,
        matchedCount: matched,
        modifiedCount: matched,
        upsertedCount: 0,
        upsertedId: null,
      };
    });
  }

  /** One command: answered on a later turn, its read and write in one step. */
  private async command<T>(step: () => T): Promise<T> {
    await Promise.resolve();
    if (this.broken) throw storeDown();
    return step();
  }

  private first(filter: Doc): Doc | undefined {
    const sent = asSent(filter);
    return this.rows.find((row) => mongoFilterMatches(row, sent));
  }
}

/** `$set` and `$unset` on one row, in place; any other operator is refused. */
function applyUpdate(row: Doc, update: Doc): void {
  for (const [operator, fields] of Object.entries(update)) {
    if (operator !== '$set' && operator !== '$unset') {
      refuse(`the update operator ${operator}`);
    }
    for (const [field, value] of Object.entries(fields as Doc)) {
      if (field.includes('.') || field.startsWith('$')) {
        refuse(`the update path ${field}`);
      }
      if (operator === '$set') row[field] = copy(asSent(value));
      else delete row[field];
    }
  }
}

/**
 * A contract seed row as the service stores one: the member's id, given as
 * hex, as an ObjectId, or as the text it names when the row says so
 * (`textMemberId`); a null stays null; an `undefined` is left out.
 */
export function storedReservation(row: Doc): Doc {
  return Object.fromEntries(
    Object.entries(row)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [
        key,
        key === 'user_id' && isTextMemberId(value)
          ? value.storedAsText
          : key === 'user_id' && typeof value === 'string'
            ? new Types.ObjectId(value)
            : value,
      ]),
  );
}

/** A stored row as the contract reads it: every ObjectId as its hex. */
export function reservationSeedRow(stored: Doc): Doc {
  return Object.fromEntries(
    Object.entries(stored).map(([key, value]) => [
      key,
      value instanceof Types.ObjectId ? value.toHexString() : value,
    ]),
  );
}
