import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import type { AdminActor } from 'src/admin/activity/admin-activity.actor';
import {
  HQ_ACCESS,
  type AdminGeoAccess,
} from 'src/admin/scope/admin-geo-scope';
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
import type { EffectSource } from 'src/test-support/recorded-response';
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { PostgresProductAccessAdapter } from './product-access.postgres.adapter';
import { ProductAccessService } from './product-access.service';

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const RECORDING_DIR = path.join(
  __dirname,
  '../test-support/recorded/product-access-services',
);

const TH = '507f1f77bcf86cd799439011';
const VN = '507f1f77bcf86cd799439012';
const LEGACY = '507f1f77bcf86cd799439013';
const GONE = '507f1f77bcf86cd799439099';
const ALLOW = '507f1f77bcf86cd799439014';

const ACTOR: AdminActor = { id: 'admin-1', label: 'Admin One' };
const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};
const NONE: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: [] },
  countrySet: [],
};

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}

function loggerLog(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'log')
        .mockImplementation(() => undefined);
    },
    end() {
      const lines = (spy?.mock.calls ?? []).map((call) =>
        call.map((part) => String(part)),
      );
      spy?.mockRestore();
      spy = undefined;
      return lines;
    },
  };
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

type AccessRow = {
  id: string;
  product: string;
  mode: string;
  updated_by: string;
  created_at: Date | null;
  updated_at: Date | null;
};

type GrantRow = {
  id: string;
  product: string;
  user_id: string;
  granted_by: string;
  created_at: Date | null;
  updated_at: Date | null;
};

function mapAccessRow(row: AccessRow): Record<string, unknown> {
  return {
    product: row.product,
    mode: row.mode,
    updated_by: row.updated_by,
    ...(row.created_at
      ? { createdAt: { $date: row.created_at.toISOString() } }
      : {}),
    ...(row.updated_at
      ? { updatedAt: { $date: row.updated_at.toISOString() } }
      : {}),
  };
}

function mapGrantRow(row: GrantRow): Record<string, unknown> {
  return {
    product: row.product,
    user_id: { $oid: row.user_id },
    granted_by: row.granted_by,
    ...(row.created_at
      ? { createdAt: { $date: row.created_at.toISOString() } }
      : {}),
    ...(row.updated_at
      ? { updatedAt: { $date: row.updated_at.toISOString() } }
      : {}),
  };
}

function diffRows<T extends { id: string }>(
  before: T[],
  after: T[],
  mapRow: (row: T) => Record<string, unknown>,
) {
  const beforeMap = new Map(before.map((r) => [r.id, mapRow(r)]));
  const afterMap = new Map(after.map((r) => [r.id, mapRow(r)]));
  const changes: Array<{ op: string; row: Record<string, unknown> }> = [];

  for (const [id, row] of afterMap) {
    const prev = beforeMap.get(id);
    if (!prev) {
      changes.push({ op: 'inserted', row });
    } else if (JSON.stringify(prev) !== JSON.stringify(row)) {
      changes.push({ op: 'updated', row });
    }
  }
  for (const [id, row] of beforeMap) {
    if (!afterMap.has(id)) {
      changes.push({ op: 'deleted', row: { _id: { $oid: id }, ...row } });
    }
  }
  return changes;
}

(skipReason ? describe.skip : describe)(
  'product access service, recorded parity (Postgres)',
  () => {
    jest.setTimeout(120_000);
    let pg: TestPostgres;
    let pool: Pool;
    let schema = '';
    const seenFiles = new Set<string>();

    function faultPool(
      downTables: Array<'product_access' | 'product_access_grants'>,
    ): PgPoolConnection {
      const checkQuery = async (
        run: (sql: string, params?: unknown[]) => Promise<unknown>,
        sql: string,
        params?: unknown[],
      ) => {
        for (const table of downTables) {
          if (
            sql.includes(`"${schema}"."${table}"`) ||
            sql.includes(`"${schema}".${table}`)
          ) {
            throw new Error('mongo down');
          }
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

    const service = (conn: PgPoolConnection = pool) =>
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
      const logs = loggerLog();
      await warnings.begin();
      await logs.begin();

      const accessBefore = (
        await pool.query<AccessRow>(
          `SELECT id, product, mode, updated_by, created_at, updated_at FROM "${schema}"."product_access" ORDER BY product`,
        )
      ).rows;
      const grantsBefore = (
        await pool.query<GrantRow>(
          `SELECT id, product, user_id, granted_by, created_at, updated_at FROM "${schema}"."product_access_grants" ORDER BY id`,
        )
      ).rows;
      const usersBefore = (
        await pool.query(
          `SELECT id, id_firebase, email, verified_phone_e164, market FROM "${schema}"."users" ORDER BY id`,
        )
      ).rows;

      const out = await fn();

      const warningsOut = await warnings.end();
      const logsOut = await logs.end();

      const accessAfter = (
        await pool.query<AccessRow>(
          `SELECT id, product, mode, updated_by, created_at, updated_at FROM "${schema}"."product_access" ORDER BY product`,
        )
      ).rows;
      const grantsAfter = (
        await pool.query<GrantRow>(
          `SELECT id, product, user_id, granted_by, created_at, updated_at FROM "${schema}"."product_access_grants" ORDER BY id`,
        )
      ).rows;
      const usersAfter = (
        await pool.query(
          `SELECT id, id_firebase, email, verified_phone_e164, market FROM "${schema}"."users" ORDER BY id`,
        )
      ).rows;

      const recorded = JSON.parse(
        readFileSync(path.join(RECORDING_DIR, `${name}.json`), 'utf8'),
      ) as {
        call: unknown;
        output: unknown;
        effects: {
          warnings: unknown[];
          logs: unknown[];
          access: unknown[];
          grants: unknown[];
          users: unknown[];
        };
      };

      const normalizedOut =
        out === undefined
          ? { $undefined: true }
          : JSON.parse(JSON.stringify(out));
      expect(call).toEqual(recorded.call);
      expect(normalizedOut).toEqual(recorded.output);
      expect(warningsOut).toEqual(recorded.effects.warnings);
      expect(logsOut).toEqual(recorded.effects.logs);
      expect(diffRows(accessBefore, accessAfter, mapAccessRow)).toEqual(
        recorded.effects.access,
      );
      expect(diffRows(grantsBefore, grantsAfter, mapGrantRow)).toEqual(
        recorded.effects.grants,
      );
      expect(usersAfter).toEqual(usersBefore);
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
      schema = await pg.createSchema('productaccesssvc');
      pool = pg.newPool(4);
      await applyAllMigrations(pool, schema);
    });

    afterAll(async () => {
      delete process.env.SPEND_ALLOWLIST_USER_IDS;
      delete process.env.COMPARE_ENABLED;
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
      delete process.env.SPEND_ALLOWLIST_USER_IDS;
      delete process.env.COMPARE_ENABLED;
      await pool.query(
        `TRUNCATE "${schema}".product_access, "${schema}".product_access_grants, "${schema}".users RESTART IDENTITY CASCADE`,
      );
    });

    async function seedUser(
      id: string,
      fields: {
        email?: string;
        verified_phone_e164?: string;
        market?: string;
      } = {},
    ) {
      await pool.query(
        `INSERT INTO "${schema}"."users" (id, id_firebase, email, verified_phone_e164, market)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          id,
          `fb-${id}`,
          fields.email ?? null,
          fields.verified_phone_e164 ?? null,
          fields.market ?? null,
        ],
      );
    }

    async function seedAccess(product: string, mode: string, id: string) {
      await pool.query(
        `INSERT INTO "${schema}"."product_access" (id, product, mode, updated_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, product, mode, 'seed', RECORDED_AT, RECORDED_AT],
      );
    }

    async function seedGrant(
      id: string,
      product: string,
      userId: string,
      at: Date,
    ) {
      await pool.query(
        `INSERT INTO "${schema}"."product_access_grants" (id, product, user_id, granted_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [id, product, userId, 'admin-seed', at, at],
      );
    }

    async function seedMembers() {
      await seedUser(TH, {
        email: 'th@example.com',
        verified_phone_e164: '+66812345678',
        market: 'TH',
      });
      await seedUser(VN, { email: 'vn@example.com', market: 'VN' });
      await seedUser(LEGACY, { email: 'legacy@example.com' });
    }

    async function seedCatalog() {
      await seedAccess('spend', 'allowlist', '64b0000000000000000000b1');
      await seedAccess('compare', 'allowlist', '64b0000000000000000000b2');
      await seedMembers();
      await seedGrant(
        '64b0000000000000000000a1',
        'spend',
        TH,
        new Date('2026-11-01T00:00:00.000Z'),
      );
      await seedGrant(
        '64b0000000000000000000a2',
        'spend',
        LEGACY,
        new Date('2026-11-02T00:00:00.000Z'),
      );
      await seedGrant(
        '64b0000000000000000000a3',
        'spend',
        VN,
        new Date('2026-11-03T00:00:00.000Z'),
      );
      await seedGrant(
        '64b0000000000000000000a4',
        'spend',
        GONE,
        new Date('2026-11-04T00:00:00.000Z'),
      );
      await seedGrant(
        '64b0000000000000000000a5',
        'compare',
        TH,
        new Date('2026-11-01T00:00:00.000Z'),
      );
      await seedGrant(
        '64b0000000000000000000a6',
        'compare',
        VN,
        new Date('2026-11-02T00:00:00.000Z'),
      );
    }

    it('01 seeds Compare Off and Spend Off when nothing is stored', () =>
      replay('01-ensure-defaults-empty', { method: 'ensureDefaults' }, () =>
        service().ensureDefaults(),
      ));

    it('02 leaves an existing Spend mode in place', () =>
      replay(
        '02-ensure-defaults-keeps-spend',
        { method: 'ensureDefaults', spend: 'everyone' },
        () => service().ensureDefaults(),
        async () => {
          await seedAccess('spend', 'everyone', '64b0000000000000000000b1');
        },
      ));

    it('03 migrates a Spend allowlist from the environment', () => {
      process.env.SPEND_ALLOWLIST_USER_IDS = ALLOW;
      return replay(
        '03-ensure-defaults-allowlist',
        { method: 'ensureDefaults', allowlist: ALLOW },
        () => service().ensureDefaults(),
      );
    });

    it('04 a failed seed warns and writes nothing further', () =>
      replay(
        '04-ensure-defaults-store-fails',
        { method: 'ensureDefaults', store: 'down' },
        () =>
          service(
            faultPool(['product_access', 'product_access_grants']),
          ).ensureDefaults(),
      ));

    it('05 me denies guests and members when nothing is stored', () =>
      replay('05-me-empty', { method: 'me' }, async () => ({
        member: await service().me(TH),
        guest: await service().me(null),
      })));

    it('06 me follows allowlist and Compare everyone', () =>
      replay(
        '06-me-allowlist-and-everyone',
        { method: 'me', member: TH },
        async () => {
          const live = service();
          return {
            member: await live.me(TH),
            other: await live.me(VN),
            guest: await live.me(null),
          };
        },
        async () => {
          await seedAccess('spend', 'allowlist', '64b0000000000000000000b1');
          await seedAccess('compare', 'everyone', '64b0000000000000000000b2');
          await seedGrant('64b0000000000000000000a1', 'spend', TH, RECORDED_AT);
        },
      ));

    it('07 canUse lets a Compare guest in only when asked', () =>
      replay(
        '07-can-use-guest',
        { method: 'canUse' },
        async () => {
          const live = service();
          return {
            spendGuest: await live.canUse('spend', null, {
              allowGuestWhenEveryone: true,
            }),
            compareGuest: await live.canUse('compare', null, {
              allowGuestWhenEveryone: true,
            }),
            compareGuestDenied: await live.canUse('compare', null),
          };
        },
        async () => {
          await seedAccess('spend', 'everyone', '64b0000000000000000000b1');
          await seedAccess('compare', 'everyone', '64b0000000000000000000b2');
        },
      ));

    it('08 head office counts every grant, and the Compare brake is on', () => {
      process.env.COMPARE_ENABLED = '1';
      return replay(
        '08-admin-view-hq',
        { method: 'getAdminView', access: 'hq' },
        () => service().getAdminView(HQ_ACCESS),
        seedCatalog,
      );
    });

    it('09 a country admin counts members in those countries', () =>
      replay(
        '09-admin-view-th',
        { method: 'getAdminView', access: 'TH' },
        () => service().getAdminView(TH_ACCESS),
        seedCatalog,
      ));

    it('10 an empty assignment counts zero and still reads the modes', () =>
      replay(
        '10-admin-view-empty',
        { method: 'getAdminView', access: 'empty' },
        () => service().getAdminView(NONE),
        seedCatalog,
      ));

    it('11 setMode stores the mode', () =>
      replay(
        '11-set-mode',
        { method: 'setMode', product: 'spend', mode: 'everyone' },
        () => service().setMode('spend', 'everyone', ACTOR),
      ));

    it('12 setMode rejects a mode it does not know', () =>
      replay(
        '12-set-mode-bad',
        { method: 'setMode', product: 'spend', mode: 'sometimes' },
        () => capture(() => service().setMode('spend', 'sometimes', ACTOR)),
      ));

    it('13 setMode rejects an unknown product', () =>
      replay(
        '13-set-mode-unknown-product',
        { method: 'setMode', product: 'wallet' },
        () => capture(() => service().setMode('wallet', 'off', ACTOR)),
      ));

    it('14 setMode throws when the store fails', () =>
      replay(
        '14-set-mode-store-fails',
        { method: 'setMode', store: 'down' },
        () =>
          capture(() =>
            service(faultPool(['product_access'])).setMode(
              'spend',
              'off',
              ACTOR,
            ),
          ),
      ));

    it('15 head office lists the newest grants, with a missing member blank', () =>
      replay(
        '15-list-grants-hq',
        { method: 'listGrants', product: 'spend', access: 'hq' },
        () => service().listGrants('spend', HQ_ACCESS),
        seedCatalog,
      ));

    it('16 a country admin lists only members in those countries', () =>
      replay(
        '16-list-grants-th',
        { method: 'listGrants', product: 'spend', access: 'TH' },
        () => service().listGrants('spend', TH_ACCESS),
        seedCatalog,
      ));

    it('17 a search keeps the grants whose id, email or phone matches', () =>
      replay(
        '17-list-grants-search',
        { method: 'listGrants', product: 'spend', q: '439011' },
        () => service().listGrants('spend', HQ_ACCESS, '439011'),
        seedCatalog,
      ));

    it('18 an empty grant list is an empty answer', () =>
      replay(
        '18-list-grants-empty',
        { method: 'listGrants', product: 'compare' },
        () => service().listGrants('compare', HQ_ACCESS),
      ));

    it('19 listGrants rejects an unknown product', () =>
      replay(
        '19-list-grants-unknown-product',
        { method: 'listGrants', product: 'wallet' },
        () => capture(() => service().listGrants('wallet', HQ_ACCESS)),
      ));

    it('20 listGrants throws when the store fails', () =>
      replay(
        '20-list-grants-store-fails',
        { method: 'listGrants', store: 'down' },
        () =>
          capture(() =>
            service(faultPool(['product_access_grants'])).listGrants(
              'spend',
              HQ_ACCESS,
            ),
          ),
      ));

    it('21 head office adds a grant for a member who exists', () =>
      replay(
        '21-add-grant-hq',
        { method: 'addGrant', product: 'spend', user: TH },
        () => service().addGrant('spend', TH, ACTOR, HQ_ACCESS),
        () => seedUser(TH, { email: 'th@example.com', market: 'TH' }),
      ));

    it('22 addGrant rejects an id that is not an ObjectId', () =>
      replay('22-add-grant-bad-id', { method: 'addGrant', user: 'nope' }, () =>
        capture(() => service().addGrant('spend', 'nope', ACTOR, HQ_ACCESS)),
      ));

    it('23 addGrant answers not found when nobody holds the id', () =>
      replay('23-add-grant-missing', { method: 'addGrant', user: GONE }, () =>
        capture(() => service().addGrant('spend', GONE, ACTOR, HQ_ACCESS)),
      ));

    it('24 a country admin cannot add a member in another country', () =>
      replay(
        '24-add-grant-outside',
        { method: 'addGrant', user: VN, access: 'TH' },
        () => capture(() => service().addGrant('spend', VN, ACTOR, TH_ACCESS)),
        () => seedUser(VN, { email: 'vn@example.com', market: 'VN' }),
      ));

    it('25 addGrant throws when the grant write fails', () =>
      replay(
        '25-add-grant-store-fails',
        { method: 'addGrant', store: 'down' },
        () =>
          capture(() =>
            service(faultPool(['product_access_grants'])).addGrant(
              'spend',
              TH,
              ACTOR,
              HQ_ACCESS,
            ),
          ),
        () => seedUser(TH, { email: 'th@example.com', market: 'TH' }),
      ));

    it('26 head office removes a grant whose member record is gone', () =>
      replay(
        '26-remove-grant-hq-gone',
        { method: 'removeGrant', user: GONE },
        () => service().removeGrant('spend', GONE, HQ_ACCESS),
        () => seedGrant('64b0000000000000000000a4', 'spend', GONE, RECORDED_AT),
      ));

    it('27 a country admin removes a member in those countries', () =>
      replay(
        '27-remove-grant-th',
        { method: 'removeGrant', user: TH, access: 'TH' },
        () => service().removeGrant('spend', TH, TH_ACCESS),
        async () => {
          await seedUser(TH, { email: 'th@example.com', market: 'TH' });
          await seedGrant('64b0000000000000000000a1', 'spend', TH, RECORDED_AT);
        },
      ));

    it('28 a country admin cannot remove a member elsewhere', () =>
      replay(
        '28-remove-grant-outside',
        { method: 'removeGrant', user: VN, access: 'TH' },
        () => capture(() => service().removeGrant('spend', VN, TH_ACCESS)),
        async () => {
          await seedUser(VN, { email: 'vn@example.com', market: 'VN' });
          await seedGrant('64b0000000000000000000a3', 'spend', VN, RECORDED_AT);
        },
      ));

    it('29 removeGrant rejects an id that is not an ObjectId', () =>
      replay(
        '29-remove-grant-bad-id',
        { method: 'removeGrant', user: 'nope' },
        () => capture(() => service().removeGrant('spend', 'nope', HQ_ACCESS)),
      ));

    it('30 purgeForUser removes that member on every product', () =>
      replay(
        '30-purge-for-user',
        { method: 'purgeForUser', user: TH },
        () => service().purgeForUser(new Types.ObjectId(TH)),
        async () => {
          await seedGrant('64b0000000000000000000a1', 'spend', TH, RECORDED_AT);
          await seedGrant(
            '64b0000000000000000000a5',
            'compare',
            TH,
            RECORDED_AT,
          );
          await seedGrant('64b0000000000000000000a3', 'spend', VN, RECORDED_AT);
        },
      ));
  },
);
