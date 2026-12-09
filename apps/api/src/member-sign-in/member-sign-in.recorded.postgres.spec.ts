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
import { loggerWarningLog } from 'src/test-support/recorded-service-call';

import { MemberSignInIndexReporter } from './member-sign-in-index.reporter';
import { PostgresMemberSignInAdapter } from './member-sign-in.postgres.adapter';
import { MemberSignInService } from './member-sign-in.service';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[member-sign-in recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDED_AT = new Date('2026-11-15T05:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const MEMBER_ID = '665f0c0ffee0000000000001';
const OTHER_ID = '665f0c0ffee0000000000002';
const MEMBER = new Types.ObjectId(MEMBER_ID);
const AGENT = 'GoGoCashTest/1.0';
const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/member-sign-in',
);

function loggerErrorLog(): EffectSource {
  let spy: jest.SpyInstance | undefined;
  return {
    begin() {
      spy?.mockRestore();
      spy = jest
        .spyOn(Logger.prototype, 'error')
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

function throughEdge(ip: string, headers: Record<string, string> = {}) {
  return {
    headers: {
      'x-edge-auth': 'edge-secret',
      'cf-connecting-ip': ip,
      'x-gogocash-client': 'ios/1.0.12',
      'user-agent': AGENT,
      ...headers,
    },
  };
}

function signedIn(extra: Record<string, unknown> = {}) {
  return {
    user: { _id: MEMBER },
    is_new_user: false,
    auth_flow: 'login',
    ...extra,
  };
}

function storedDoc(
  id: string,
  userId: string,
  at: string,
  ip: string,
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    user_id: userId,
    at: new Date(at),
    action: 'sign_in',
    auth_method: 'line',
    ip,
    ip_trusted: true,
    platform: 'ios',
    app_version: '1.0.12',
    user_agent: AGENT,
    expires_at: new Date(Date.parse(at) + 90 * DAY_MS),
    ...extra,
  };
}

describePostgres(
  'member sign-in services on PostgreSQL 19 (#6424 parity)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let pool: Pool;
    let schema: string;
    let noTtlSchema: string;
    let service: MemberSignInService;
    let indexReporter: MemberSignInIndexReporter;
    let missingReporter: MemberSignInIndexReporter;
    const envBefore = { ...process.env };
    const replayed = new Set<string>();

    const signIns = (p: Pool, targetSchema: string) =>
      new MemberSignInService(new PostgresMemberSignInAdapter(p, targetSchema));
    const reporterFor = (p: Pool, targetSchema: string) =>
      new MemberSignInIndexReporter(
        new PostgresMemberSignInAdapter(p, targetSchema),
      );

    async function snapshotRows(): Promise<
      Map<string, Record<string, unknown>>
    > {
      const res = await pool.query<{
        id: string;
        user_id: string;
        at: Date;
        action: string;
        auth_method: string;
        ip: string;
        ip_trusted: boolean;
        platform: string | null;
        app_version: string | null;
        user_agent: string | null;
        expires_at: Date;
      }>(
        `SELECT id, user_id, at, action, auth_method, ip, ip_trusted,
                platform, app_version, user_agent, expires_at
         FROM "${schema}".member_sign_in_events
         ORDER BY id ASC`,
      );
      return new Map(
        res.rows.map((r) => [
          r.id,
          {
            user_id: { $oid: r.user_id },
            at: { $date: new Date(r.at).toISOString() },
            action: r.action,
            auth_method: r.auth_method,
            ip: r.ip,
            ip_trusted: r.ip_trusted,
            platform: r.platform,
            app_version: r.app_version,
            user_agent: r.user_agent,
            expires_at: { $date: new Date(r.expires_at).toISOString() },
          },
        ]),
      );
    }

    function diffRows(
      before: Map<string, Record<string, unknown>>,
      after: Map<string, Record<string, unknown>>,
    ): Array<{
      op: 'inserted' | 'updated' | 'deleted';
      row: Record<string, unknown>;
    }> {
      const out: Array<{
        op: 'inserted' | 'updated' | 'deleted';
        row: Record<string, unknown>;
      }> = [];
      for (const [id, row] of after) {
        const prev = before.get(id);
        if (prev === undefined) out.push({ op: 'inserted', row });
        else if (JSON.stringify(prev) !== JSON.stringify(row)) {
          out.push({ op: 'updated', row });
        }
      }
      for (const [id, row] of before) {
        if (!after.has(id)) {
          out.push({ op: 'deleted', row: { _id: { $oid: id }, ...row } });
        }
      }
      return out;
    }

    async function replay(
      name: string,
      callValue: unknown,
      run: () => Promise<unknown>,
      prepare?: () => Promise<void>,
    ): Promise<void> {
      replayed.add(`${name}.json`);
      if (prepare) await prepare();
      const warnSrc = loggerWarningLog();
      const errSrc = loggerErrorLog();
      warnSrc.begin();
      errSrc.begin();
      const beforeRows = await snapshotRows();

      const output = await run();

      const afterRows = await snapshotRows();
      const encode = (v: unknown) =>
        v === undefined ? { $undefined: true } : JSON.parse(JSON.stringify(v));
      const live = {
        call: encode(callValue),
        output: encode(output),
        effects: {
          warnings: encode(await warnSrc.end()),
          errors: encode(await errSrc.end()),
          rows: encode(diffRows(beforeRows, afterRows)),
        },
      };

      const recorded = JSON.parse(
        readFileSync(path.join(RECORDED_DIR, `${name}.json`), 'utf8'),
      ) as {
        call: unknown;
        output: unknown;
        effects: {
          warnings: unknown;
          errors: unknown;
          rows: unknown;
        };
      };

      expect(live.call).toStrictEqual(recorded.call);
      expect(live.output).toStrictEqual(recorded.output);
      expect(live.effects.warnings).toStrictEqual(recorded.effects.warnings);
      expect(live.effects.errors).toStrictEqual(recorded.effects.errors);
      expect(live.effects.rows).toStrictEqual(recorded.effects.rows);
    }

    beforeAll(async () => {
      process.env.MEMBER_SIGN_IN_LOG_ENABLED = '1';
      process.env.CF_EDGE_SECRET = 'edge-secret';
      delete process.env.CF_EDGE_HEADER;

      server = await startTestPostgres();
      schema = await server.createSchema('signinpg');
      noTtlSchema = await server.createSchema('signinnottl');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);

      await pool.query(`
        CREATE TABLE "${noTtlSchema}".member_sign_in_events (
          id text COLLATE "C" PRIMARY KEY,
          user_id text COLLATE "C" NOT NULL,
          at timestamptz NOT NULL
        );
        CREATE INDEX no_ttl_at ON "${noTtlSchema}".member_sign_in_events (at DESC);
      `);

      service = signIns(pool, schema);
      indexReporter = reporterFor(pool, schema);
      missingReporter = reporterFor(pool, noTtlSchema);
    });

    afterAll(async () => {
      for (const key of Object.keys(process.env)) {
        if (!(key in envBefore)) delete process.env[key];
      }
      Object.assign(process.env, envBefore);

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

    const call = (method: string, input: Record<string, unknown> = {}) => ({
      service: 'MemberSignInService',
      method,
      ...input,
    });

    const clear = async () => {
      await pool.query(`DELETE FROM "${schema}".member_sign_in_events`);
    };

    const seed = async (...docs: ReturnType<typeof storedDoc>[]) => {
      await clear();
      for (const doc of docs) {
        await pool.query(
          `INSERT INTO "${schema}".member_sign_in_events (
             id, user_id, at, action, auth_method, ip, ip_trusted,
             platform, app_version, user_agent, expires_at
           ) VALUES ($1, $2, $3::timestamptz, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz)`,
          [
            doc.id,
            doc.user_id,
            doc.at.toISOString(),
            doc.action,
            doc.auth_method,
            doc.ip,
            doc.ip_trusted,
            doc.platform,
            doc.app_version,
            doc.user_agent,
            doc.expires_at.toISOString(),
          ],
        );
      }
    };

    const failingPool = (err: Error): Pool => {
      const reject = () => Promise.reject(err);
      return {
        query: reject,
        connect: async () => ({ query: reject, release: () => undefined }),
      } as unknown as Pool;
    };

    it('01 a trusted sign-in writes one row', () =>
      replay(
        '01-record-sign-in',
        call('record', {
          action: 'sign_in',
          authMethod: 'line',
          ip: '203.0.113.24',
          trusted: true,
        }),
        () =>
          service.record(
            throughEdge('203.0.113.24'),
            signedIn(),
            'line',
            RECORDED_AT,
          ),
        clear,
      ));

    it('02 a registration writes action register', () =>
      replay(
        '02-record-register',
        call('record', {
          action: 'register',
          authMethod: 'firebase',
          ip: '203.0.113.24',
        }),
        () =>
          service.record(
            throughEdge('203.0.113.24'),
            signedIn({ is_new_user: true, auth_flow: 'register' }),
            'firebase',
            RECORDED_AT,
          ),
        clear,
      ));

    it('03 an untrusted IP is stored unverified', () =>
      replay(
        '03-record-untrusted-ip',
        call('record', {
          action: 'sign_in',
          authMethod: 'telegram',
          ip: '198.51.100.7',
          trusted: false,
        }),
        () =>
          service.record(
            { headers: { 'cf-connecting-ip': '198.51.100.7' } },
            signedIn(),
            'telegram',
            RECORDED_AT,
          ),
        clear,
      ));

    it('04 an IPv4-mapped IPv6 address is stored as plain IPv4', () =>
      replay(
        '04-record-ipv4-mapped',
        call('record', {
          action: 'sign_in',
          authMethod: 'line',
          ip: '::FFFF:203.0.113.5',
        }),
        () =>
          service.record(
            throughEdge('::FFFF:203.0.113.5'),
            signedIn(),
            'line',
            RECORDED_AT,
          ),
        clear,
      ));

    it('05 a user agent over the maximum is cut to 256 characters', () =>
      replay(
        '05-record-user-agent-max',
        call('record', { action: 'sign_in', userAgentLength: 300 }),
        () =>
          service.record(
            throughEdge('203.0.113.24', {
              'user-agent': ` ${'a'.repeat(300)} `,
            }),
            signedIn(),
            'line',
            RECORDED_AT,
          ),
        clear,
      ));

    it('06 the switch off writes nothing', () =>
      replay(
        '06-record-switch-off',
        call('record', { enabled: false }),
        async () => {
          const previous = process.env.MEMBER_SIGN_IN_LOG_ENABLED;
          delete process.env.MEMBER_SIGN_IN_LOG_ENABLED;
          try {
            await service.record(
              throughEdge('203.0.113.24'),
              signedIn(),
              'line',
              RECORDED_AT,
            );
          } finally {
            if (previous === undefined) {
              delete process.env.MEMBER_SIGN_IN_LOG_ENABLED;
            } else {
              process.env.MEMBER_SIGN_IN_LOG_ENABLED = previous;
            }
          }
        },
        clear,
      ));

    it('07 an invalid member writes nothing', () =>
      replay(
        '07-record-invalid-member',
        call('record', { member: 'invalid' }),
        async () => {
          for (const outcome of [
            undefined,
            {},
            { user: null },
            { user: { _id: 'user-1' } },
          ]) {
            await service.record(
              throughEdge('203.0.113.24'),
              outcome,
              'line',
              RECORDED_AT,
            );
          }
        },
        clear,
      ));

    it('08 a store failure does not throw and warns with the error name only', () =>
      replay(
        '08-record-store-failure',
        call('record', { store: 'down' }),
        () => {
          const failure = Object.assign(
            new Error(`E11000 ${MEMBER_ID} 203.0.113.24 ${AGENT}`),
            { name: 'MongoServerError' },
          );
          return signIns(failingPool(failure), schema).record(
            throughEdge('203.0.113.24'),
            signedIn(),
            'line',
            RECORDED_AT,
          );
        },
        clear,
      ));

    it('09 a null member returns an empty page and sends no query', () =>
      replay(
        '09-page-null-member',
        call('pageForMember', { userId: null, page: 2, limit: 10 }),
        () => service.pageForMember(null, { page: 2, limit: 10 }),
        () =>
          seed(
            storedDoc(
              '665f0c0ffee00000000000a1',
              MEMBER_ID,
              '2026-10-28T02:15:00.000Z',
              '203.0.113.24',
            ),
          ),
      ));

    it('10 a missing page and limit fall back to page 1 of 20', () =>
      replay(
        '10-page-default-clamp',
        call('pageForMember', { userId: MEMBER_ID }),
        () => service.pageForMember(MEMBER, {}),
        clear,
      ));

    it('11 a page and limit past the bounds clamp to page 1000 of 100', () =>
      replay(
        '11-page-high-clamp',
        call('pageForMember', { userId: MEMBER_ID, page: 5000, limit: 500 }),
        () => service.pageForMember(MEMBER, { page: 5000, limit: 500 }),
        clear,
      ));

    it('12 a date range is inclusive at the start and exclusive at the end', () =>
      replay(
        '12-page-date-range',
        call('pageForMember', {
          userId: MEMBER_ID,
          start: '2026-10-27T17:00:00.000Z',
          endExclusive: '2026-10-28T17:00:00.000Z',
        }),
        () =>
          service.pageForMember(MEMBER, {
            start: new Date('2026-10-27T17:00:00.000Z'),
            endExclusive: new Date('2026-10-28T17:00:00.000Z'),
          }),
        () =>
          seed(
            storedDoc(
              '665f0c0ffee00000000000b1',
              MEMBER_ID,
              '2026-10-27T16:59:59.999Z',
              '192.0.2.1',
            ),
            storedDoc(
              '665f0c0ffee00000000000b2',
              MEMBER_ID,
              '2026-10-27T17:00:00.000Z',
              '192.0.2.2',
            ),
            storedDoc(
              '665f0c0ffee00000000000b3',
              MEMBER_ID,
              '2026-10-28T16:59:59.999Z',
              '192.0.2.3',
            ),
            storedDoc(
              '665f0c0ffee00000000000b4',
              MEMBER_ID,
              '2026-10-28T17:00:00.000Z',
              '192.0.2.4',
            ),
          ),
      ));

    it('13 an IP prefix matches the stored start of the address', () =>
      replay(
        '13-page-ip-prefix',
        call('pageForMember', { userId: MEMBER_ID, ip: '203.0.113.' }),
        () => service.pageForMember(MEMBER, { ip: '203.0.113.' }),
        () =>
          seed(
            storedDoc(
              '665f0c0ffee00000000000c1',
              MEMBER_ID,
              '2026-10-28T05:00:00.000Z',
              '203.0.113.24',
            ),
            storedDoc(
              '665f0c0ffee00000000000c2',
              MEMBER_ID,
              '2026-10-28T04:00:00.000Z',
              '203.0.113.99',
            ),
            storedDoc(
              '665f0c0ffee00000000000c3',
              MEMBER_ID,
              '2026-10-28T03:00:00.000Z',
              '198.51.100.1',
            ),
          ),
      ));

    it('14 gather returns the member rows oldest first, with the user agent', () =>
      replay(
        '14-gather',
        call('gatherForUser', { userId: MEMBER_ID }),
        () => service.gatherForUser(MEMBER_ID),
        () =>
          seed(
            storedDoc(
              '665f0c0ffee00000000000d1',
              MEMBER_ID,
              '2026-10-28T02:15:00.000Z',
              '203.0.113.24',
            ),
            storedDoc(
              '665f0c0ffee00000000000d2',
              MEMBER_ID,
              '2026-09-02T04:30:00.000Z',
              '203.0.113.24',
              { action: 'register' },
            ),
            storedDoc(
              '665f0c0ffee00000000000d3',
              OTHER_ID,
              '2026-10-30T00:00:00.000Z',
              '192.0.2.1',
            ),
          ),
      ));

    it("15 purge deletes that member's rows and returns the count", () =>
      replay(
        '15-purge',
        call('purgeForUser', { userId: MEMBER_ID }),
        () => service.purgeForUser(MEMBER),
        () =>
          seed(
            storedDoc(
              '665f0c0ffee00000000000e1',
              MEMBER_ID,
              '2026-10-28T02:15:00.000Z',
              '203.0.113.24',
            ),
            storedDoc(
              '665f0c0ffee00000000000e2',
              MEMBER_ID,
              '2026-09-02T04:30:00.000Z',
              '203.0.113.24',
            ),
            storedDoc(
              '665f0c0ffee00000000000e3',
              OTHER_ID,
              '2026-10-30T00:00:00.000Z',
              '192.0.2.1',
            ),
          ),
      ));

    it('16 a purge store failure propagates', () =>
      replay(
        '16-purge-store-failure',
        call('purgeForUser', { userId: MEMBER_ID, store: 'down' }),
        async () => {
          const failure = Object.assign(new Error('mongo down'), {
            name: 'MongoServerError',
          });
          try {
            await signIns(failingPool(failure), schema).purgeForUser(MEMBER);
            return { threw: false };
          } catch (error) {
            return {
              threw: true,
              name: error instanceof Error ? error.name : 'unknown',
              message: error instanceof Error ? error.message : '',
            };
          }
        },
        clear,
      ));

    it('17 the retention index is present', () =>
      replay(
        '17-reporter-index-present',
        {
          service: 'MemberSignInIndexReporter',
          method: 'checkTtlIndex',
          index: 'present',
        },
        () => indexReporter.checkTtlIndex(),
        clear,
      ));

    it('18 the retention index is missing', () =>
      replay(
        '18-reporter-index-missing',
        {
          service: 'MemberSignInIndexReporter',
          method: 'checkTtlIndex',
          index: 'missing',
        },
        () => missingReporter.checkTtlIndex(),
        clear,
      ));

    it('19 the retention index cannot be read', () =>
      replay(
        '19-reporter-index-unreadable',
        {
          service: 'MemberSignInIndexReporter',
          method: 'checkTtlIndex',
          index: 'unreadable',
        },
        () => {
          const failure = Object.assign(new Error('Index build failed'), {
            name: 'MongoServerError',
          });
          return reporterFor(failingPool(failure), schema).checkTtlIndex();
        },
        clear,
      ));
  },
);
