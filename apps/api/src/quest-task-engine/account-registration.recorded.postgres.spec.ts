import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import { resolveMarketAvailability } from '@gogocash/contracts';
import { Types } from 'mongoose';
import type { Pool } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { PostgresTransactionAdapter } from 'src/data-access/postgres/transaction.postgres.adapter';
import {
  externalPostgresConfigured,
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import { PostgresAccountRegistrationAdapter } from './account-registration.postgres.adapter';
import { AccountRegistrationService } from './account-registration.service';

jest.mock('src/common/referral-code', () => {
  const actual = jest.requireActual('src/common/referral-code');
  return {
    ...actual,
    generateReferralCode: () => 'PINNED',
  };
});

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[account-registration recorded pg spec] skipped: ${skipReason}`,
  );
}

const RECORDINGS = `${__dirname}/../test-support/recorded/quest-registration-p4`;
const FROZEN = new Date('2026-11-21T05:00:00.000Z');
const ACCEPTED = new Date('2026-08-02T00:00:00.000Z');
const SHA = 'a'.repeat(64);
const SHA_OTHER = 'b'.repeat(64);
const CLOCK_BASE = FROZEN.getTime();

const INVITER_ID = new Types.ObjectId('640300000000000000000002');
const EXISTING_ID = new Types.ObjectId('640300000000000000000001');

function stepClock(name: string): Date {
  const number = /^(\d+)/.exec(name);
  if (!number) throw new Error(`Step ${name} does not start with a number.`);
  return new Date(CLOCK_BASE + Number(number[1]) * 60_000);
}

function readRecording(name: string): {
  output: {
    ok: boolean;
    name?: string;
    status?: number;
    response?: unknown;
    created?: boolean;
    source_event_id?: string;
  };
} {
  return JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), 'utf8'));
}

async function outcome(fn: () => Promise<unknown>): Promise<{
  ok: boolean;
  name?: string;
  status?: number;
  response?: unknown;
  created?: boolean;
  source_event_id?: string;
}> {
  try {
    const res = (await fn()) as {
      created: boolean;
      source_event_id?: string;
    };
    return {
      ok: true,
      created: res.created,
      ...(res.source_event_id ? { source_event_id: res.source_event_id } : {}),
    };
  } catch (err) {
    if (err instanceof HttpException) {
      return {
        ok: false,
        name: err.constructor.name,
        status: err.getStatus(),
        response: err.getResponse(),
      };
    }
    const e = err as Error;
    return {
      ok: false,
      name: e?.constructor?.name ?? 'Error',
    };
  }
}

function validUser(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> & { id_firebase: string } {
  return {
    id_firebase: 'fb-new-user',
    email: 'new-user@example.com',
    market: 'TH',
    terms_version_accepted: '1.0',
    terms_accepted_at: ACCEPTED,
    terms_content_sha256_accepted: SHA,
    ...overrides,
  };
}

describePostgres(
  'account registration, recorded parity on PostgreSQL 19 (#6403 / #6424)',
  () => {
    jest.setTimeout(120_000);

    let server: TestPostgres;
    let schema: string;
    let pool: Pool;
    let txAdapter: PostgresTransactionAdapter;
    let regAdapter: PostgresAccountRegistrationAdapter;
    let service: AccountRegistrationService;
    let v2Enabled = true;
    let readinessRefusal: Error | null = null;
    const fenceCalls: unknown[] = [];
    const notifyCalls: unknown[] = [];
    const analyticsCalls: unknown[] = [];

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('accregrec');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      txAdapter = new PostgresTransactionAdapter(pool);
      regAdapter = new PostgresAccountRegistrationAdapter(pool, schema);
      service = new AccountRegistrationService(
        undefined,
        undefined,
        regAdapter,
        {
          get enabled() {
            return v2Enabled;
          },
          durableJournalRequired: async () => v2Enabled,
          assertReady: async () => {
            if (readinessRefusal) throw readinessRefusal;
          },
        } as never,
        {
          touchSourceConfigFenceInSession: async (tx: unknown) => {
            fenceCalls.push(tx);
          },
          freezeMatchingInSession: async (occurredAt: Date, tx: unknown) => {
            fenceCalls.push({ occurredAt, tx });
          },
        } as never,
        {
          getAvailability: async () =>
            resolveMarketAvailability([
              { market: 'TH', launched: true },
              { market: 'VN', launched: true },
              { market: 'PH', launched: true },
            ]),
        } as never,
        async (input) => {
          notifyCalls.push(input);
        },
        (input) => {
          analyticsCalls.push(input);
        },
        async () => 30,
        async () => true,
        txAdapter,
      );
    });

    afterAll(async () => {
      await server?.stop();
    });

    beforeEach(() => {
      jest.useFakeTimers({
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
    });

    afterEach(() => {
      jest.useRealTimers();
      jest.restoreAllMocks();
    });

    async function resetStore(): Promise<void> {
      v2Enabled = true;
      readinessRefusal = null;
      fenceCalls.length = 0;
      notifyCalls.length = 0;
      analyticsCalls.length = 0;
      await pool.query(
        `TRUNCATE
         "${schema}".users,
         "${schema}".terms_acceptances,
         "${schema}".terms_decisions,
         "${schema}".quest_account_transitions,
         "${schema}".quest_outbox,
         "${schema}".points
       RESTART IDENTITY CASCADE`,
      );
    }

    async function seedUser(
      id: Types.ObjectId,
      fields: {
        id_firebase: string;
        referral_code?: string;
        terms_version_accepted?: string;
        terms_accepted_at?: Date;
        terms_content_sha256_accepted?: string;
      },
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".users (
         id, id_firebase, referral_code, market, terms_version_accepted,
         terms_accepted_at, terms_content_sha256_accepted, created_at, updated_at
       ) VALUES ($1, $2, $3, 'TH', $4, $5::timestamptz, $6, $7::timestamptz, $7::timestamptz)`,
        [
          id.toHexString(),
          fields.id_firebase,
          fields.referral_code ?? null,
          fields.terms_version_accepted ?? null,
          fields.terms_accepted_at
            ? fields.terms_accepted_at.toISOString()
            : null,
          fields.terms_content_sha256_accepted ?? null,
          FROZEN.toISOString(),
        ],
      );
    }

    async function assertInputMatchesRecording(
      name: string,
      input: {
        source: string;
        user: Record<string, unknown> & { id_firebase: string };
        referral_id?: string;
      },
      seed?: () => Promise<void>,
    ): Promise<void> {
      await resetStore();
      jest.setSystemTime(stepClock(name));
      if (seed) await seed();
      const got = await outcome(() => service.registerVerified(input));
      const expected = readRecording(name).output;
      if (!expected.ok) {
        expect(got).toMatchObject({
          ok: false,
          name: expected.name,
          ...(expected.status !== undefined ? { status: expected.status } : {}),
          ...(expected.response !== undefined
            ? { response: expected.response }
            : {}),
        });
      } else {
        expect(got.ok).toBe(true);
        expect(got.created).toBe(expected.created);
      }
    }

    it('01..11, 110..113: validation and disabled-source refusals match recordings', async () => {
      await assertInputMatchesRecording('01-invalid-terms-version', {
        source: 'firebase_google',
        user: validUser({ terms_version_accepted: 'not-a-version' }),
      });
      await assertInputMatchesRecording('02-invalid-terms-sha', {
        source: 'firebase_google',
        user: validUser({ terms_content_sha256_accepted: 'short' }),
      });
      await assertInputMatchesRecording('03-invalid-terms-date', {
        source: 'firebase_google',
        user: validUser({ terms_accepted_at: 'not-a-date' }),
      });
      await assertInputMatchesRecording('04-missing-terms', {
        source: 'firebase_google',
        user: validUser({
          terms_version_accepted: undefined,
          terms_accepted_at: undefined,
          terms_content_sha256_accepted: undefined,
        }),
      });
      await assertInputMatchesRecording('05-missing-firebase-id', {
        source: 'firebase_google',
        user: validUser({ id_firebase: undefined as unknown as string }),
      });
      await assertInputMatchesRecording('06-blank-firebase-id', {
        source: 'firebase_google',
        user: validUser({ id_firebase: '   ' }),
      });
      await assertInputMatchesRecording('07-source-disabled-email-otp', {
        source: 'email_otp',
        user: validUser(),
      });
      await assertInputMatchesRecording('08-source-disabled-crossmint', {
        source: 'crossmint',
        user: validUser(),
      });
      await assertInputMatchesRecording('09-source-disabled-direct', {
        source: 'direct',
        user: validUser(),
      });
      await assertInputMatchesRecording('10-source-disabled-firebase-unknown', {
        source: 'firebase_unknown',
        user: validUser(),
      });
      await assertInputMatchesRecording('11-source-disabled-unlisted', {
        source: 'unlisted_provider',
        user: validUser(),
      });
      await assertInputMatchesRecording(
        '110-terms-version-with-a-patch-number',
        {
          source: 'firebase_google',
          user: validUser({ terms_version_accepted: '1.0.2' }),
        },
      );
      await assertInputMatchesRecording('111-terms-version-with-a-prefix', {
        source: 'firebase_google',
        user: validUser({ terms_version_accepted: 'v1.0' }),
      });
      await assertInputMatchesRecording('112-terms-version-with-a-suffix', {
        source: 'firebase_google',
        user: validUser({ terms_version_accepted: '1.0-draft' }),
      });
      await assertInputMatchesRecording(
        '113-terms-version-with-another-separator',
        {
          source: 'firebase_google',
          user: validUser({ terms_version_accepted: '1_0' }),
        },
      );
    });

    it('v2 transactional registration creates user, terms, transition, outbox, and touches fence', async () => {
      await resetStore();
      jest.setSystemTime(FROZEN);
      await seedUser(INVITER_ID, {
        id_firebase: 'fb-inviter',
        referral_code: 'K7M2QX',
      });

      const result = await service.registerVerified({
        source: 'firebase_google',
        user: validUser({
          id_firebase: 'fb-v2-new',
          email: 'v2@example.com',
          referral_code: 'NEWCODE1',
        }),
        referral_id: 'k7m2qx',
        occurred_at: FROZEN,
      });

      expect(result.created).toBe(true);
      expect(result.source_event_id).toBeDefined();
      expect(fenceCalls).toHaveLength(1);

      const userRow = await pool.query<{
        id_firebase: string;
        referred_by: string | null;
        referral_bonus_eligible: boolean | null;
      }>(
        `SELECT id_firebase, referred_by, referral_bonus_eligible FROM "${schema}".users WHERE id_firebase = 'fb-v2-new'`,
      );
      expect(userRow.rows[0]).toEqual({
        id_firebase: 'fb-v2-new',
        referred_by: INVITER_ID.toHexString(),
        referral_bonus_eligible: true,
      });
      expect(notifyCalls).toHaveLength(1);
      expect(analyticsCalls).toHaveLength(1);

      const outboxCount = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM "${schema}".quest_outbox`,
      );
      expect(outboxCount.rows[0].count).toBe('1');
      const termsCount = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM "${schema}".terms_acceptances`,
      );
      expect(termsCount.rows[0].count).toBe('1');
      const decisionsCount = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM "${schema}".terms_decisions`,
      );
      expect(decisionsCount.rows[0].count).toBe('1');

      // Second registration for same id_firebase is idempotent (created: false)
      const second = await service.registerVerified({
        source: 'firebase_google',
        user: validUser({
          id_firebase: 'fb-v2-new',
          terms_content_sha256_accepted: SHA_OTHER,
        }),
        occurred_at: FROZEN,
      });
      expect(second.created).toBe(false);
      const outboxCountAfter = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM "${schema}".quest_outbox`,
      );
      expect(outboxCountAfter.rows[0].count).toBe('1');
    });

    it('legacy compensating registration when v2Enabled=false creates user and terms without outbox', async () => {
      await resetStore();
      v2Enabled = false;
      jest.setSystemTime(FROZEN);

      const created = await service.registerVerified({
        source: 'firebase_google',
        user: validUser({
          id_firebase: 'fb-legacy-new',
          referral_code: 'LEG1',
        }),
      });
      expect(created.created).toBe(true);
      expect(fenceCalls).toHaveLength(0);

      const outboxCount = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM "${schema}".quest_outbox`,
      );
      expect(outboxCount.rows[0].count).toBe('0');

      // Existing user on legacy path preserves idempotency
      await seedUser(EXISTING_ID, {
        id_firebase: 'fb-existing-legacy',
        terms_version_accepted: '1.0',
        terms_accepted_at: ACCEPTED,
        terms_content_sha256_accepted: SHA,
      });
      const existing = await service.registerVerified({
        source: 'firebase_google',
        user: validUser({ id_firebase: 'fb-existing-legacy' }),
      });
      expect(existing.created).toBe(false);
    });

    it('readiness refusal rejects before creating any user or outbox row', async () => {
      await resetStore();
      readinessRefusal = new ServiceUnavailableException('not ready');
      await expect(
        service.registerVerified({
          source: 'firebase_google',
          user: validUser({ id_firebase: 'fb-blocked' }),
        }),
      ).rejects.toThrow(ServiceUnavailableException);

      const usersCount = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM "${schema}".users`,
      );
      expect(usersCount.rows[0].count).toBe('0');
    });
  },
);
