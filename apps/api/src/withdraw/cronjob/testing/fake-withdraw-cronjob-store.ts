import { createConnection, mongo, Types, type Collection } from 'mongoose';

import {
  MissionOrder,
  MissionOrderSchema,
} from 'src/offer/schemas/missing-order.schema';
import { mongoFilterMatches } from 'src/test-support/mongo-filter-match';
import {
  Conversion,
  ConversionSchema,
} from 'src/withdraw/schemas/conversion.schema';

type Row = Record<string, unknown>;
type Stage = Record<string, unknown>;

export const BROKEN_CRONJOB_STORE_CODE = 2;

function copy(row: Row): Row {
  return mongo.BSON.deserialize(mongo.BSON.serialize(row));
}

function withId(row: Row): Row {
  return copy({ _id: new Types.ObjectId(), ...row });
}

function refused(): Error {
  return Object.assign(new Error('fixture cronjob store refused'), {
    code: BROKEN_CRONJOB_STORE_CODE,
  });
}

function only(value: Record<string, unknown>, what: string): [string, unknown] {
  const entries = Object.entries(value ?? {});
  if (entries.length !== 1) {
    throw new Error(`stand-in reads one ${what}, got ${JSON.stringify(value)}`);
  }
  return entries[0];
}

const pad = (n: number) => String(n).padStart(2, '0');

/** `$dateToString` in UTC, with the `%Y`, `%m` and `%d` tokens only. */
function dateToString(spec: Row, row: Row): unknown {
  for (const key of Object.keys(spec)) {
    if (key !== 'format' && key !== 'date') {
      throw new Error(`stand-in does not read $dateToString.${key}`);
    }
  }
  const date = evaluate(spec.date, row);
  if (date === null || date === undefined) return null;
  if (!(date instanceof Date)) throw new Error('$dateToString needs a date');
  return String(spec.format).replace(/%([Ymd])/g, (_, token: string) =>
    token === 'Y'
      ? String(date.getUTCFullYear())
      : token === 'm'
        ? pad(date.getUTCMonth() + 1)
        : pad(date.getUTCDate()),
  );
}

/**
 * `$dateFromString` for the ISO dates the claims store (`YYYY-MM-DD`,
 * optionally with a time), read in UTC. A missing or null string answers
 * `onNull`, any other text `onError`.
 */
function dateFromString(spec: Row, row: Row): unknown {
  for (const key of Object.keys(spec)) {
    if (!['dateString', 'onError', 'onNull'].includes(key)) {
      throw new Error(`stand-in does not read $dateFromString.${key}`);
    }
  }
  const text = evaluate(spec.dateString, row);
  if (text === null || text === undefined) {
    if (!('onNull' in spec)) return null;
    return evaluate(spec.onNull, row);
  }
  const iso = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?$/;
  // `Date.parse` reads a time with no offset in local time; MongoDB reads it
  // in UTC, so a missing zone is given one.
  const time =
    typeof text === 'string' && iso.test(text)
      ? Date.parse(
          text.includes('T') && !text.endsWith('Z') ? `${text}Z` : text,
        )
      : NaN;
  if (Number.isNaN(time)) {
    if (!('onError' in spec)) {
      throw new Error(`$dateFromString cannot read ${String(text)}`);
    }
    return evaluate(spec.onError, row);
  }
  return new Date(time);
}

function evaluate(expression: unknown, row: Row): unknown {
  if (typeof expression === 'string' && expression.startsWith('$')) {
    return row[expression.slice(1)];
  }
  if (
    expression === null ||
    typeof expression !== 'object' ||
    expression instanceof Date
  ) {
    return expression;
  }
  const [operator, operand] = only(expression as Row, 'expression');
  switch (operator) {
    case '$dateToString':
      return dateToString(operand as Row, row);
    case '$dateFromString':
      return dateFromString(operand as Row, row);
    case '$ifNull': {
      const [first, fallback] = operand as unknown[];
      const value = evaluate(first, row);
      return value === null || value === undefined
        ? evaluate(fallback, row)
        : value;
    }
    default:
      throw new Error(`stand-in does not evaluate ${operator}`);
  }
}

/**
 * The stages the cohort lookups send: `$match` (the shared
 * `mongoFilterMatches`), `$group` on a key with no accumulator, `$project`
 * of computed fields, and `$sort` on one field. Any other stage throws, so
 * a pipeline that grows one fails loudly instead of being answered wrong.
 */
function runPipeline(input: Row[], pipeline: Stage[]): Row[] {
  let rows = input.map(copy);
  for (const stage of pipeline) {
    const [name, spec] = only(stage, 'stage');
    switch (name) {
      case '$match':
        rows = rows.filter((row) => mongoFilterMatches(row, spec as Row));
        break;
      case '$group': {
        const { _id: key, ...accumulators } = spec as Row;
        if (Object.keys(accumulators).length > 0) {
          throw new Error('stand-in groups without accumulators only');
        }
        const keys = new Map<string, unknown>();
        for (const row of rows) {
          const value = evaluate(key, row) ?? null;
          keys.set(JSON.stringify(value), value);
        }
        rows = [...keys.values()].map((value) => ({ _id: value }));
        break;
      }
      case '$project':
        rows = rows.map((row) => {
          const out: Row = { _id: row._id };
          for (const [field, expression] of Object.entries(spec as Row)) {
            if (expression === 0 || expression === false) {
              throw new Error('stand-in does not exclude fields');
            }
            out[field] =
              expression === 1 || expression === true
                ? row[field]
                : evaluate(expression, row);
          }
          return out;
        });
        break;
      case '$sort': {
        const [field, direction] = only(spec as Row, 'sort key');
        if (direction !== 1 && direction !== -1) {
          throw new Error(`stand-in does not sort by ${String(direction)}`);
        }
        rows = [...rows].sort((a, b) => {
          const left = String(a[field] ?? '');
          const right = String(b[field] ?? '');
          return (left < right ? -1 : left > right ? 1 : 0) * direction;
        });
        break;
      }
      default:
        throw new Error(`stand-in does not run ${name}`);
    }
  }
  return rows;
}

/** An inclusion projection; `_id` comes unless it is excluded. */
function project(row: Row, projection: Row | undefined): Row {
  if (!projection || Object.keys(projection).length === 0) return row;
  const out: Row = {};
  if (projection._id !== 0 && row._id !== undefined) out._id = row._id;
  for (const [field, include] of Object.entries(projection)) {
    if (field === '_id') continue;
    if (include !== 1 && include !== true) {
      throw new Error(`stand-in reads inclusion projections only (${field})`);
    }
    if (row[field] !== undefined) out[field] = row[field];
  }
  return out;
}

/**
 * A collection stand-in under a real Mongoose model: the adapter's queries
 * are built and cast by Mongoose as on MongoDB, and the rows are read here
 * without any cast. It answers `aggregate` and `find`; a broken stand-in
 * refuses both with code 2.
 */
function standIn(collection: Collection, rows: Row[], broken: boolean): void {
  const cursor = (read: () => Row[]) => ({
    toArray: async () => {
      if (broken) throw refused();
      return read();
    },
  });
  jest
    .spyOn(collection, 'aggregate')
    .mockImplementation(((pipeline: Stage[]) =>
      cursor(() => runPipeline(rows, pipeline))) as never);
  jest.spyOn(collection, 'find').mockImplementation(((
    filter: Row,
    options?: { projection?: Row; sort?: unknown },
  ) => {
    if (options?.sort) throw new Error('stand-in serves unsorted reads only');
    return cursor(() =>
      rows
        .filter((row) => mongoFilterMatches(row, filter ?? {}))
        .map((row) => project(copy(row), options?.projection)),
    );
  }) as never);
}

/** The Conversion and MissionOrder models over in-memory collections. */
export function fakeWithdrawCronjobStore(broken = false) {
  const connection = createConnection();
  const conversion = connection.model(Conversion.name, ConversionSchema);
  const missionOrder = connection.model(MissionOrder.name, MissionOrderSchema);
  const conversions: Row[] = [];
  const claims: Row[] = [];
  standIn(conversion.collection, conversions, broken);
  standIn(missionOrder.collection, claims, broken);

  return {
    conversionModel: conversion,
    missionOrderModel: missionOrder,
    close: () => connection.close(),
    async reset() {
      conversions.length = 0;
      claims.length = 0;
    },
    // Each row gets an ObjectId `_id`, as the driver gives one on insert.
    async storeConversions(seed: Row[]) {
      conversions.push(...seed.map(withId));
    },
    async storeClaims(seed: Row[]) {
      claims.push(...seed.map(withId));
    },
  };
}
