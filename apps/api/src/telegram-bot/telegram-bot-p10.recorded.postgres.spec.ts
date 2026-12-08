import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import type { Pool } from 'pg';

import { applyMigrationFile } from 'src/data-access/postgres/apply-migration';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';

import { TelegramBotService } from './telegram-bot.service';
import { PostgresTelegramMemberAdapter } from './telegram-member.postgres.adapter';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[telegram-bot-p10 recorded postgres spec] skipped: ${skipReason}`,
  );
}

const NOW = new Date('2026-12-05T05:00:00.000Z');
const RECORDED_DIR = path.join(
  __dirname,
  '..',
  'test-support',
  'recorded',
  'telegram-bot-p10',
);

function fixtureHex(n: number): string {
  return `639910${n.toString(16).padStart(18, '0')}`;
}

const T_MEMBER = fixtureHex(0x70);
const T_NUMBER_MAIL = fixtureHex(0x71);
const T_OTHER = fixtureHex(0x72);

function ejson(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  if (
    value !== null &&
    typeof value === 'object' &&
    '_bsontype' in value &&
    (value as { _bsontype?: string })._bsontype === 'ObjectId'
  ) {
    return { $oid: String(value) };
  }
  return value;
}

describePostgres(
  'TelegramBotService.loginUser on PostgreSQL 19 (#6424 parity)',
  () => {
    jest.setTimeout(90_000);

    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let brokenSchema: string;
    let service: TelegramBotService;
    let brokenService: TelegramBotService;
    const logs: unknown[] = [];
    const replayed = new Set<string>();

    beforeAll(async () => {
      jest.useFakeTimers({
        now: NOW,
        doNotFake: [
          'hrtime',
          'nextTick',
          'performance',
          'queueMicrotask',
          'setImmediate',
          'clearImmediate',
          'setInterval',
          'clearInterval',
          'setTimeout',
          'clearTimeout',
        ],
      });
      server = await startTestPostgres();
      schema = await server.createSchema('tgbotpg');
      brokenSchema = await server.createSchema('tgbotpgbroken');
      pool = server.newPool(4);
      await applyMigrationFile(pool, '0005_core_users.sql', schema);
      await pool.query(`
        CREATE VIEW "${brokenSchema}".users AS
        SELECT (1 / 0)::text AS id,
               ''::text AS email,
               ''::text AS mobile,
               ''::text AS username,
               ''::text AS address,
               ''::text AS id_firebase,
               ''::text AS country,
               ''::text AS market,
               ''::text AS locale,
               ''::text AS privilege,
               false::boolean AS disabled,
               ''::text AS id_telegram
      `);

      service = new TelegramBotService(
        {} as never,
        new PostgresTelegramMemberAdapter(pool, schema),
        {} as never,
        {} as never,
      );
      brokenService = new TelegramBotService(
        {} as never,
        new PostgresTelegramMemberAdapter(pool, brokenSchema),
        {} as never,
        {} as never,
      );
    });

    beforeEach(async () => {
      jest.setSystemTime(NOW);
      logs.length = 0;
      for (const level of ['log', 'warn', 'error'] as const) {
        jest
          .spyOn(Logger.prototype, level)
          .mockImplementation((message: unknown, ...rest: unknown[]) => {
            logs.push({
              level,
              message: String(message),
              ...(rest.length > 0
                ? {
                    rest: rest.map((value) =>
                      value instanceof Error
                        ? {
                            class: value.constructor?.name ?? 'Error',
                            ...((value as { code?: unknown }).code !== undefined
                              ? { code: (value as { code?: unknown }).code }
                              : {}),
                            message: value.message,
                          }
                        : value,
                    ),
                  }
                : {}),
            });
          });
      }
      await pool.query(`DELETE FROM "${schema}".users`);
      await pool.query(
        `INSERT INTO "${schema}".users (id, id_firebase, username, email, mobile)
         VALUES
           ($1, 'telegram_1001', 'Telegram member', 'tg@example.com', '+66800000201'),
           ($2, 'telegram_1002', NULL, '12345', '+66800000202'),
           ($3, 'telegram_1003', NULL, 'other@example.com', '+66800000203')`,
        [T_MEMBER, T_NUMBER_MAIL, T_OTHER],
      );
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    afterAll(async () => {
      jest.useRealTimers();
      try {
        const files = existsSync(RECORDED_DIR)
          ? readdirSync(RECORDED_DIR)
              .filter((file) => file.endsWith('.json'))
              .sort()
          : [];
        const orphans = files.filter((file) => !replayed.has(file));
        checkEveryStepReplayed(orphans, RECORDED_DIR, jestRunFilter());
      } finally {
        await server?.stop();
      }
    });

    async function snapshotUsers(): Promise<string> {
      const res = await pool.query(
        `SELECT id FROM "${schema}".users ORDER BY id ASC`,
      );
      return JSON.stringify(res.rows);
    }

    async function loginUser(
      identifier: string,
      isEmail: boolean,
      through: TelegramBotService = service,
    ): Promise<unknown> {
      try {
        const user = await through.loginUser(identifier, isEmail);
        return {
          answer: {
            _id: ejson(user._id),
            email: ejson(user.email),
            mobile: ejson(user.mobile),
          },
        };
      } catch (error) {
        const named = error as {
          constructor?: { name?: string };
          code?: unknown;
          message?: unknown;
        };
        return {
          error: {
            class: named?.constructor?.name ?? typeof error,
            ...(named?.code !== undefined ? { code: named.code } : {}),
            message: String(named?.message ?? error),
          },
        };
      }
    }

    async function replay(
      name: string,
      callValue: unknown,
      run: () => Promise<unknown>,
      options: { storeDown?: boolean } = {},
    ): Promise<void> {
      replayed.add(`${name}.json`);
      logs.length = 0;
      const beforeRows = await snapshotUsers();
      const output = await run();
      const afterRows = await snapshotUsers();

      const recorded = JSON.parse(
        readFileSync(path.join(RECORDED_DIR, `${name}.json`), 'utf8'),
      ) as {
        call: unknown;
        output: unknown;
        effects: {
          mongo: { rows: unknown[]; logs: Array<Record<string, unknown>> };
        };
      };

      expect(JSON.parse(JSON.stringify(callValue))).toStrictEqual(
        recorded.call,
      );
      expect(afterRows).toBe(beforeRows);
      expect(recorded.effects.mongo.rows).toEqual([]);

      if (options.storeDown) {
        expect(output).toMatchObject({
          error: { code: '22012' },
        });
        expect(logs).toHaveLength(1);
        expect(logs[0]).toMatchObject({
          level: 'error',
          message: 'Error logging in user:',
        });
      } else {
        expect(JSON.parse(JSON.stringify(output))).toStrictEqual(
          recorded.output,
        );
        expect(JSON.parse(JSON.stringify(logs))).toStrictEqual(
          recorded.effects.mongo.logs,
        );
      }
    }

    it('t1-01-found-by-email', () =>
      replay(
        't1-01-found-by-email',
        { method: 'loginUser', identifier: 'tg@example.com', isEmail: true },
        () => loginUser('tg@example.com', true),
      ));

    it('t1-02-found-by-mobile', () =>
      replay(
        't1-02-found-by-mobile',
        { method: 'loginUser', identifier: '+66800000201', isEmail: false },
        () => loginUser('+66800000201', false),
      ));

    it('t1-03-a-stored-field-is-cast-as-the-schema-says', () =>
      replay(
        't1-03-a-stored-field-is-cast-as-the-schema-says',
        {
          method: 'loginUser',
          identifier: '+66800000202',
          isEmail: false,
          stored: { email: 12345 },
        },
        () => loginUser('+66800000202', false),
      ));

    it('t1-04-the-identifier-matches-exactly', () => {
      const calls: [string, boolean][] = [
        ['TG@example.com', true],
        ['tg@example.co', true],
        [' tg@example.com', true],
        ['t.@example.com', true],
        ['+66800000201', true],
        ['tg@example.com', false],
        ['+6680000020', false],
      ];
      return replay(
        't1-04-the-identifier-matches-exactly',
        {
          method: 'loginUser',
          calls: calls.map(([identifier, isEmail]) => ({
            identifier,
            isEmail,
          })),
        },
        async () => {
          const out: unknown[] = [];
          for (const [identifier, isEmail] of calls) {
            out.push(await loginUser(identifier, isEmail));
          }
          return out;
        },
      );
    });

    it('t1-05-no-account-is-refused', () =>
      replay(
        't1-05-no-account-is-refused',
        {
          method: 'loginUser',
          identifier: 'nobody@example.com',
          isEmail: true,
        },
        () => loginUser('nobody@example.com', true),
      ));

    it('t1-06-store-failure-is-thrown', () =>
      replay(
        't1-06-store-failure-is-thrown',
        {
          method: 'loginUser',
          identifier: 'tg@example.com',
          isEmail: true,
          through: 'users_broken',
        },
        () => loginUser('tg@example.com', true, brokenService),
        { storeDown: true },
      ));
  },
);
