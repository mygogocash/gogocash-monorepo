import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { Pool } from 'pg';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
import { PostgresAppChromeAdapter } from 'src/app-chrome/app-chrome.postgres.adapter';
import { AppChromeService } from 'src/app-chrome/app-chrome.service';
import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import type { PgPoolConnection } from 'src/data-access/postgres/pg-sql';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import {
  checkEveryStepReplayed,
  jestRunFilter,
} from 'src/test-support/recorded-boot';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { ProductAccessSummaryService } from './product-access-summary.service';
import { PostgresProductAccessAdapter } from './product-access.postgres.adapter';
import { ProductAccessService } from './product-access.service';

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/product-access-member-reads',
);

const TH = '507f1f77bcf86cd799439011';

const ACTOR: AdminActor = { id: 'admin-1', label: 'Admin One' };
const countryAccess = (codes: string[]): AdminGeoAccess => ({
  scope: { kind: 'country', countryCodes: codes },
  countrySet: codes,
});
const TH_AND_VN = countryAccess(['TH', 'VN']);
const GULF: AdminGeoAccess = {
  scope: { kind: 'region', regionIds: ['gulf'] },
  countrySet: ['TH', 'KH'],
};
const NONE = countryAccess([]);

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}

async function capture(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { result: await run() };
  } catch (error) {
    const http = error as {
      getStatus?: () => number;
      getResponse?: () => unknown;
    };
    return {
      threw: error instanceof Error ? error.name : 'unknown',
      message: error instanceof Error ? error.message : String(error),
      status: http.getStatus?.() ?? null,
      response: http.getResponse?.() ?? null,
    };
  }
}

(skipReason ? describe.skip : describe)(
  'product access member reads, recorded parity (Postgres)',
  () => {
    jest.setTimeout(120_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schema = '';
    const seenFiles = new Set<string>();

    function throwingUsersPool(): PgPoolConnection {
      const checkQuery = async (
        run: (sql: string, params?: unknown[]) => Promise<unknown>,
        sql: string,
        params?: unknown[],
      ) => {
        if (
          sql.includes(`"${schema}"."users"`) ||
          sql.includes(`"${schema}".users`)
        ) {
          throw new Error('mongo down');
        }
        return run(sql, params);
      };
      return {
        query: (sql: string, params?: unknown[]) =>
          checkQuery((s, p) => pool.query(s, p), sql, params),
        connect: async () => {
          const client = await pool.connect();
          return new Proxy(client, {
            get(target, prop, receiver) {
              if (prop === 'query') {
                return (sql: string, params?: unknown[]) =>
                  checkQuery((s, p) => target.query(s, p), sql, params);
              }
              return Reflect.get(target, prop, receiver);
            },
          });
        },
      } as unknown as PgPoolConnection;
    }

    const REGISTERED = ['LA', 'PH', 'SG', 'TH', 'VN'];
    const countriesStub = {
      list: async () => ({
        countries: REGISTERED.map((code) => ({ code, name: code })),
      }),
    };

    const summaryService = (conn: PgPoolConnection = pool) =>
      new ProductAccessSummaryService(
        new AppChromeService(
          new PostgresAppChromeAdapter(conn, schema),
          {} as never,
          countriesStub as never,
        ),
        new PostgresProductAccessAdapter(conn, schema),
      );

    const accessService = (conn: PgPoolConnection = pool) =>
      new ProductAccessService(new PostgresProductAccessAdapter(conn, schema));

    async function replay(
      name: string,
      call: unknown,
      fn: () => Promise<unknown>,
      seed?: () => Promise<void>,
    ) {
      seenFiles.add(`${name}.json`);
      if (seed) {
        await seed();
      }
      const warnings = loggerWarningLog();
      await warnings.begin();
      const grantsBefore = await pool.query(
        `SELECT user_id, product, granted_by, created_at FROM "${schema}"."product_access_grants" ORDER BY id`,
      );
      const usersBefore = await pool.query(
        `SELECT id, id_firebase, email, market, disabled, country FROM "${schema}"."users" ORDER BY id`,
      );

      const out = await fn();

      const grantsAfter = await pool.query(
        `SELECT user_id, product, granted_by, created_at FROM "${schema}"."product_access_grants" ORDER BY id`,
      );
      const usersAfter = await pool.query(
        `SELECT id, id_firebase, email, market, disabled, country FROM "${schema}"."users" ORDER BY id`,
      );
      const warningsOut = await warnings.end();

      const recorded = JSON.parse(
        readFileSync(path.join(RECORDING_DIR, `${name}.json`), 'utf8'),
      ) as {
        call: unknown;
        output: unknown;
        effects: {
          warnings: unknown[];
          grants: unknown[];
          users: unknown[];
        };
      };

      const normalizedOut = JSON.parse(JSON.stringify(out));
      expect(call).toEqual(recorded.call);
      expect(normalizedOut).toEqual(recorded.output);
      expect(warningsOut).toEqual(recorded.effects.warnings);
      expect(grantsAfter.rows).toEqual(grantsBefore.rows);
      expect(recorded.effects.grants).toEqual([]);
      expect(usersAfter.rows).toEqual(usersBefore.rows);
      expect(recorded.effects.users).toEqual([]);
    }

    beforeAll(async () => {
      jest.useFakeTimers({
        now: RECORDED_AT,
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
      schema = await pg.createSchema('productaccessmr');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);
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

    beforeEach(async () => {
      await pool.query(
        `TRUNCATE "${schema}".product_access, "${schema}".product_access_grants, "${schema}".users, "${schema}".market_app_chrome RESTART IDENTITY CASCADE`,
      );
    });

    async function seedSwitches(
      rows: Array<{ market: string; slot: string; destination: string }>,
    ) {
      for (const row of rows) {
        await pool.query(
          `INSERT INTO "${schema}"."market_app_chrome" (market, slot, destination, updated_at, updated_by)
           VALUES ($1, $2, $3, $4, $5)`,
          [row.market, row.slot, row.destination, RECORDED_AT, 'seed'],
        );
      }
    }

    const on = (market: string, product: 'spend' | 'compare') => ({
      market,
      slot: `feature.${product}`,
      destination: 'live',
    });
    const off = (market: string, product: 'spend' | 'compare') => ({
      market,
      slot: `feature.${product}`,
      destination: 'hidden',
    });

    const SWITCHES = [
      on('TH', 'spend'),
      on('TH', 'compare'),
      on('VN', 'compare'),
      off('PH', 'spend'),
      { market: 'LA', slot: 'feature.spend', destination: 'coming_soon' },
      { market: 'SG', slot: 'feature.golink', destination: 'live' },
    ];

    async function seedMembers() {
      const members: Array<{
        market?: string | null;
        disabled?: boolean | null;
        country?: string | null;
      }> = [
        { market: 'TH', disabled: false },
        {},
        { market: null },
        { market: 'TH', disabled: null },
        { market: 'TH', country: 'VN' },
        { market: 'TH', disabled: true },
        { market: null, disabled: true },
        { market: 'VN' },
        { market: 'VN', country: 'TH' },
        { market: 'VN', disabled: true },
        { market: 'PH' },
        { market: 'LA' },
        { market: 'SG', country: 'TH' },
        { market: 'th' },
        { market: ' TH' },
        { market: '' },
        { market: 'XX' },
      ];
      for (let i = 0; i < members.length; i++) {
        const fields = members[i]!;
        const id = `64d0000000000000000000${String(i).padStart(2, '0')}`;
        await pool.query(
          `INSERT INTO "${schema}"."users" (id, id_firebase, market, disabled, country)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            id,
            `fb-${id}`,
            fields.market === undefined ? null : fields.market,
            fields.disabled ?? false,
            fields.country ?? null,
          ],
        );
      }
    }

    async function seedTargets() {
      await seedSwitches(SWITCHES);
      await seedMembers();
    }

    it('01 head office: per product, the members placed where it is on, in one bounded count', () =>
      replay(
        '01-summary-hq-counts-members-where-each-product-is-on',
        { method: 'summary', access: 'HQ' },
        () => summaryService().summary(HQ_ACCESS, RECORDED_AT),
        seedTargets,
      ));

    it('02 an admin whose countries hold every live country sends the same count', () =>
      replay(
        '02-summary-admin-seeing-every-live-country-sends-the-same-count',
        { method: 'summary', access: 'TH,VN' },
        () => summaryService().summary(TH_AND_VN, RECORDED_AT),
        seedTargets,
      ));

    it('03 a region missing a live country is refused before any member count', () =>
      replay(
        '03-summary-region-missing-a-live-country-sends-no-count',
        { method: 'summary', access: 'region:TH,KH' },
        () => capture(() => summaryService().summary(GULF, RECORDED_AT)),
        seedTargets,
      ));

    it('04 an assignment with no country is refused before any read', () =>
      replay(
        '04-summary-empty-assignment-sends-no-read',
        { method: 'summary', access: 'none' },
        () => capture(() => summaryService().summary(NONE, RECORDED_AT)),
        seedTargets,
      ));

    it('05 with neither product on anywhere, no member count is sent', () =>
      replay(
        '05-summary-nothing-live-sends-no-count',
        { method: 'summary', access: 'HQ', live: 'none' },
        () => summaryService().summary(HQ_ACCESS, RECORDED_AT),
        async () => {
          await seedSwitches([off('TH', 'spend'), off('TH', 'compare')]);
          await seedMembers();
        },
      ));

    it('06 with only VN live, a member with no market is not counted', () =>
      replay(
        '06-summary-vn-only-folds-no-missing-market',
        { method: 'summary', access: 'HQ', live: 'VN' },
        () => summaryService().summary(HQ_ACCESS, RECORDED_AT),
        async () => {
          await seedSwitches([on('VN', 'compare'), off('TH', 'spend')]);
          await seedMembers();
        },
      ));

    it('07 a failed member count throws, never zeros', () =>
      replay(
        '07-summary-member-count-failure-throws',
        { method: 'summary', access: 'HQ', store: 'down' },
        () =>
          capture(() =>
            summaryService(throwingUsersPool()).summary(HQ_ACCESS, RECORDED_AT),
          ),
        seedTargets,
      ));

    it('08 the grants list for an assignment with no country reads no member', () =>
      replay(
        '08-list-grants-empty-assignment-reads-no-member',
        { method: 'listGrants', product: 'spend', access: 'none' },
        () => accessService().listGrants('spend', NONE),
        async () => {
          await pool.query(
            `INSERT INTO "${schema}"."users" (id, id_firebase, email, market) VALUES ($1, $2, $3, $4)`,
            [TH, `fb-${TH}`, 'th@example.com', 'TH'],
          );
          await pool.query(
            `INSERT INTO "${schema}"."product_access_grants" (id, product, user_id, granted_by, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              '64b0000000000000000000a1',
              'spend',
              TH,
              'admin-seed',
              RECORDED_AT,
              RECORDED_AT,
            ],
          );
        },
      ));

    it('09 an add for an assignment with no country reads no member and adds nothing', () =>
      replay(
        '09-add-grant-empty-assignment-reads-no-member',
        { method: 'addGrant', user: TH, access: 'none' },
        () => capture(() => accessService().addGrant('spend', TH, ACTOR, NONE)),
        async () => {
          await pool.query(
            `INSERT INTO "${schema}"."users" (id, id_firebase, market) VALUES ($1, $2, $3)`,
            [TH, `fb-${TH}`, 'TH'],
          );
        },
      ));

    it('10 a remove for an assignment with no country reads no member and removes nothing', () =>
      replay(
        '10-remove-grant-empty-assignment-reads-no-member',
        { method: 'removeGrant', user: TH, access: 'none' },
        () => capture(() => accessService().removeGrant('spend', TH, NONE)),
        async () => {
          await pool.query(
            `INSERT INTO "${schema}"."users" (id, id_firebase, market) VALUES ($1, $2, $3)`,
            [TH, `fb-${TH}`, 'TH'],
          );
          await pool.query(
            `INSERT INTO "${schema}"."product_access_grants" (id, product, user_id, granted_by, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              '64b0000000000000000000a1',
              'spend',
              TH,
              'admin-seed',
              RECORDED_AT,
              RECORDED_AT,
            ],
          );
        },
      ));
  },
);
