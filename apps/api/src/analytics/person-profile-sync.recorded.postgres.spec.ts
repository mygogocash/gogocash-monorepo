import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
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
import type { EffectSource } from 'src/test-support/recorded-response';

import { createPostHogClient } from './create-posthog-client';
import { PostgresPersonProfileSyncAdapter } from './person-profile-sync.postgres.adapter';
import { PersonProfileSyncService } from './person-profile-sync.service';

jest.mock('./create-posthog-client', () => ({
  createPostHogClient: jest.fn(),
}));

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[person-profile-sync recorded postgres spec] skipped: ${skipReason}`,
  );
}

const mockCreatePostHogClient = createPostHogClient as jest.MockedFunction<
  typeof createPostHogClient
>;

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/person-profile-sync',
);

const NOW = new Date('2026-11-30T05:00:00.000Z');
const SINCE = new Date('2026-09-01T05:00:00.000Z');
const DAY = 86_400_000;
const at = (ms: number) => new Date(SINCE.getTime() + ms);

const hex = (kind: number, n: number) =>
  `6466c${kind.toString(16)}${n.toString(16).padStart(18, '0')}`;
const oid = (kind: number, n: number) => new Types.ObjectId(hex(kind, n));
const member = (n: number) => oid(1, n);

const M = {
  consented: member(1),
  legacyAlias: member(2),
  disabled: member(3),
  anonymized: member(4),
  revokedLatest: member(5),
  accountLinkOnly: member(6),
  accountLinkLatest: member(7),
  noUserRow: member(8),
  tieOnTime: member(9),
  noConsent: member(10),
  wrongPurpose: member(11),
  anonymizedNull: member(12),
} as const;

type Row = Record<string, unknown>;

describePostgres('person-profile sync on PostgreSQL 19 (#6424 parity)', () => {
  jest.setTimeout(120_000);

  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let brokenSchema: string;
  const replayed = new Set<string>();

  const identifies: Row[] = [];
  const lifecycle: Row[] = [];

  const posthog: EffectSource = {
    begin() {
      identifies.length = 0;
      lifecycle.length = 0;
    },
    end() {
      const sorted = [...identifies].sort((a, b) =>
        String(a.distinctId) < String(b.distinctId) ? -1 : 1,
      );
      return {
        factory: mockCreatePostHogClient.mock.calls.map(([options]) => ({
          flushAt: (options as { flushAt?: unknown } | undefined)?.flushAt,
        })),
        identify: sorted,
        lifecycle: [...lifecycle],
      };
    },
  };

  const logs = (): EffectSource => {
    const spies: jest.SpyInstance[] = [];
    const lines: string[][] = [];
    return {
      begin() {
        lines.length = 0;
        for (const level of ['log', 'warn', 'error'] as const) {
          spies.push(
            jest
              .spyOn(Logger.prototype, level)
              .mockImplementation((...parts: unknown[]) => {
                lines.push([level, ...parts.map((part) => String(part))]);
              }),
          );
        }
      },
      end() {
        for (const spy of spies.splice(0)) spy.mockRestore();
        return lines.splice(0);
      },
    };
  };

  const logSource = logs();

  const clientStub = () => ({
    identify: jest.fn((message: Row) => {
      identifies.push(JSON.parse(JSON.stringify(message)) as Row);
    }),
    flush: jest.fn(async () => {
      lifecycle.push({ call: 'flush' });
    }),
    shutdown: jest.fn(async (ms: number) => {
      lifecycle.push({ call: 'shutdown', ms });
    }),
  });

  const service = (
    targetSchema = schema,
    erased?: { has(distinctId: string): Promise<boolean> },
  ) =>
    new PersonProfileSyncService(
      new PostgresPersonProfileSyncAdapter(pool, targetSchema),
      erased as never,
    );

  async function replay(
    name: string,
    call: unknown,
    run: () => Promise<unknown>,
    compare: (
      live: {
        call: unknown;
        output: unknown;
        effects: { posthog: unknown; logs: unknown };
      },
      recorded: {
        call: unknown;
        output: unknown;
        effects: Record<string, unknown>;
      },
    ) => void = (live, recorded) => {
      expect(live.call).toStrictEqual(recorded.call);
      expect(live.output).toStrictEqual(recorded.output);
      expect(live.effects.posthog).toStrictEqual(recorded.effects.posthog);
      expect(live.effects.logs).toStrictEqual(recorded.effects.logs);
    },
  ): Promise<void> {
    replayed.add(`${name}.json`);
    posthog.begin();
    logSource.begin();
    const output = await run();
    const liveEffects = {
      posthog: JSON.parse(JSON.stringify(await posthog.end())),
      logs: JSON.parse(JSON.stringify(await logSource.end())),
    };
    const live = {
      call: JSON.parse(JSON.stringify(call)),
      output: JSON.parse(JSON.stringify(output)),
      effects: liveEffects,
    };
    const recorded = JSON.parse(
      readFileSync(path.join(RECORDED_DIR, `${name}.json`), 'utf8'),
    ) as {
      call: unknown;
      output: unknown;
      effects: Record<string, unknown>;
    };
    compare(live, recorded);
  }

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('ppsync');
    brokenSchema = await server.createSchema('ppsyncbroken');
    pool = server.newPool(4);
    await applyAllMigrations(pool, schema);

    await pool.query(`
        CREATE OR REPLACE VIEW "${brokenSchema}".conversions AS
        SELECT
          ''::text COLLATE "C" AS id,
          ''::text COLLATE "C" AS user_id,
          ''::text COLLATE "C" AS user_id_kind,
          NULL::jsonb AS user_id_raw,
          ''::text AS conversion_status,
          NULL::jsonb AS conversion_status_raw,
          NULL::timestamptz AS datetime_conversion,
          ''::text COLLATE "C" AS datetime_conversion_kind,
          NULL::jsonb AS datetime_conversion_raw,
          0::numeric AS payout,
          ''::text COLLATE "C" AS payout_kind,
          NULL::jsonb AS payout_raw,
          '{}'::text[] COLLATE "C" AS stored_null_keys,
          '{}'::text[] COLLATE "C" AS stored_absent_keys
        WHERE (1 / 0) = 0
      `);
    await pool.query(`
        CREATE OR REPLACE VIEW "${brokenSchema}".points AS
        SELECT
          ''::text COLLATE "C" AS id,
          ''::text COLLATE "C" AS user_id,
          ''::text COLLATE "C" AS user_id_kind,
          ''::text COLLATE "C" AS type,
          NULL::jsonb AS type_raw,
          0::double precision AS point,
          ''::text COLLATE "C" AS point_kind,
          NULL::jsonb AS point_raw
        WHERE (1 / 0) = 0
      `);
    await pool.query(`
        CREATE OR REPLACE VIEW "${brokenSchema}".users AS
        SELECT
          ''::text COLLATE "C" AS id,
          false::boolean AS disabled,
          NULL::timestamptz AS anonymized_at,
          NULL::jsonb AS anonymized_at_raw,
          ''::text AS country,
          ''::text COLLATE "C" AS country_kind,
          NULL::jsonb AS country_raw,
          ''::text AS locale,
          ''::text COLLATE "C" AS locale_kind,
          NULL::jsonb AS locale_raw,
          '{}'::text[] COLLATE "C" AS stored_null_keys
        WHERE (1 / 0) = 0
      `);
    await pool.query(`
        CREATE OR REPLACE VIEW "${brokenSchema}".pdpa_consents AS
        SELECT
          ''::text COLLATE "C" AS id,
          ''::text COLLATE "C" AS user_id,
          ''::text COLLATE "C" AS method,
          '[]'::jsonb AS purposes,
          NULL::timestamptz AS created_at,
          NULL::jsonb AS extra
        WHERE (1 / 0) = 0
      `);
  });

  beforeEach(async () => {
    mockCreatePostHogClient.mockReset();
    mockCreatePostHogClient.mockImplementation(() => clientStub() as never);

    await pool.query(`DELETE FROM "${schema}".pdpa_consents`);
    await pool.query(`DELETE FROM "${schema}".points`);
    await pool.query(`DELETE FROM "${schema}".conversions`);
    await pool.query(`DELETE FROM "${schema}".users`);

    const seedConversion = async (
      n: number,
      opts: {
        userId: string;
        userIdKind?: 'objectid' | 'string';
        status?: string;
        dt: Date | string;
        dtKind?: 'date' | 'string';
        payout?: number;
      },
    ) => {
      const dtKind = opts.dtKind ?? 'date';
      const dtTs =
        opts.dt instanceof Date
          ? opts.dt.toISOString()
          : '1970-01-01T00:00:00.000Z';
      const dtRaw = dtKind === 'string' ? JSON.stringify(opts.dt) : null;
      const absentKeys = opts.payout === undefined ? ['payout'] : [];
      const payoutVal = opts.payout ?? 0;
      const payoutKind = opts.payout === undefined ? 'absent' : 'number';
      await pool.query(
        `INSERT INTO "${schema}".conversions (
             id, conversion_id, offer_id, offer_name, merchant_id,
             currency, sale_amount,
             user_id, user_id_kind, conversion_status,
             datetime_conversion, datetime_conversion_kind, datetime_conversion_raw,
             payout, payout_kind, stored_absent_keys
           ) VALUES (
             $1, $2, 1, 'Recorded Offer', 1,
             'THB', 100,
             $3, $4, $5,
             $6::timestamptz, $7, $8::jsonb,
             $9::numeric, $10, $11::text[]
           )`,
        [
          oid(2, n).toHexString(),
          n,
          opts.userId,
          opts.userIdKind ?? 'objectid',
          opts.status ?? 'approved',
          dtTs,
          dtKind,
          dtRaw,
          payoutVal,
          payoutKind,
          absentKeys,
        ],
      );
    };

    await seedConversion(1, {
      userId: hex(1, 1),
      dt: at(10 * DAY),
      payout: 120.5,
    });
    await seedConversion(2, { userId: hex(1, 1), dt: at(80 * DAY) });
    await seedConversion(3, {
      userId: hex(1, 1),
      status: 'paid',
      dt: at(20 * DAY),
      payout: 30,
    });
    await seedConversion(4, { userId: hex(1, 1), dt: SINCE, payout: 1 });
    await seedConversion(5, {
      userId: hex(1, 1),
      status: 'pending',
      dt: at(30 * DAY),
      payout: 999,
    });
    await seedConversion(6, { userId: hex(1, 1), dt: at(-1), payout: 999 });
    await seedConversion(7, {
      userId: hex(1, 1),
      status: 'Approved',
      dt: at(40 * DAY),
      payout: 999,
    });
    await seedConversion(8, {
      userId: hex(1, 1),
      userIdKind: 'string',
      dt: at(40 * DAY),
      payout: 999,
    });
    await seedConversion(9, {
      userId: hex(1, 1),
      dt: '2026-10-01T05:00:00.000Z',
      dtKind: 'string',
      payout: 999,
    });
    await seedConversion(10, {
      userId: hex(1, 2),
      dt: at(85 * DAY),
      payout: 600,
    });
    await seedConversion(11, {
      userId: hex(1, 3),
      dt: at(50 * DAY),
      payout: 10,
    });
    await seedConversion(12, {
      userId: hex(1, 4),
      dt: at(50 * DAY),
      payout: 10,
    });
    await seedConversion(13, {
      userId: hex(1, 5),
      dt: at(50 * DAY),
      payout: 10,
    });
    await seedConversion(14, {
      userId: hex(1, 6),
      dt: at(50 * DAY),
      payout: 10,
    });
    await seedConversion(15, {
      userId: hex(1, 7),
      dt: at(50 * DAY),
      payout: 1500,
    });
    await seedConversion(16, {
      userId: hex(1, 8),
      dt: at(60 * DAY),
      payout: 5000,
    });
    await seedConversion(17, {
      userId: hex(1, 9),
      dt: at(61 * DAY),
      payout: 10,
    });
    await seedConversion(18, {
      userId: hex(1, 10),
      dt: at(61 * DAY),
      payout: 10,
    });
    await seedConversion(19, {
      userId: hex(1, 11),
      dt: at(61 * DAY),
      payout: 10,
    });
    await seedConversion(20, {
      userId: hex(1, 12),
      dt: at(62 * DAY),
      payout: 10,
    });

    const seedPoint = async (
      n: number,
      userId: string,
      type: string,
      point: number,
      userIdKind: 'objectid' | 'string' = 'objectid',
    ) => {
      await pool.query(
        `INSERT INTO "${schema}".points (id, user_id, user_id_kind, type, point, point_kind, action)
           VALUES ($1, $2, $3, $4, $5::double precision, 'number', 'quest')`,
        [oid(4, n).toHexString(), userId, userIdKind, type, point],
      );
    };

    await seedPoint(1, hex(1, 1), 'add', 300);
    await seedPoint(2, hex(1, 1), 'add', 200);
    await seedPoint(3, hex(1, 1), 'deduct', 50);
    await seedPoint(4, hex(1, 1), 'add', 7000, 'string');
    await seedPoint(5, hex(1, 2), 'deduct', 10);
    await seedPoint(6, hex(1, 8), 'add', 25);

    const seedUser = async (
      n: number,
      opts: {
        country?: string;
        locale?: string;
        disabled?: boolean | null;
        anonymizedAt?: Date | null;
        storedNullKeys?: string[];
      },
    ) => {
      await pool.query(
        `INSERT INTO "${schema}".users (
             id, id_firebase, country, country_kind, locale, locale_kind,
             disabled, anonymized_at, stored_null_keys
           ) VALUES (
             $1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::text[]
           )`,
        [
          hex(1, n),
          `__synthetic_pps_${hex(1, n)}`,
          opts.country ?? null,
          opts.country !== undefined ? 'string' : null,
          opts.locale ?? null,
          opts.locale !== undefined ? 'string' : null,
          opts.disabled ?? null,
          opts.anonymizedAt ? opts.anonymizedAt.toISOString() : null,
          opts.storedNullKeys ?? [],
        ],
      );
    };

    await seedUser(1, { country: 'TH', locale: 'th' });
    await seedUser(2, { country: 'VN', locale: 'en' });
    await seedUser(3, { country: 'TH', locale: 'th', disabled: true });
    await seedUser(4, { country: 'TH', anonymizedAt: at(70 * DAY) });
    await seedUser(5, { country: 'TH', locale: 'de' });
    await seedUser(6, { country: 'TH' });
    await seedUser(7, { country: 'MY', disabled: false });
    await seedUser(9, { country: 'TH' });
    await seedUser(10, { country: 'TH' });
    await seedUser(11, { country: 'TH' });
    await seedUser(12, {
      country: 'TH',
      anonymizedAt: null,
      storedNullKeys: ['anonymized_at'],
    });

    const seedConsent = async (
      n: number,
      userId: string,
      createdAt: Date,
      granted: boolean,
      method = 'BANNER',
      purposeCode = 'product_analytics',
    ) => {
      await pool.query(
        `INSERT INTO "${schema}".pdpa_consents (
             id, consent_id, user_id, method, created_at, purposes, extra
           ) VALUES ($1, $2, $3, $4, $5::timestamptz, $6::jsonb, $7::jsonb)`,
        [
          oid(3, n).toHexString(),
          `consent-${oid(3, n).toHexString()}`,
          userId,
          method,
          createdAt.toISOString(),
          JSON.stringify([{ purposeCode, granted }]),
          JSON.stringify({ user_id_kind: 'objectid' }),
        ],
      );
    };

    await seedConsent(1, hex(1, 1), at(1 * DAY), true);
    await seedConsent(
      2,
      hex(1, 2),
      at(1 * DAY),
      true,
      'BANNER',
      'ANALYTICS_TRACKING',
    );
    await seedConsent(3, hex(1, 3), at(1 * DAY), true);
    await seedConsent(4, hex(1, 4), at(1 * DAY), true);
    await seedConsent(5, hex(1, 5), at(1 * DAY), true);
    await seedConsent(6, hex(1, 5), at(2 * DAY), false);
    await seedConsent(7, hex(1, 6), at(1 * DAY), true, 'ACCOUNT_LINK');
    await seedConsent(8, hex(1, 7), at(1 * DAY), true);
    await seedConsent(9, hex(1, 7), at(2 * DAY), false, 'ACCOUNT_LINK');
    await seedConsent(10, hex(1, 8), at(1 * DAY), true);
    await seedConsent(11, hex(1, 9), at(1 * DAY), false);
    await seedConsent(12, hex(1, 9), at(1 * DAY), true);
    await seedConsent(
      13,
      hex(1, 11),
      at(1 * DAY),
      true,
      'BANNER',
      'marketing_analytics',
    );
    await seedConsent(14, hex(1, 12), at(1 * DAY), true);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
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

  it('01-identifies-each-consented-member-once', async () => {
    await replay('01-identifies-each-consented-member-once', { now: NOW }, () =>
      service().runSync(NOW),
    );
  });

  it('02-skips-an-erased-member', async () => {
    const erased = {
      has: async (distinctId: string) => distinctId === String(M.consented),
    };
    await replay(
      '02-skips-an-erased-member',
      { now: NOW, erased: [String(M.consented)] },
      () => service(schema, erased).runSync(NOW),
    );
  });

  it('03-no-posthog-client-sends-no-command', async () => {
    mockCreatePostHogClient.mockImplementation(() => null);
    await replay('03-no-posthog-client-sends-no-command', { now: NOW }, () =>
      service().runSync(NOW),
    );
  });

  it('04-store-failure-fails-the-run-and-shuts-the-client', async () => {
    await replay(
      '04-store-failure-fails-the-run-and-shuts-the-client',
      { now: NOW, store: 'down' },
      async () => {
        const error = await service(brokenSchema)
          .runSync(NOW)
          .then(
            () => null,
            (failure: unknown) => failure,
          );
        return {
          rejected: error !== null,
          kind: (error as { name?: unknown } | null)?.name ?? null,
          code: (error as { code?: unknown } | null)?.code ?? null,
        };
      },
      (live, recorded) => {
        expect(live.call).toStrictEqual(recorded.call);
        expect(live.output).toMatchObject({
          rejected: true,
          code: '22012',
        });
        expect(live.effects.posthog).toStrictEqual(recorded.effects.posthog);
        expect(live.effects.logs).toStrictEqual(recorded.effects.logs);
      },
    );
  });

  it('05-a-run-with-no-time-given-reads-the-clock', async () => {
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
    try {
      await replay(
        '05-a-run-with-no-time-given-reads-the-clock',
        { now: 'clock' },
        () => service().runSync(),
      );
    } finally {
      jest.useRealTimers();
    }
  });
});
