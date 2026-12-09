import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { BadRequestException, HttpException } from '@nestjs/common';
import type { Pool } from 'pg';

import { HQ_ACCESS } from 'src/admin/scope/admin-geo-scope';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgConnection } from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';

import { PostgresMarketAvailabilityAdapter } from './market-availability.postgres.adapter';
import { MarketAvailabilityService } from './market-availability.service';

const RECORDED_NOW = new Date('2026-11-15T05:00:00.000Z');
const ACTOR = {
  id: 'recorder-admin',
  label: 'recorder@gogocash.co',
  role: 'superadmin',
};
const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/market-availability-services',
);

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}

(skipReason ? describe.skip : describe)(
  'market availability service calls, recorded parity (Postgres)',
  () => {
    jest.setTimeout(120_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schema = '';
    const appended: unknown[] = [];
    const seenFiles = new Set<string>();

    function faultPool(
      faults: Partial<
        Record<'market_availability' | 'fee_rates', 'down' | 'readonly'>
      >,
    ): PgConnection {
      return {
        query: async (sql: string, params?: unknown[]) => {
          for (const [table, mode] of Object.entries(faults)) {
            if (
              sql.includes(`"${schema}"."${table}"`) ||
              sql.includes(`"${schema}".${table}`)
            ) {
              if (mode === 'down') {
                throw new Error(`store down on ${table}`);
              }
              if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql)) {
                throw new Error(`store readonly on ${table}`);
              }
            }
          }
          return pool.query(sql, params);
        },
      } as unknown as PgConnection;
    }

    async function replay(
      name: string,
      call: unknown,
      fn: () => Promise<unknown>,
    ) {
      seenFiles.add(`${name}.json`);
      appended.length = 0;
      const rawOut = await fn();
      const activityOut = appended.splice(0);
      const recorded = JSON.parse(
        readFileSync(path.join(RECORDING_DIR, `${name}.json`), 'utf8'),
      ) as {
        call: unknown;
        output: unknown;
        effects: { activity: unknown[] };
      };
      const normErr = (v: unknown) => {
        if (
          v &&
          typeof v === 'object' &&
          (v as { ok?: boolean }).ok === false &&
          !('status' in v)
        ) {
          return { ok: false, storeError: true };
        }
        return v;
      };
      expect(JSON.parse(JSON.stringify(call))).toStrictEqual(recorded.call);
      expect(normErr(JSON.parse(JSON.stringify(rawOut)))).toStrictEqual(
        normErr(recorded.output),
      );
      expect(JSON.parse(JSON.stringify(activityOut))).toStrictEqual(
        recorded.effects.activity,
      );
    }

    let service: MarketAvailabilityService;
    let entryDown: MarketAvailabilityService;
    let writeDown: MarketAvailabilityService;
    let feeDown: MarketAvailabilityService;

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_NOW,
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
      pg = await startTestPostgres();
      schema = await pg.createSchema('marketavail');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);

      const activity = {
        append: async (row: unknown) => {
          appended.push(row);
        },
      };
      const countries = stubCountries();
      service = new MarketAvailabilityService(
        new PostgresMarketAvailabilityAdapter(pool, schema),
        activity as never,
        countries as never,
      );
      entryDown = new MarketAvailabilityService(
        new PostgresMarketAvailabilityAdapter(
          faultPool({ market_availability: 'down' }),
          schema,
        ),
        activity as never,
        countries as never,
      );
      writeDown = new MarketAvailabilityService(
        new PostgresMarketAvailabilityAdapter(
          faultPool({ market_availability: 'readonly' }),
          schema,
        ),
        activity as never,
        countries as never,
      );
      feeDown = new MarketAvailabilityService(
        new PostgresMarketAvailabilityAdapter(
          faultPool({ fee_rates: 'down' }),
          schema,
        ),
        activity as never,
        countries as never,
      );
    });

    afterAll(async () => {
      await pool?.end().catch(() => undefined);
      await pg?.stop().catch(() => undefined);
      jest.useRealTimers();
      const missing = existsSync(RECORDING_DIR)
        ? readdirSync(RECORDING_DIR)
            .filter((f) => f.endsWith('.json') && !seenFiles.has(f))
            .sort()
        : [];
      checkEveryStepReplayed(missing, RECORDING_DIR, jestRunFilter());
    });

    it('records availability, the write, and the failures', async () => {
      await replay('01-availability-empty', 'getAvailability', () =>
        caught(() => service.getAvailability()),
      );
      await replay('02-view-empty', 'getView', () =>
        caught(() => service.getView()),
      );
      await replay(
        '03-patch-hold-reason',
        { method: 'applyPatch', market: 'TH', holdReason: 'Recorded hold' },
        () =>
          caught(() =>
            service.applyPatch(
              { market: 'TH', holdReason: 'Recorded hold' },
              ACTOR,
              HQ_ACCESS,
            ),
          ),
      );
      await replay('04-availability-after-write', 'getAvailability', () =>
        caught(() => service.getAvailability()),
      );
      await replay('05-availability-store-down', 'getAvailability', () =>
        caught(() => entryDown.getAvailability()),
      );
      await replay(
        '06-patch-store-down',
        { method: 'applyPatch', market: 'TH', holdReason: 'nope' },
        () =>
          caught(() =>
            writeDown.applyPatch(
              { market: 'TH', holdReason: 'nope' },
              ACTOR,
              HQ_ACCESS,
            ),
          ),
      );
      await replay('07-view-fee-down', 'getView', () =>
        caught(() => feeDown.getView()),
      );
      await replay(
        '08-patch-unknown-country',
        { method: 'applyPatch', market: 'ZZ', launched: true },
        () =>
          caught(() =>
            service.applyPatch(
              { market: 'ZZ', launched: true },
              ACTOR,
              HQ_ACCESS,
            ),
          ),
      );
      await replay(
        '09-patch-home-closed',
        { method: 'applyPatch', market: 'TH', launched: false },
        () =>
          caught(() =>
            service.applyPatch(
              { market: 'TH', launched: false },
              ACTOR,
              HQ_ACCESS,
            ),
          ),
      );
    });
  },
);

function stubCountries() {
  return {
    list: async () => ({
      countries: [
        {
          iso2: 'TH',
          name: 'Thailand',
          timezone: 'Asia/Bangkok',
          locale_ids: [],
          payout_rails: [],
          fee_lane: 'THB',
        },
        {
          iso2: 'VN',
          name: 'Vietnam',
          timezone: 'Asia/Ho_Chi_Minh',
          locale_ids: [],
          payout_rails: [],
          fee_lane: 'USD',
        },
      ],
    }),
    assertRegistered: async (iso2: string) => {
      const code = iso2.trim().toUpperCase();
      if (code !== 'TH' && code !== 'VN') {
        throw new BadRequestException(
          `Unknown country ${code}. Create it in Markets first.`,
        );
      }
      return code;
    },
  };
}

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return thrown(error);
  }
}

function thrown(error: unknown): unknown {
  if (error instanceof HttpException) {
    return {
      ok: false,
      name: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
    };
  }
  return {
    ok: false,
    name: error instanceof Error ? error.name : 'unknown',
    message: error instanceof Error ? error.message : String(error),
  };
}
