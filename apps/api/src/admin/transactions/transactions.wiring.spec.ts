import { readFileSync } from 'node:fs';
import path from 'node:path';

import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';

import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import { UserMyCashback } from 'src/user/schemas/user-my-cashback.schema';
import { Conversion } from 'src/withdraw/schemas/conversion.schema';
import { Withdraw } from 'src/withdraw/schemas/withdraw.schema';

import { AdminActivityEvent } from '../activity/schemas/admin-activity-event.schema';
import {
  MongoTransactionsAdapter,
  TRANSACTIONS_PORT_PROVIDER,
} from './transactions.mongo.adapter';
import { TransactionsPort } from './transactions.port';
import { PostgresTransactionsAdapter } from './transactions.postgres.adapter';

/**
 * #6405 Part 2: Nest builds `TransactionsPort` from `TRANSACTIONS_PORT_PROVIDER`
 * with each model under its own `@InjectModel` token. Each token gets a stand-in
 * of its own, so an adapter that injects a model under another's token, or
 * whose kind switch picks the other kind's model, reaches the wrong stand-in
 * and fails here by name.
 */
const HEX = {
  conversion: 'c00000000000000000000001',
  withdrawal: 'd00000000000000000000001',
};
type Name = 'Conversion' | 'Withdraw' | 'UserMyCashback' | 'AdminActivityEvent';

const MODEL_METHODS = new Set([
  'find',
  'countDocuments',
  'findById',
  'findOneAndUpdate',
  'updateOne',
]);

/** A stand-in that logs which model was reached and answers every chain. */
function standIn(name: Name, reached: Array<[Name, string]>) {
  return new Proxy(
    {},
    {
      get: (_target, method) =>
        typeof method !== 'string' || !MODEL_METHODS.has(method)
          ? undefined
          : () => {
              reached.push([name, String(method)]);
              const query: Record<string, unknown> = {
                exec: async () => [],
                cursor: () => ({
                  [Symbol.asyncIterator]: async function* () {},
                }),
                then: (resolve: (value: unknown) => unknown) =>
                  Promise.resolve({ modifiedCount: 1 }).then(resolve),
              };
              for (const step of ['sort', 'limit', 'lean']) {
                query[step] = () => query;
              }
              return query;
            },
    },
  );
}

async function portWired() {
  const reached: Array<[Name, string]> = [];
  const module = await Test.createTestingModule({
    providers: [
      TRANSACTIONS_PORT_PROVIDER,
      {
        provide: getModelToken(Conversion.name),
        useValue: standIn('Conversion', reached),
      },
      {
        provide: getModelToken(Withdraw.name),
        useValue: standIn('Withdraw', reached),
      },
      {
        provide: getModelToken(UserMyCashback.name),
        useValue: standIn('UserMyCashback', reached),
      },
      {
        provide: getModelToken(AdminActivityEvent.name),
        useValue: standIn('AdminActivityEvent', reached),
      },
    ],
  }).compile();
  return { port: module.get(TransactionsPort), reached };
}

describe('TransactionsPort wiring (#6405 Part 2)', () => {
  it('provides the port as the MongoDB adapter', async () => {
    const { port } = await portWired();
    expect(port).toBeInstanceOf(MongoTransactionsAdapter);
  });

  it('switches to PostgresTransactionsAdapter when DATA_STORE=postgres and fails closed without pool', async () => {
    const savedDataStore = process.env.DATA_STORE;
    const savedPostgresUrl = process.env.POSTGRES_URL;
    try {
      process.env.DATA_STORE = 'postgres';
      process.env.POSTGRES_URL =
        'postgresql://user:pass@localhost:5432/db?sslmode=require';
      const pgModule = await Test.createTestingModule({
        providers: [
          TRANSACTIONS_PORT_PROVIDER,
          { provide: POSTGRES_POOL, useValue: { query: jest.fn() } },
        ],
      }).compile();
      expect(pgModule.get(TransactionsPort)).toBeInstanceOf(
        PostgresTransactionsAdapter,
      );

      await expect(
        Test.createTestingModule({
          providers: [
            TRANSACTIONS_PORT_PROVIDER,
            { provide: POSTGRES_POOL, useValue: null },
          ],
        }).compile(),
      ).rejects.toThrow(POSTGRES_POOL_MISSING_MESSAGE);
    } finally {
      if (savedDataStore === undefined) delete process.env.DATA_STORE;
      else process.env.DATA_STORE = savedDataStore;
      if (savedPostgresUrl === undefined) delete process.env.POSTGRES_URL;
      else process.env.POSTGRES_URL = savedPostgresUrl;
    }
  });

  const cases: Array<[string, (port: TransactionsPort) => unknown, Name]> = [
    ['listConversions', (port) => port.listConversions({}, 1), 'Conversion'],
    ['countConversions', (port) => port.countConversions({}), 'Conversion'],
    ['listWithdrawals', (port) => port.listWithdrawals({}, 1), 'Withdraw'],
    ['countWithdrawals', (port) => port.countWithdrawals({}), 'Withdraw'],
    [
      'findTransaction (conversion)',
      (port) => port.findTransaction('conversion', HEX.conversion),
      'Conversion',
    ],
    [
      'findTransaction (withdrawal)',
      (port) => port.findTransaction('withdrawal', HEX.withdrawal),
      'Withdraw',
    ],
    [
      'findConversionPeople',
      (port) => port.findConversionPeople({}),
      'Conversion',
    ],
    [
      'findWithdrawalPeople',
      (port) => port.findWithdrawalPeople({}),
      'Withdraw',
    ],
    ['probeConversions', (port) => port.probeConversions({}), 'Conversion'],
    ['probeWithdrawals', (port) => port.probeWithdrawals({}), 'Withdraw'],
    [
      'findMyCashbackAccounts',
      (port) => port.findMyCashbackAccounts(['tmn.0812']),
      'UserMyCashback',
    ],
    ...(['conversion', 'withdrawal'] as const).flatMap(
      (kind): Array<[string, (port: TransactionsPort) => unknown, Name]> => {
        const name: Name = kind === 'conversion' ? 'Conversion' : 'Withdraw';
        return [
          [
            `flagIfNotFlagged (${kind})`,
            (port) => port.flagIfNotFlagged(kind, HEX[kind], 'note'),
            name,
          ],
          [
            `writeFlagNote (${kind})`,
            (port) => port.writeFlagNote(kind, HEX[kind], 'note'),
            name,
          ],
          [
            `removeFlag (${kind}, unguarded)`,
            (port) =>
              port.removeFlag(kind, HEX[kind], 'note', {
                refuseSystemFlag: false,
              }),
            name,
          ],
          [
            `removeFlag (${kind}, guarded)`,
            (port) =>
              port.removeFlag(kind, HEX[kind], 'note', {
                refuseSystemFlag: true,
              }),
            name,
          ],
          [
            `findRowMarket (${kind})`,
            (port) => port.findRowMarket(kind, HEX[kind]),
            name,
          ],
        ];
      },
    ),
    [
      'flagEventsWithoutMarket',
      (port) => port.flagEventsWithoutMarket(),
      'AdminActivityEvent',
    ],
    [
      'stampFlagEventMarket',
      (port) => port.stampFlagEventMarket('event-1', 'TH'),
      'AdminActivityEvent',
    ],
  ];

  it.each(cases)(
    '%s reaches only its own model',
    async (_name, call, model) => {
      const { port, reached } = await portWired();
      await call(port);
      expect(reached.map(([name]) => name)).toEqual([model]);
    },
  );

  /**
   * The folder is on the data-access layer's lint list, so a model injected
   * outside the adapter again fails `lint:ci`. Read as the stage-1 audit reads
   * the list (`audit/stage-1-modules.ts`).
   */
  it("lists admin/transactions on the data-access layer's lint list", () => {
    const lint = readFileSync(
      path.join(__dirname, '../../../../../scripts/lint-model-injection.mjs'),
      'utf8',
    );
    const list =
      /MODULES_BEHIND_THE_LAYER\s*=\s*Object\.freeze\(\[([^\]]*)\]/.exec(
        lint,
      )?.[1] ?? '';
    const entries = [
      ...list.replace(/\/\/.*$/gm, '').matchAll(/'([^']+)'/g),
    ].map((match) => match[1]);
    expect(entries).toContain('admin/transactions');
  });
});
