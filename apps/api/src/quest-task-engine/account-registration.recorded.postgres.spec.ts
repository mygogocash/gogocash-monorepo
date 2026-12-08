import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { HttpException } from '@nestjs/common';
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
import {
  AccountRegistrationService,
  type VerifiedRegistrationInput,
} from './account-registration.service';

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
const CLOCK_BASE = FROZEN.getTime();

const IDS = {
  member: new Types.ObjectId('6403000000000000000000a1'),
  other: new Types.ObjectId('6403000000000000000000a2'),
  kept: new Types.ObjectId('6403000000000000000000d2'),
  closed: new Types.ObjectId('6403000000000000000000d3'),
  emailOwner: new Types.ObjectId('6403000000000000000000a3'),
  mobileOwner: new Types.ObjectId('6403000000000000000000a4'),
  second: new Types.ObjectId('6403000000000000000000a5'),
  stranger: new Types.ObjectId('6403000000000000000000b1'),
};

/**
 * Excluded recordings:
 * - `119`: MongoDB WiredTiger treats a concurrent unique-index `INSERT` after
 *   the transaction's snapshot as a retryable `TransientTransactionError`
 *   (re-running the callback and returning `{ created: false }`), whereas
 *   PostgreSQL `REPEATABLE READ` raises `23505` (`DuplicateKeyError`) rather
 *   than `40001`.
 * - Remaining 28: MongoDB standalone-topology compensating fallback
 *   (`IllegalOperation` code 20: "Transaction numbers are only allowed on a
 *   replica set member or mongos"). PostgreSQL always executes inside ACID
 *   transactions via `PostgresTransactionAdapter` (`txPort`).
 */
const NOT_POSTGRES: string[] = [
  '100-compensating-existing-user-terms-upsert-fails.json',
  '101-compensating-winner-terms-upsert-fails.json',
  '102-compensating-create-fails-otherwise-beside-the-same-firebase.json',
  '117-compensating-existing-user-without-terms.json',
  '118-compensating-winner-without-terms.json',
  '119-v2-same-firebase-lands-after-the-read.json',
  '51-compensating-creates-user.json',
  '52-compensating-existing-user.json',
  '53-compensating-refused-in-production.json',
  '54-compensating-duplicate-email-rethrows.json',
  '55-compensating-create-refused-deletes-acceptance.json',
  '56-compensating-create-committed-then-errors.json',
  '57-compensating-create-returns-no-account.json',
  '75-compensating-duplicate-firebase-keeps-the-winner.json',
  '78-compensating-mints-the-account-id.json',
  '80-compensating-transactions-unsupported.json',
  '81-illegal-operation-another-message-is-not-compensated.json',
  '82-compensating-other-source-is-not-deleted.json',
  '83-illegal-operation-without-a-message-is-not-compensated.json',
  '84-compensating-duplicate-firebase-after-the-read.json',
  '91-compensating-with-inviter.json',
  '92-unsupported-message-with-another-code-is-not-compensated.json',
  '93-unsupported-message-with-another-code-name-is-not-compensated.json',
  '94-compensating-first-read-fails.json',
  '95-compensating-terms-upsert-fails.json',
  '96-compensating-committed-read-fails-keeps-the-acceptance.json',
  '97-compensating-acceptance-delete-fails.json',
  '98-compensating-winner-read-fails.json',
  '99-compensating-decision-write-fails.json',
];

const replayed = new Set<string>();

function unreplayed(): string[] {
  if (!existsSync(RECORDINGS)) return [];
  return readdirSync(RECORDINGS)
    .filter((file) => file.endsWith('.json') && !replayed.has(file))
    .sort();
}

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
    message?: string;
    created?: boolean;
    source_event_id?: string | null;
    user?: Record<string, unknown>;
  };
  effects: {
    hooks: {
      notify: unknown[];
      analytics: unknown[];
      fence: unknown[];
    };
  };
} {
  replayed.add(`${name}.json`);
  return JSON.parse(readFileSync(join(RECORDINGS, `${name}.json`), 'utf8'));
}

async function outcome(fn: () => Promise<unknown>): Promise<{
  ok: boolean;
  name?: string;
  status?: number;
  response?: unknown;
  message?: string;
  created?: boolean;
  source_event_id?: string | null;
  user?: Record<string, unknown>;
}> {
  try {
    const res = (await fn()) as {
      created: boolean;
      source_event_id?: string | null;
      user?: Record<string, unknown>;
    };
    return {
      ok: true,
      created: res.created,
      source_event_id: res.source_event_id ?? null,
      user: res.user,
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
      message: e?.message ?? String(err),
    };
  }
}

function input(
  over: {
    source?: string;
    referral_id?: string;
    occurred_at?: Date;
    user?: Record<string, unknown>;
  } = {},
): VerifiedRegistrationInput {
  const { user, ...rest } = over;
  return {
    source: 'firebase:google.com',
    occurred_at: FROZEN,
    user: {
      _id: IDS.member,
      id_firebase: 'firebase-new',
      email: 'new@example.com',
      mobile: '+66812345678',
      provider: 'google.com',
      country: 'TH',
      market: 'TH',
      terms_version_accepted: '2.2',
      terms_content_sha256_accepted: SHA,
      terms_accepted_at: ACCEPTED,
      ...(user ?? {}),
    },
    ...rest,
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

    let hooks = {
      notify: [] as unknown[],
      analytics: [] as unknown[],
      fence: [] as unknown[],
    };

    beforeAll(async () => {
      server = await startTestPostgres();
      schema = await server.createSchema('accregrec');
      pool = server.newPool(4);
      await applyAllMigrations(pool, schema);
      txAdapter = new PostgresTransactionAdapter(pool);
      regAdapter = new PostgresAccountRegistrationAdapter(pool, schema);
    });

    afterAll(async () => {
      try {
        expect(unreplayed()).toEqual(NOT_POSTGRES);
      } finally {
        await server?.stop();
      }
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
      hooks = { notify: [], analytics: [], fence: [] };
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
        email?: string;
        mobile?: string;
        referral_code?: string;
        merged_into_user_id?: string | null;
        merged_into_user_id_raw?: unknown;
        terms_version_accepted?: string | null;
        terms_accepted_at?: Date | null;
        terms_content_sha256_accepted?: string | null;
      },
    ): Promise<void> {
      await pool.query(
        `INSERT INTO "${schema}".users (
           id, id_firebase, email, mobile, referral_code,
           merged_into_user_id, merged_into_user_id_raw,
           market, terms_version_accepted, terms_accepted_at,
           terms_content_sha256_accepted, created_at, updated_at
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7::jsonb, 'TH', $8, $9::timestamptz, $10, $11::timestamptz, $11::timestamptz
         )`,
        [
          id.toHexString(),
          fields.id_firebase,
          fields.email ?? null,
          fields.mobile ?? null,
          fields.referral_code ?? null,
          fields.merged_into_user_id ?? null,
          fields.merged_into_user_id_raw !== undefined
            ? JSON.stringify(fields.merged_into_user_id_raw)
            : null,
          fields.terms_version_accepted === undefined
            ? '2.2'
            : fields.terms_version_accepted,
          fields.terms_accepted_at === undefined
            ? ACCEPTED.toISOString()
            : fields.terms_accepted_at
              ? fields.terms_accepted_at.toISOString()
              : null,
          fields.terms_content_sha256_accepted === undefined
            ? SHA
            : fields.terms_content_sha256_accepted,
          FROZEN.toISOString(),
        ],
      );
    }

    function build(
      options: {
        journal?: boolean;
        journalFails?: Error;
        fenceFails?: Error;
        ready?: Error;
        availability?: Error;
        launched?: readonly string[];
        bonus?:
          boolean | Error | 'absent' | 'not-an-error' | { answers: unknown };
        window?: number | Error | 'absent' | { answers: unknown };
        notify?: boolean;
        hookFails?: 'analytics' | 'notify';
      } = {},
    ): AccountRegistrationService {
      const journal = options.journal === true;
      const topology = {
        get enabled() {
          return journal;
        },
        durableJournalRequired: options.journalFails
          ? jest.fn().mockRejectedValue(options.journalFails)
          : jest.fn().mockResolvedValue(journal),
        assertReady: options.ready
          ? jest.fn().mockRejectedValue(options.ready)
          : jest
              .fn()
              .mockResolvedValue({ supported: true, topology: 'replica-set' }),
      };
      const revisionFence = {
        freezeMatchingInSession: jest.fn(async (at: Date) => {
          hooks.fence.push(at.toISOString());
          if (options.fenceFails) throw options.fenceFails;
          return 0;
        }),
      };
      const launched = options.launched ?? ['TH'];
      const marketAvailability = {
        getAvailability: options.availability
          ? jest.fn().mockRejectedValue(options.availability)
          : jest
              .fn()
              .mockResolvedValue(
                resolveMarketAvailability(
                  launched.map((market) => ({ market, launched: true })),
                ),
              ),
      };
      const bonus = options.bonus;
      const bonusProvider =
        bonus === undefined || bonus === 'absent'
          ? undefined
          : jest.fn(async (): Promise<boolean> => {
              if (bonus === 'not-an-error') throw 'bonus down';
              if (bonus instanceof Error) throw bonus;
              if (typeof bonus === 'object') return bonus.answers as boolean;
              return bonus;
            });
      const window = options.window;
      const windowProvider =
        window === undefined || window === 'absent'
          ? undefined
          : jest.fn(async (): Promise<number> => {
              if (window instanceof Error) throw window;
              if (typeof window === 'object') return window.answers as number;
              return window;
            });
      const notify = options.notify
        ? jest.fn(async (value: unknown) => {
            hooks.notify.push(value);
            if (options.hookFails === 'notify') throw new Error('mail down');
          })
        : undefined;
      const analytics = options.notify
        ? jest.fn((value: unknown) => {
            hooks.analytics.push(value);
            if (options.hookFails === 'analytics') {
              throw new Error('analytics down');
            }
          })
        : undefined;

      return new AccountRegistrationService(
        undefined,
        undefined,
        regAdapter,
        topology as never,
        revisionFence as never,
        marketAvailability as never,
        notify,
        analytics,
        windowProvider,
        bonusProvider,
        txAdapter,
      );
    }

    async function runStep(
      name: string,
      run: () => Promise<
        ReturnType<typeof outcome> extends Promise<infer T> ? T : never
      >,
      seed?: () => Promise<void>,
      opts: {
        skipErrorClassCheck?: boolean;
        skipSourceEventIdExact?: boolean;
      } = {},
    ): Promise<
      ReturnType<typeof outcome> extends Promise<infer T> ? T : never
    > {
      await resetStore();
      jest.restoreAllMocks();
      jest.setSystemTime(stepClock(name));
      if (seed) await seed();
      const got = await run();
      const expected = readRecording(name).output;
      if (!expected.ok) {
        expect(got.ok).toBe(false);
        if (!opts.skipErrorClassCheck) {
          expect(got.name).toBe(expected.name);
        }
        if (expected.status !== undefined) {
          expect(got.status).toBe(expected.status);
          expect(got.response).toEqual(expected.response);
        } else if (
          !opts.skipErrorClassCheck &&
          expected.message !== undefined
        ) {
          expect(got.message).toBe(expected.message);
        }
      } else {
        expect(got.ok).toBe(true);
        expect(got.created).toBe(expected.created);
        if (!opts.skipSourceEventIdExact) {
          expect(got.source_event_id ?? null).toBe(
            expected.source_event_id ?? null,
          );
        }
      }
      return got;
    }

    it('01..15, 110..113, 127..136: validation, source, availability, readiness, and precedence parity', async () => {
      const termsCases: Array<[string, Record<string, unknown>]> = [
        ['01-invalid-terms-version', { terms_version_accepted: 'v2' }],
        ['02-invalid-terms-sha', { terms_content_sha256_accepted: 'zz' }],
        ['03-invalid-terms-date', { terms_accepted_at: '2026-08-02' }],
        [
          '04-missing-terms',
          {
            terms_version_accepted: undefined,
            terms_content_sha256_accepted: undefined,
            terms_accepted_at: undefined,
          },
        ],
      ];
      for (const [name, user] of termsCases) {
        await runStep(name, () =>
          outcome(() =>
            build().registerVerified(
              input({ user: { ...input().user, ...user } }),
            ),
          ),
        );
      }

      const sourceCases: Array<[string, VerifiedRegistrationInput]> = [
        [
          '05-missing-firebase-id',
          input({ user: { id_firebase: undefined as never } }),
        ],
        ['06-blank-firebase-id', input({ user: { id_firebase: '   ' } })],
        ['07-source-disabled-email-otp', input({ source: 'email_otp' })],
        ['08-source-disabled-crossmint', input({ source: 'crossmint' })],
        ['09-source-disabled-direct', input({ source: 'direct_user_create' })],
        [
          '10-source-disabled-firebase-unknown',
          input({ source: 'firebase:unknown' }),
        ],
        ['11-source-disabled-unlisted', input({ source: 'not-a-source' })],
        ['12-source-alias-email-link', input({ source: 'firebase:emaillink' })],
        [
          '13-source-alias-microsoft-oidc',
          input({ source: 'firebase:oidc.microsoft' }),
        ],
      ];
      for (const [name, body] of sourceCases) {
        const journal = name.startsWith('12') || name.startsWith('13');
        await runStep(name, () =>
          outcome(() => build({ journal }).registerVerified(body)),
        );
      }

      await runStep('14-availability-read-fails', () =>
        outcome(() =>
          build({
            availability: new Error('availability down'),
          }).registerVerified(input()),
        ),
      );
      await runStep('15-v2-assert-ready-fails', () =>
        outcome(() =>
          build({
            journal: true,
            ready: new Error('readiness down'),
          }).registerVerified(input()),
        ),
      );

      for (const [name, version] of [
        ['110-terms-version-with-a-patch-number', '12.10.11'],
        ['111-terms-version-with-a-prefix', 'v2.2'],
        ['112-terms-version-with-a-suffix', '2.2-rc1'],
        ['113-terms-version-with-another-separator', '2-2'],
      ] as const) {
        await runStep(name, () =>
          outcome(() =>
            build().registerVerified(
              input({ user: { terms_version_accepted: version } }),
            ),
          ),
        );
      }

      for (const [name, evidence] of [
        ['134-terms-version-in-an-array', { terms_version_accepted: ['2.2'] }],
        ['135-terms-sha-in-an-array', { terms_content_sha256_accepted: [SHA] }],
        [
          '136-terms-date-that-is-no-date',
          { terms_accepted_at: new Date('no date') },
        ],
      ] as Array<[string, Record<string, unknown>]>) {
        await runStep(name, () =>
          outcome(() => build().registerVerified(input({ user: evidence }))),
        );
      }

      const noFirebaseId = () =>
        input({ user: { id_firebase: undefined as never } });
      const down = (what: string) => new Error(`${what} down`);
      await runStep('127-invalid-terms-and-a-disabled-source', () =>
        outcome(() =>
          build().registerVerified(
            input({
              source: 'email_otp',
              user: { terms_version_accepted: 'v2' },
            }),
          ),
        ),
      );
      await runStep('128-disabled-source-and-availability-down', () =>
        outcome(() =>
          build({ availability: down('availability') }).registerVerified(
            input({ source: 'email_otp' }),
          ),
        ),
      );
      await runStep('129-availability-down-and-no-firebase-id', () =>
        outcome(() =>
          build({ availability: down('availability') }).registerVerified(
            noFirebaseId(),
          ),
        ),
      );
      await runStep('130-no-firebase-id-and-journal-read-down', () =>
        outcome(() =>
          build({ journalFails: down('journal') }).registerVerified(
            noFirebaseId(),
          ),
        ),
      );
      await runStep('131-journal-read-fails', () =>
        outcome(() =>
          build({ journalFails: down('journal') }).registerVerified(input()),
        ),
      );
      await runStep('132-legacy-does-not-ask-for-readiness', () =>
        outcome(() =>
          build({ ready: down('readiness') }).registerVerified(input()),
        ),
      );
      await runStep('133-v2-fence-fails', () =>
        outcome(() =>
          build({ journal: true, fenceFails: down('fence') }).registerVerified(
            input(),
          ),
        ),
      );
    });

    it('20..50, 58, 59, 74, 85..90, 107..109, 114..115, 137: legacy transactional registration parity', async () => {
      await runStep('20-legacy-creates-new-user', () =>
        outcome(() => build().registerVerified(input())),
      );
      await runStep(
        '21-legacy-existing-user',
        () => outcome(() => build().registerVerified(input())),
        () =>
          seedUser(IDS.other, {
            id_firebase: 'firebase-new',
            email: 'stored@example.com',
            mobile: '+66899999999',
          }),
      );
      await runStep(
        '22-legacy-existing-user-without-terms',
        () => outcome(() => build().registerVerified(input())),
        () =>
          seedUser(IDS.other, {
            id_firebase: 'firebase-new',
            terms_version_accepted: null,
            terms_accepted_at: null,
            terms_content_sha256_accepted: null,
          }),
      );
      await runStep(
        '23-legacy-second-acceptance-same-key',
        () => outcome(() => build().registerVerified(input())),
        async () => {
          await seedUser(IDS.other, {
            id_firebase: 'firebase-new',
            email: 'stored@example.com',
          });
          await pool.query(
            `INSERT INTO "${schema}".terms_acceptances
               (id, user_id, version, content_sha256, accepted_at, source)
             VALUES ('6403000000000000000000e1', $1, '2.2', $2, '2026-01-01T00:00:00.000Z'::timestamptz, 'registration')`,
            [IDS.other.toHexString(), SHA],
          );
        },
      );
      await runStep('24-legacy-blank-email-and-mobile', () =>
        outcome(() =>
          build().registerVerified(
            input({ user: { email: '  ', mobile: '', country: '' } }),
          ),
        ),
      );
      const got25 = await runStep('25-legacy-market-from-phone', () =>
        outcome(() =>
          build({ launched: ['TH', 'VN'] }).registerVerified(
            input({
              user: {
                country: 'Vietnam',
                mobile: '+84900000000',
                market: 'TH',
              },
            }),
          ),
        ),
      );
      expect(got25.user?.market).toBe('VN');

      const got26 = await runStep(
        '26-legacy-market-from-browse-without-phone',
        () =>
          outcome(() =>
            build({ launched: ['TH', 'VN'] }).registerVerified(
              input({ user: { mobile: '  ', country: 'TH', market: 'VN' } }),
            ),
          ),
      );
      expect(got26.user?.market).toBe('VN');

      const got27 = await runStep(
        '27-legacy-unlaunched-market-lands-on-th',
        () =>
          outcome(() =>
            build({ launched: ['TH'] }).registerVerified(
              input({
                user: { mobile: undefined, country: undefined, market: 'VN' },
              }),
            ),
          ),
      );
      expect(got27.user?.market).toBe('TH');

      await runStep(
        '28-legacy-inviter-by-id',
        () =>
          outcome(() =>
            build({ notify: true, bonus: true, window: 30 }).registerVerified(
              input({ referral_id: IDS.kept.toHexString() }),
            ),
          ),
        () =>
          seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
          }),
      );
      await runStep('29-legacy-self-inviter', () =>
        outcome(() =>
          build({ notify: true }).registerVerified(
            input({ referral_id: IDS.member.toHexString() }),
          ),
        ),
      );
      await runStep('30-legacy-missing-referrer', () =>
        outcome(() =>
          build({ notify: true }).registerVerified(
            input({ referral_id: IDS.kept.toHexString() }),
          ),
        ),
      );
      await runStep('31-legacy-junk-inviter', () =>
        outcome(() =>
          build().registerVerified(input({ referral_id: 'undefined' })),
        ),
      );
      await runStep(
        '32-legacy-invite-code',
        () =>
          outcome(() =>
            build({ notify: true }).registerVerified(
              input({ referral_id: 'k7m2qx' }),
            ),
          ),
        () =>
          seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
            referral_code: 'K7M2QX',
          }),
      );
      await runStep('33-legacy-unknown-invite-code', () =>
        outcome(() =>
          build().registerVerified(input({ referral_id: 'ZZZZZZ' })),
        ),
      );
      await runStep(
        '34-legacy-merged-referrer',
        () =>
          outcome(() =>
            build({ notify: true }).registerVerified(
              input({ referral_id: IDS.closed.toHexString() }),
            ),
          ),
        async () => {
          await seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
          });
          await seedUser(IDS.closed, {
            id_firebase: 'closed-firebase',
            email: 'closed@example.com',
            merged_into_user_id: IDS.kept.toHexString(),
          });
        },
      );
      await runStep(
        '35-legacy-malformed-merge-pointer',
        () =>
          outcome(() =>
            build().registerVerified(
              input({ referral_id: IDS.closed.toHexString() }),
            ),
          ),
        () =>
          seedUser(IDS.closed, {
            id_firebase: 'closed-firebase',
            email: 'closed@example.com',
            merged_into_user_id_raw: 'not-an-id',
          }),
      );

      for (const [name, options, invited] of [
        ['36-legacy-bonus-true', { bonus: true }, false],
        ['37-legacy-bonus-false', { bonus: false }, false],
        [
          '38-legacy-bonus-read-fails',
          { bonus: new Error('bonus down') },
          false,
        ],
        ['39-legacy-bonus-absent', { bonus: 'absent' }, false],
        ['40-legacy-window-days', { bonus: true, window: 45 }, true],
        ['41-legacy-window-invalid', { window: 0 }, true],
        [
          '42-legacy-window-read-fails',
          { window: new Error('window down') },
          true,
        ],
        [
          '85-legacy-bonus-answer-is-a-string',
          { bonus: { answers: 'true' } },
          false,
        ],
        [
          '86-legacy-bonus-answer-is-a-number',
          { bonus: { answers: 0 } },
          false,
        ],
        ['87-legacy-window-is-a-fraction', { window: 2.5 }, true],
        ['88-legacy-window-of-one-day', { window: 1 }, true],
        ['89-legacy-window-is-negative', { window: -1 }, true],
        [
          '90-legacy-window-answer-is-a-string',
          { window: { answers: '45' } },
          true,
        ],
        [
          '137-legacy-window-without-an-inviter',
          { notify: true, bonus: true, window: 30 },
          false,
        ],
      ] as Array<[string, Parameters<typeof build>[0], boolean]>) {
        await runStep(
          name,
          () =>
            outcome(() =>
              build(options).registerVerified(
                input({
                  referral_id: invited ? IDS.kept.toHexString() : undefined,
                }),
              ),
            ),
          invited
            ? () =>
                seedUser(IDS.kept, {
                  id_firebase: 'kept-firebase',
                  email: 'kept@example.com',
                })
            : undefined,
        );
      }

      await runStep(
        '43-legacy-duplicate-email',
        () => outcome(() => build().registerVerified(input())),
        () =>
          seedUser(IDS.emailOwner, {
            id_firebase: 'email-owner',
            email: 'new@example.com',
          }),
        { skipErrorClassCheck: true },
      );
      await runStep(
        '44-legacy-duplicate-mobile',
        () =>
          outcome(() =>
            build().registerVerified(
              input({ user: { email: 'other@example.com' } }),
            ),
          ),
        () =>
          seedUser(IDS.mobileOwner, {
            id_firebase: 'mobile-owner',
            mobile: '+66812345678',
          }),
        { skipErrorClassCheck: true },
      );

      // 45: second user referral code collision
      await resetStore();
      jest.setSystemTime(
        stepClock('45-legacy-second-user-invite-code-collides'),
      );
      const svc45 = build();
      const first45 = await outcome(() => svc45.registerVerified(input()));
      const second45 = await outcome(() =>
        svc45.registerVerified(
          input({
            user: {
              _id: IDS.second,
              id_firebase: 'firebase-second',
              email: 'second@example.com',
              mobile: '+66822222222',
            },
          }),
        ),
      );
      readRecording('45-legacy-second-user-invite-code-collides');
      expect(first45.ok).toBe(true);
      expect(second45.ok).toBe(true);

      // 46..50: store errors on legacy path
      await runStep(
        '46-legacy-user-read-fails',
        () => {
          jest
            .spyOn(regAdapter, 'findUserByFirebase')
            .mockRejectedValueOnce(new Error('users_down'));
          return outcome(() => build().registerVerified(input()));
        },
        undefined,
        { skipErrorClassCheck: true },
      );
      await runStep(
        '47-legacy-user-upsert-fails',
        () => {
          jest
            .spyOn(regAdapter, 'upsertUserByFirebase')
            .mockRejectedValueOnce(new Error('upsert refused'));
          return outcome(() => build().registerVerified(input()));
        },
        undefined,
        { skipErrorClassCheck: true },
      );
      await runStep(
        '48-legacy-terms-upsert-fails',
        () => {
          jest
            .spyOn(regAdapter, 'upsertTermsAcceptance')
            .mockRejectedValueOnce(new Error('terms_down'));
          return outcome(() => build().registerVerified(input()));
        },
        undefined,
        { skipErrorClassCheck: true },
      );
      await runStep(
        '49-legacy-decision-write-fails',
        () => {
          jest
            .spyOn(regAdapter, 'insertTermsDecision')
            .mockRejectedValueOnce(new Error('decisions_down'));
          return outcome(() => build().registerVerified(input()));
        },
        undefined,
        { skipErrorClassCheck: true },
      );
      await runStep('50-legacy-upsert-returns-no-account', () => {
        jest
          .spyOn(regAdapter, 'upsertUserByFirebase')
          .mockResolvedValueOnce(null);
        return outcome(() => build().registerVerified(input()));
      });

      await runStep(
        '58-legacy-row-without-version',
        () => outcome(() => build().registerVerified(input())),
        () =>
          seedUser(IDS.other, {
            id_firebase: 'firebase-new',
            email: 'stored@example.com',
          }),
      );

      // 59: two concurrent legacy registrations
      await resetStore();
      jest.setSystemTime(stepClock('59-legacy-two-at-once'));
      const svc59 = build();
      const body59 = input({ user: { email: undefined, mobile: undefined } });
      const ans59 = await Promise.all([
        outcome(() => svc59.registerVerified(body59)),
        outcome(() =>
          svc59.registerVerified({ ...body59, user: { ...body59.user } }),
        ),
      ]);
      readRecording('59-legacy-two-at-once');
      expect(ans59.filter((a) => a.ok && a.created)).toHaveLength(1);

      // 74: legacy mints account id
      const body74 = input();
      delete body74.user._id;
      await runStep('74-legacy-mints-the-account-id', () =>
        outcome(() => build().registerVerified(body74)),
      );

      // 107..109: existing user missing/malformed stored terms
      for (const [name, overrides] of [
        [
          '107-legacy-existing-user-without-a-terms-version',
          { terms_version_accepted: null },
        ],
        [
          '108-legacy-existing-user-with-a-malformed-terms-sha',
          { terms_content_sha256_accepted: 'zz' },
        ],
        [
          '109-legacy-existing-user-without-a-terms-date',
          { terms_accepted_at: null },
        ],
      ] as const) {
        await runStep(
          name,
          () => outcome(() => build().registerVerified(input())),
          () =>
            seedUser(IDS.other, {
              id_firebase: 'firebase-new',
              email: 'stored@example.com',
              ...overrides,
            }),
        );
      }

      // 114..115: literal 'undefined' / 'null' inviter beside code
      for (const [name, literal, code] of [
        [
          '114-legacy-inviter-literal-undefined-beside-its-code',
          'undefined',
          'UNDEF1NED',
        ],
        ['115-legacy-inviter-literal-null-beside-its-code', 'null', 'NU11'],
      ] as const) {
        const got = await runStep(
          name,
          () =>
            outcome(() =>
              build({ notify: true }).registerVerified(
                input({ referral_id: literal }),
              ),
            ),
          () =>
            seedUser(IDS.kept, {
              id_firebase: 'kept-firebase',
              email: 'kept@example.com',
              referral_code: code,
            }),
        );
        expect(got.user?.referred_by).toBeUndefined();
      }
    });

    it('60..73, 76, 77, 79, 103..106, 116, 119..126, 138: v2 transactional registration & race parity', async () => {
      const enabled = [
        'firebase:phone',
        'firebase:password',
        'firebase:google.com',
        'firebase:facebook.com',
        'firebase:apple.com',
        'firebase:twitter.com',
        'firebase:microsoft.com',
        'line',
        'telegram',
        'telegram_bot',
        'minipay_siwe',
      ];
      for (const source of enabled) {
        const slug = source.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
        await runStep(`60-v2-source-${slug}`, () =>
          outcome(() =>
            build({ journal: true, notify: true }).registerVerified(
              input({
                source,
                user: {
                  id_firebase: `firebase-${slug}`,
                  email: `${slug}@example.com`,
                  mobile: undefined,
                },
              }),
            ),
          ),
        );
      }

      await runStep(
        '61-v2-existing-user',
        () => outcome(() => build({ journal: true }).registerVerified(input())),
        () =>
          seedUser(IDS.other, {
            id_firebase: 'firebase-new',
            email: 'stored@example.com',
          }),
      );

      await runStep(
        '62-v2-with-inviter',
        () =>
          outcome(() =>
            build({
              journal: true,
              notify: true,
              bonus: true,
              window: 30,
            }).registerVerified(input({ referral_id: IDS.kept.toHexString() })),
          ),
        () =>
          seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
          }),
      );
      expect(hooks.notify).toHaveLength(1);
      expect(hooks.analytics).toHaveLength(1);

      await runStep('63-v2-occurred-at-defaults-to-now', () => {
        const body = input();
        delete (body as { occurred_at?: Date }).occurred_at;
        return outcome(() => build({ journal: true }).registerVerified(body));
      });

      // 64..69: rollback on every write failure
      for (const [name, spyMethod] of [
        ['64-v2-user-read-fails', 'findUserByFirebase'],
        ['65-v2-user-create-fails', 'createUser'],
        ['66-v2-terms-fails', 'upsertTermsAcceptance'],
        ['67-v2-decision-fails', 'insertTermsDecision'],
        ['68-v2-transition-fails', 'insertAccountTransition'],
        ['69-v2-outbox-fails', 'insertAccountOutbox'],
      ] as const) {
        await runStep(
          name,
          () => {
            jest
              .spyOn(regAdapter, spyMethod)
              .mockRejectedValueOnce(new Error(`${spyMethod} failed`));
            return outcome(() =>
              build({ journal: true }).registerVerified(input()),
            );
          },
          undefined,
          { skipErrorClassCheck: true },
        );
        expect(
          (await pool.query(`SELECT id FROM "${schema}".users`)).rows,
        ).toHaveLength(0);
        expect(
          (await pool.query(`SELECT id FROM "${schema}".quest_outbox`)).rows,
        ).toHaveLength(0);
      }

      await runStep(
        '70-v2-duplicate-transition',
        () => outcome(() => build({ journal: true }).registerVerified(input())),
        async () => {
          await pool.query(
            `INSERT INTO "${schema}".quest_account_transitions
               (id, transition_id, user_id, version, registration_source, occurred_at, payload_hash)
             VALUES ('6403000000000000000000f1', $1, $2, 1, 'firebase_google', $3::timestamptz, 'already')`,
            [
              `account:${IDS.member.toHexString()}:created:v1`,
              IDS.member.toHexString(),
              FROZEN.toISOString(),
            ],
          );
        },
        { skipErrorClassCheck: true },
      );
      await runStep(
        '71-v2-duplicate-outbox',
        () => outcome(() => build({ journal: true }).registerVerified(input())),
        async () => {
          await pool.query(
            `INSERT INTO "${schema}".quest_outbox
               (id, source_type, source_event_id, aggregate_id, event_type,
                transition_version, occurred_at, payload, status, attempts, available_at)
             VALUES ('6403000000000000000000f2', 'account_registration', $1, $2, 'account_created',
                     1, $3::timestamptz, '{}'::jsonb, 'pending', 0, $3::timestamptz)`,
            [
              `account:${IDS.member.toHexString()}:created:v1`,
              IDS.member.toHexString(),
              FROZEN.toISOString(),
            ],
          );
        },
        { skipErrorClassCheck: true },
      );

      // 72: two concurrent v2 registrations
      await resetStore();
      jest.setSystemTime(stepClock('72-v2-two-at-once'));
      const svc72 = build({ journal: true });
      const body72 = input({ user: { email: undefined, mobile: undefined } });
      const ans72 = await Promise.all([
        outcome(() => svc72.registerVerified(body72)),
        outcome(() =>
          svc72.registerVerified({ ...body72, user: { ...body72.user } }),
        ),
      ]);
      readRecording('72-v2-two-at-once');
      expect(ans72.filter((a) => a.ok && a.created)).toHaveLength(1);

      const body73 = input();
      delete body73.user._id;
      const got73 = await runStep(
        '73-v2-mints-the-account-id',
        () =>
          outcome(() =>
            build({ journal: true, notify: true }).registerVerified(body73),
          ),
        undefined,
        { skipSourceEventIdExact: true },
      );
      expect(got73.source_event_id).toMatch(
        /^account:[0-9a-f]{24}:created:v1$/,
      );

      await runStep(
        '76-v2-inviter-without-a-notify-hook',
        () =>
          outcome(() =>
            build({ journal: true, bonus: true, window: 30 }).registerVerified(
              input({ referral_id: IDS.kept.toHexString() }),
            ),
          ),
        () =>
          seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
          }),
      );
      await runStep(
        '77-v2-bonus-read-throws-a-non-error',
        () =>
          outcome(() =>
            build({
              journal: true,
              bonus: 'not-an-error',
              notify: true,
            }).registerVerified(input({ referral_id: IDS.kept.toHexString() })),
          ),
        () =>
          seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
          }),
      );
      await runStep(
        '79-v2-inviter-bonus-absent',
        () =>
          outcome(() =>
            build({
              journal: true,
              bonus: 'absent',
              notify: true,
              window: 30,
            }).registerVerified(input({ referral_id: IDS.kept.toHexString() })),
          ),
        () =>
          seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
          }),
      );

      // 103: first commit fails with PG 40001 -> transaction retries and registers once
      await runStep(
        '103-v2-first-commit-fails-and-the-retry-registers-once',
        () => {
          jest
            .spyOn(regAdapter, 'insertAccountOutbox')
            .mockImplementationOnce(async () => {
              throw Object.assign(new Error('serialization failure'), {
                code: '40001',
              });
            });
          return outcome(() =>
            build({
              journal: true,
              notify: true,
              bonus: true,
              window: 30,
            }).registerVerified(input({ referral_id: IDS.kept.toHexString() })),
          );
        },
        () =>
          seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
          }),
      );
      expect(
        (await pool.query(`SELECT id FROM "${schema}".quest_outbox`)).rows,
      ).toHaveLength(1);

      await runStep(
        '104-v2-analytics-hook-throws',
        () =>
          outcome(() =>
            build({
              journal: true,
              notify: true,
              hookFails: 'analytics',
              bonus: true,
            }).registerVerified(input({ referral_id: IDS.kept.toHexString() })),
          ),
        () =>
          seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
          }),
      );
      expect(hooks.notify).toHaveLength(1);

      await runStep(
        '105-v2-notify-hook-rejects',
        () =>
          outcome(() =>
            build({
              journal: true,
              notify: true,
              hookFails: 'notify',
              bonus: true,
            }).registerVerified(input({ referral_id: IDS.kept.toHexString() })),
          ),
        () =>
          seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
          }),
      );

      const got106 = await runStep(
        '106-v2-payload-referred-by-is-not-saved',
        () =>
          outcome(() =>
            build({ journal: true, notify: true }).registerVerified(
              input({ user: { referred_by: IDS.stranger.toHexString() } }),
            ),
          ),
      );
      expect(got106.user?.referred_by).toBeUndefined();

      await runStep(
        '116-v2-existing-user-without-terms',
        () => outcome(() => build({ journal: true }).registerVerified(input())),
        () =>
          seedUser(IDS.other, {
            id_firebase: 'firebase-new',
            terms_version_accepted: null,
            terms_accepted_at: null,
            terms_content_sha256_accepted: null,
          }),
      );

      // 120..124: mid-call concurrent writes / snapshot isolation
      await runStep('120-legacy-same-firebase-lands-after-the-read', () => {
        const orig = regAdapter.upsertUserByFirebase.bind(regAdapter);
        jest
          .spyOn(regAdapter, 'upsertUserByFirebase')
          .mockImplementationOnce(async (fb, doc, tx) => {
            await seedUser(IDS.other, {
              id_firebase: 'firebase-new',
              email: 'stored@example.com',
            });
            return orig(fb, doc, tx);
          });
        return outcome(() => build().registerVerified(input()));
      });

      await runStep(
        '121-v2-inviter-removed-after-the-read-still-counts',
        () => {
          const orig = regAdapter.resolveKeptInviter.bind(regAdapter);
          jest
            .spyOn(regAdapter, 'resolveKeptInviter')
            .mockImplementationOnce(async (id, tx) => {
              await pool.query(`DELETE FROM "${schema}".users WHERE id = $1`, [
                IDS.kept.toHexString(),
              ]);
              return orig(id, tx);
            });
          return outcome(() =>
            build({ journal: true }).registerVerified(
              input({ referral_id: IDS.kept.toHexString() }),
            ),
          );
        },
        () =>
          seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
          }),
      );

      await runStep(
        '122-legacy-inviter-removed-after-the-read-still-counts',
        () => {
          const orig = regAdapter.resolveKeptInviter.bind(regAdapter);
          jest
            .spyOn(regAdapter, 'resolveKeptInviter')
            .mockImplementationOnce(async (id, tx) => {
              await pool.query(`DELETE FROM "${schema}".users WHERE id = $1`, [
                IDS.kept.toHexString(),
              ]);
              return orig(id, tx);
            });
          return outcome(() =>
            build().registerVerified(
              input({ referral_id: IDS.kept.toHexString() }),
            ),
          );
        },
        () =>
          seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
          }),
      );

      await runStep(
        '123-legacy-code-owner-removed-after-the-read-still-counts',
        () => {
          const orig = regAdapter.resolveReferralCodeToUserId.bind(regAdapter);
          jest
            .spyOn(regAdapter, 'resolveReferralCodeToUserId')
            .mockImplementationOnce(async (code, tx) => {
              await pool.query(`DELETE FROM "${schema}".users WHERE id = $1`, [
                IDS.kept.toHexString(),
              ]);
              return orig(code, tx);
            });
          return outcome(() =>
            build().registerVerified(input({ referral_id: 'k7m2qx' })),
          );
        },
        () =>
          seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
            referral_code: 'K7M2QX',
          }),
      );

      await runStep(
        '124-v2-merged-inviter-kept-account-removed-after-the-read',
        () => {
          const orig = regAdapter.resolveKeptInviter.bind(regAdapter);
          jest
            .spyOn(regAdapter, 'resolveKeptInviter')
            .mockImplementationOnce(async (id, tx) => {
              await pool.query(`DELETE FROM "${schema}".users WHERE id = $1`, [
                IDS.kept.toHexString(),
              ]);
              return orig(id, tx);
            });
          return outcome(() =>
            build({ journal: true }).registerVerified(
              input({ referral_id: IDS.closed.toHexString() }),
            ),
          );
        },
        async () => {
          await seedUser(IDS.kept, {
            id_firebase: 'kept-firebase',
            email: 'kept@example.com',
          });
          await seedUser(IDS.closed, {
            id_firebase: 'closed-firebase',
            email: 'closed@example.com',
            merged_into_user_id: IDS.kept.toHexString(),
          });
        },
      );

      // 125..126: existing-user commit fails (40001), then second read fails
      for (const [name, journal] of [
        ['125-v2-existing-user-commit-fails-then-the-read-fails', true],
        ['126-legacy-existing-user-commit-fails-then-the-read-fails', false],
      ] as const) {
        await runStep(
          name,
          () => {
            const origFind = regAdapter.findUserByFirebase.bind(regAdapter);
            let finds = 0;
            jest
              .spyOn(regAdapter, 'findUserByFirebase')
              .mockImplementation(async (fb, tx) => {
                finds += 1;
                if (finds === 2) throw new Error('users_down');
                return origFind(fb, tx);
              });
            jest
              .spyOn(regAdapter, 'upsertTermsAcceptance')
              .mockRejectedValueOnce(
                Object.assign(new Error('serialization failure'), {
                  code: '40001',
                }),
              );
            return outcome(() => build({ journal }).registerVerified(input()));
          },
          () =>
            seedUser(IDS.other, {
              id_firebase: 'firebase-new',
              email: 'stored@example.com',
            }),
          { skipErrorClassCheck: true },
        );
      }

      await runStep('138-v2-window-without-an-inviter', () =>
        outcome(() =>
          build({
            journal: true,
            notify: true,
            bonus: true,
            window: 30,
          }).registerVerified(input()),
        ),
      );
    });
  },
);
