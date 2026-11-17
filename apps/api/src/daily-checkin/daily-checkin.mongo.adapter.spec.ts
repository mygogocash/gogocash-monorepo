import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { ClientSession, Connection } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import {
  DAILY_CHECKIN_PORT_PROVIDER,
  MongoDailyCheckinAdapter,
} from './daily-checkin.mongo.adapter';
import { DailyCheckinPort, type NewDailyCheckin } from './daily-checkin.port';
import { DailyCheckinFence } from './schemas/daily-checkin-fence.schema';
import { DailyCheckin } from './schemas/daily-checkin.schema';

/**
 * #6602 Part 1: what the adapter sends, call for call, checked in CI with no
 * database. The real-MongoDB contract is
 * `daily-checkin.port.contract.mongo.spec.ts` and stays the authority.
 */

/** The fence model of adapters whose spec never reaches the fence. */
const FENCES = {
  createCollection: async () => undefined,
  createIndexes: async () => undefined,
  deleteMany: async () => ({ deletedCount: 0 }),
} as never;
const MEMBER = { id: 'member' } as never;
const ROW: NewDailyCheckin = {
  user_id: MEMBER,
  day_key: '2026-11-15',
  cycle_id: '2026-11-15',
  cycle_day: 1,
  streak_length: 1,
  points: 5,
  schedule_version: '5-10-15-20-25-35-50',
  point_idempotency_key: 'daily_checkin:member:2026-11-15',
};

const SESSION = {
  withTransaction: async (work: () => Promise<unknown>) => work(),
  endSession: async () => undefined,
} as unknown as ClientSession;

const transactions = () =>
  new MongoTransactionAdapter({
    startSession: async () => SESSION,
  } as unknown as Connection);

/** A query that records each call and answers `rows` on `exec` or when awaited. */
function queryOf(rows: unknown) {
  const query = {
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    session: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn(async () => rows),
    then: (ok: (value: unknown) => unknown) => Promise.resolve(rows).then(ok),
  };
  return query;
}

describe('MongoDailyCheckinAdapter queries', () => {
  it('findRecentForMember: find by member, newest day first, limited, session null outside a run, lean, exec', async () => {
    const query = queryOf([]);
    const model = { find: jest.fn(() => query) };
    const port = new MongoDailyCheckinAdapter(model as never, FENCES);

    await port.findRecentForMember(MEMBER, { limit: 7 });

    expect(model.find).toHaveBeenCalledWith({ user_id: MEMBER });
    expect(query.sort).toHaveBeenCalledWith({ day_key: -1 });
    expect(query.limit).toHaveBeenCalledWith(7);
    expect(query.session).toHaveBeenCalledWith(null);
    expect(query.lean).toHaveBeenCalledTimes(1);
    expect(query.exec).toHaveBeenCalledTimes(1);
  });

  it('findRecentForMember with throughDay adds the $lte bound, and in a run uses the token’s session', async () => {
    const query = queryOf([]);
    const model = { find: jest.fn(() => query) };
    const port = new MongoDailyCheckinAdapter(model as never, FENCES);

    await transactions().run((tx) =>
      port.findRecentForMember(
        MEMBER,
        { limit: 7, throughDay: '2026-11-15' },
        tx,
      ),
    );

    expect(model.find).toHaveBeenCalledWith({
      user_id: MEMBER,
      day_key: { $lte: '2026-11-15' },
    });
    expect(query.session).toHaveBeenCalledWith(SESSION);
  });

  it('findRecentForMember applies the bound for an empty throughDay too, as the claim did before the port', async () => {
    const query = queryOf([]);
    const model = { find: jest.fn(() => query) };
    const port = new MongoDailyCheckinAdapter(model as never, FENCES);

    await port.findRecentForMember(MEMBER, { limit: 7, throughDay: '' });

    expect(model.find).toHaveBeenCalledWith({
      user_id: MEMBER,
      day_key: { $lte: '' },
    });
  });

  it('insert: create([row], { session }) with an array, in the token’s session', async () => {
    const create = jest.fn(async () => [{}]);
    const port = new MongoDailyCheckinAdapter({ create } as never, FENCES);

    await transactions().run((tx) => port.insert(ROW, tx));

    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith([ROW], { session: SESSION });
  });

  it('recordSuccessor: updateOne by _id with $set next_day_key, in the token’s session, exec', async () => {
    const query = queryOf({});
    const model = { updateOne: jest.fn(() => query) };
    const port = new MongoDailyCheckinAdapter(model as never, FENCES);
    const id = { id: 'row' } as never;

    await transactions().run((tx) =>
      port.recordSuccessor(id, '2026-11-16', tx),
    );

    expect(model.updateOne).toHaveBeenCalledWith(
      { _id: id },
      { $set: { next_day_key: '2026-11-16' } },
    );
    expect(query.session).toHaveBeenCalledWith(SESSION);
    expect(query.exec).toHaveBeenCalledTimes(1);
  });

  it('listForMember: find by member, oldest day first, lean, awaited, no session and no limit', async () => {
    const query = queryOf([{ day_key: 'a' }]);
    const model = { find: jest.fn(() => query) };
    const port = new MongoDailyCheckinAdapter(model as never, FENCES);

    await expect(port.listForMember(MEMBER)).resolves.toEqual([
      { day_key: 'a' },
    ]);

    expect(model.find).toHaveBeenCalledWith({ user_id: MEMBER });
    expect(query.sort).toHaveBeenCalledWith({ day_key: 1 });
    expect(query.lean).toHaveBeenCalledTimes(1);
    expect(query.limit).not.toHaveBeenCalled();
    expect(query.session).not.toHaveBeenCalled();
  });

  it('deleteForMember: deleteMany by member, answers deletedCount, and 0 when the server gives none', async () => {
    const deleteMany = jest
      .fn()
      .mockResolvedValueOnce({ deletedCount: 3 })
      .mockResolvedValueOnce({});
    const fenceDeleteMany = jest.fn().mockResolvedValue({ deletedCount: 1 });
    const port = new MongoDailyCheckinAdapter(
      { deleteMany } as never,
      { deleteMany: fenceDeleteMany } as never,
    );

    await expect(port.deleteForMember(MEMBER)).resolves.toBe(3);
    await expect(port.deleteForMember(MEMBER)).resolves.toBe(0);
    expect(deleteMany).toHaveBeenCalledWith({ user_id: MEMBER });
    // The member's fence record goes with their rows, and is not counted.
    expect(fenceDeleteMany).toHaveBeenCalledWith({ user_id: MEMBER });
  });

  it('fenceFirstClaim: an upsert that always changes the record, by member, in the run session (#6610)', async () => {
    const query = {
      session: jest.fn().mockReturnThis(),
      exec: jest.fn(async () => ({})),
    };
    const updateOne = jest.fn(() => query);
    const port = new MongoDailyCheckinAdapter(
      {} as never,
      {
        updateOne,
      } as never,
    );

    await transactions().run((tx) => port.fenceFirstClaim(MEMBER, tx));

    expect(updateOne).toHaveBeenCalledWith(
      { user_id: MEMBER },
      { $inc: { claims: 1 } },
      { upsert: true },
    );
    expect(query.session).toHaveBeenCalledWith(SESSION);
    expect(query.exec).toHaveBeenCalledTimes(1);
  });

  it('fenceFirstClaim: a failure of the store throws as it came, so a transient label survives', async () => {
    const transient = Object.assign(new Error('WriteConflict'), {
      code: 112,
      errorLabels: ['TransientTransactionError'],
    });
    const query = {
      session: jest.fn().mockReturnThis(),
      exec: jest.fn().mockRejectedValue(transient),
    };
    const port = new MongoDailyCheckinAdapter(
      {} as never,
      {
        updateOne: jest.fn(() => query),
      } as never,
    );
    await expect(
      transactions().run((tx) => port.fenceFirstClaim(MEMBER, tx)),
    ).rejects.toBe(transient);
  });

  it('ensureStorage: createCollection, then createIndexes, and a failure of the first stops the second', async () => {
    const order: string[] = [];
    const model = {
      createCollection: jest.fn(async () => {
        order.push('collection');
      }),
      createIndexes: jest.fn(async () => {
        order.push('indexes');
      }),
    };
    await new MongoDailyCheckinAdapter(model as never, FENCES).ensureStorage();
    expect(order).toEqual(['collection', 'indexes']);

    const failing = {
      createCollection: jest.fn().mockRejectedValue(new Error('no server')),
      createIndexes: jest.fn(),
    };
    await expect(
      new MongoDailyCheckinAdapter(failing as never, FENCES).ensureStorage(),
    ).rejects.toThrow('no server');
    expect(failing.createIndexes).not.toHaveBeenCalled();
  });
});

describe('MongoDailyCheckinAdapter duplicate keys', () => {
  const insertRejecting = (error: unknown) => {
    const port = new MongoDailyCheckinAdapter(
      { create: jest.fn().mockRejectedValue(error) } as never,
      FENCES,
    );
    return transactions().run((tx) => port.insert(ROW, tx));
  };

  it.each([[11000], [11001]])(
    'code %p on insert ends the run as DuplicateKeyError, with the store error as its cause',
    async (code) => {
      const error = Object.assign(new Error('E11000 duplicate key error'), {
        code,
      });
      const rejection = insertRejecting(error);
      await expect(rejection).rejects.toBeInstanceOf(DuplicateKeyError);
      await expect(rejection).rejects.toEqual(
        expect.objectContaining({ cause: error }),
      );
    },
  );

  it('rethrows any other failure unchanged, so a transient label survives', async () => {
    const transient = Object.assign(new Error('WriteConflict'), {
      code: 112,
      errorLabels: ['TransientTransactionError'],
    });
    await expect(insertRejecting(transient)).rejects.toBe(transient);
  });
});

describe('DAILY_CHECKIN_PORT_PROVIDER', () => {
  it('gives the check-in port as the MongoDB adapter over the check-in model', async () => {
    const module = await Test.createTestingModule({
      providers: [
        DAILY_CHECKIN_PORT_PROVIDER,
        { provide: getModelToken(DailyCheckin.name), useValue: {} },
        { provide: getModelToken(DailyCheckinFence.name), useValue: {} },
      ],
    }).compile();
    expect(module.get(DailyCheckinPort)).toBeInstanceOf(
      MongoDailyCheckinAdapter,
    );
  });
});
