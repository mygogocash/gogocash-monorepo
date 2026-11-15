import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import type { ClientSession, Connection } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { pointLedgerKeyFilter } from './point-ledger-idempotency';
import { MongoPointAdapter, POINT_PORT_PROVIDER } from './point.mongo.adapter';
import {
  InvalidPointKeyError,
  PointKeyTakenError,
  PointPort,
  type NewPoint,
} from './point.port';
import { Point } from './schemas/point.schema';

/**
 * #6558 Draft 1: what the adapter sends, and which duplicate it calls "the
 * key is taken", checked in CI with no database. The real-MongoDB contract is
 * `point.port.contract.mongo.spec.ts` and stays the authority.
 */

const ROW: NewPoint = {
  user_id: { id: 'member' } as never,
  conversion_id: 0,
  point: 10,
  type: 'add',
  action: 'daily_checkin',
  idempotency_key: 'daily_checkin:member:2026-11-15',
};

const SESSION = {
  withTransaction: async (work: () => Promise<unknown>) => work(),
  endSession: async () => undefined,
} as unknown as ClientSession;

const transactions = () =>
  new MongoTransactionAdapter({
    startSession: async () => SESSION,
  } as unknown as Connection);

// The server's duplicate message, as the real-MongoDB spec printed it:
// `E11000 duplicate key error collection: <db>.points index: <name> dup key: { ... }`.
const dupMessage = (indexName: string) =>
  `E11000 duplicate key error collection: db.points index: ${indexName} dup key: { idempotency_key: "k" }`;

function serverError(fields: Record<string, unknown>) {
  return Object.assign(new Error('E11000 duplicate key error'), fields);
}

function modelWith(create: jest.Mock) {
  const query = {
    session: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(async () => null),
  };
  return {
    model: { create, findOne: jest.fn(() => query) },
    query,
  };
}

describe('MongoPointAdapter queries', () => {
  it('reads with findOne(pointLedgerKeyFilter(key)), lean, and sets the session only with a token', async () => {
    const { model, query } = modelWith(jest.fn());
    const port = new MongoPointAdapter(model as never);

    await port.findByKey('k1');
    expect(model.findOne).toHaveBeenCalledWith(pointLedgerKeyFilter('k1'));
    expect(query.lean).toHaveBeenCalledTimes(1);
    expect(query.session).not.toHaveBeenCalled();

    await transactions().run((tx) => port.findByKey('k2', tx));
    expect(model.findOne).toHaveBeenLastCalledWith(pointLedgerKeyFilter('k2'));
    expect(query.session).toHaveBeenCalledWith(SESSION);
  });

  it('writes with create([row], { session }): an array, in the token’s session', async () => {
    const create = jest.fn(async (rows: unknown[]) => [
      { toObject: () => ({ _id: 'id-1', ...(rows[0] as object) }) },
    ]);
    const port = new MongoPointAdapter(modelWith(create).model as never);

    const saved = await transactions().run((tx) => port.insert(ROW, tx));

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith([ROW], { session: SESSION });
    expect(saved).toEqual({ _id: 'id-1', ...ROW });
  });
});

describe('MongoPointAdapter keys that are not a non-empty string', () => {
  it.each([[''], [undefined], [null], [7]])(
    'findByKey(%p) throws InvalidPointKeyError and sends no query',
    async (bad) => {
      const { model } = modelWith(jest.fn());
      const port = new MongoPointAdapter(model as never);
      await expect(port.findByKey(bad as never)).rejects.toBeInstanceOf(
        InvalidPointKeyError,
      );
      expect(model.findOne).not.toHaveBeenCalled();
    },
  );

  it.each([[''], [undefined], [null], [7]])(
    'insert with key %p throws InvalidPointKeyError and sends no write',
    async (bad) => {
      const create = jest.fn();
      const port = new MongoPointAdapter(modelWith(create).model as never);
      const rejection = transactions().run((tx) =>
        port.insert({ ...ROW, idempotency_key: bad as never }, tx),
      );
      await expect(rejection).rejects.toBeInstanceOf(InvalidPointKeyError);
      expect(create).not.toHaveBeenCalled();
    },
  );
});

describe('MongoPointAdapter duplicate keys', () => {
  const insertRejecting = (error: unknown) => {
    const port = new MongoPointAdapter(
      modelWith(jest.fn().mockRejectedValue(error)).model as never,
    );
    return transactions().run((tx) => port.insert(ROW, tx));
  };

  it.each([
    [
      'keyPattern on the key field',
      { code: 11000, keyPattern: { idempotency_key: 1 } },
    ],
    [
      'no keyPattern, the message names the key index',
      { code: 11000, message: dupMessage('uniq_point_idempotency_key') },
    ],
    [
      'no keyPattern and no message, only errmsg (a driver WriteError entry) names the key index',
      {
        code: 11000,
        message: undefined,
        errmsg: dupMessage('uniq_point_idempotency_key'),
      },
    ],
    [
      'the older code 11001',
      { code: 11001, keyPattern: { idempotency_key: 1 } },
    ],
  ])(
    '%s is PointKeyTakenError, with the store error as its cause',
    async (_name, fields) => {
      const error = serverError(fields);
      const rejection = insertRejecting(error);
      await expect(rejection).rejects.toBeInstanceOf(PointKeyTakenError);
      await expect(rejection).rejects.toEqual(
        expect.objectContaining({ cause: error }),
      );
    },
  );

  it.each([
    ['keyPattern on _id', { code: 11000, keyPattern: { _id: 1 } }],
    [
      'a compound keyPattern that holds the key field',
      { code: 11000, keyPattern: { idempotency_key: 1, user_id: 1 } },
    ],
    [
      'no keyPattern, the message names another index',
      { code: 11000, message: dupMessage('_id_') },
    ],
    [
      'no keyPattern, the message names an index that only starts with the key index name',
      { code: 11000, message: dupMessage('uniq_point_idempotency_key_v2') },
    ],
    [
      'no keyPattern, only errmsg, naming an index that only starts with the key index name',
      {
        code: 11000,
        message: undefined,
        errmsg: dupMessage('uniq_point_idempotency_key_v2'),
      },
    ],
  ])(
    '%s is not PointKeyTakenError (run still ends it as a DuplicateKeyError)',
    async (_name, fields) => {
      const rejection = insertRejecting(serverError(fields));
      await expect(rejection).rejects.not.toBeInstanceOf(PointKeyTakenError);
      await expect(rejection).rejects.toBeInstanceOf(DuplicateKeyError);
    },
  );

  // No bulk-error case: `create([row])` saves its one row with a plain
  // `save`, so a duplicate comes back as the server error itself (the
  // real-MongoDB spec reads it that way). A `writeErrors` list comes only
  // from `insertMany` or `bulkWrite`, which this adapter does not call, so a
  // hand-made one would prove nothing about the driver.

  it('rethrows any other failure unchanged, so a transient label survives', async () => {
    const transient = serverError({
      code: 112,
      errorLabels: ['TransientTransactionError'],
    });
    const port = new MongoPointAdapter(
      modelWith(jest.fn().mockRejectedValue(transient)).model as never,
    );
    await expect(transactions().run((tx) => port.insert(ROW, tx))).rejects.toBe(
      transient,
    );
  });
});

describe('POINT_PORT_PROVIDER', () => {
  it('gives the Point port as the MongoDB adapter over the Point model', async () => {
    const module = await Test.createTestingModule({
      providers: [
        POINT_PORT_PROVIDER,
        { provide: getModelToken(Point.name), useValue: {} },
      ],
    }).compile();
    expect(module.get(PointPort)).toBeInstanceOf(MongoPointAdapter);
  });
});
