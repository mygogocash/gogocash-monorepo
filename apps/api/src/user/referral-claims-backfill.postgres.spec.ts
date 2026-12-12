import { readFileSync } from 'node:fs';
import path from 'node:path';

import { Types } from 'mongoose';
import type { Pool, PoolClient } from 'pg';

import { applyAllMigrations } from 'src/data-access/postgres/money-core.testing';
import { postgresTransactionClient } from 'src/data-access/postgres/transaction.postgres.adapter';
import { PostgresQuestTaskAwardsAdapter } from 'src/quest-task-engine/quest-task-awards.postgres.adapter';
import { buildReferralAttributionRepairedOutboxDoc } from 'src/quest-task-engine/referral-phone-verified-recovery';
import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';
import { withSessionTimeZone } from 'src/test-support/session-time-zone';

import { attributionRestsOnInviterWord } from './referral-claim-settle';
import { PostgresUserServiceAuxAdapter } from './user-service-aux.postgres.adapter';

/*
 * The referral claim backfill (#9098): apps/api/scripts/sql/
 * 2026-12-12-referral-claims-backfill. Each test runs the two files exactly as
 * they ship, with `public.` pointed at this spec's schema, against data the
 * real PostgreSQL adapter wrote: an answer to "Who invited you?" and its
 * credit, minus the claim row the fixed adapter (#9111) adds, which is what
 * production holds for every answer made before #9111 reached it.
 */

const BACKFILL_DIR = path.join(
  __dirname,
  '..',
  '..',
  'scripts',
  'sql',
  '2026-12-12-referral-claims-backfill',
);
const DRY_RUN_SQL = readFileSync(
  path.join(BACKFILL_DIR, 'dry-run.sql'),
  'utf8',
);
const APPLY_SQL = readFileSync(path.join(BACKFILL_DIR, 'apply.sql'), 'utf8');
const README = readFileSync(path.join(BACKFILL_DIR, 'README.md'), 'utf8');
/** The placeholder in the README's undo, where the run's created_at goes. */
const RUN_TIME = "'<the run''s created_at>'";
const EXPECTED_ROWS_LINE = 'expected_rows CONSTANT integer := NULL;';
const TABLES = [
  'quest_outbox',
  'referralclaims',
  'referralcodeentries',
  'users',
];

interface DryRun {
  rows_to_add: number;
  friends: number;
  inviters: number;
  first_credit_utc: string | null;
  last_credit_utc: string | null;
  already_recorded: number;
  skipped_inviter_changed: number;
  answers_without_receipt: number;
}

/** The dry run's columns, in order: no other column may carry a value out. */
const DRY_RUN_COLUMNS: readonly (keyof DryRun)[] = [
  'rows_to_add',
  'friends',
  'inviters',
  'first_credit_utc',
  'last_credit_utc',
  'already_recorded',
  'skipped_inviter_changed',
  'answers_without_receipt',
];

interface ClaimRow {
  id: string;
  claimant_id: string;
  named_by: string | null;
  evidence: string | null;
  masked: string | null;
  referral_code: string | null;
  inviter_id: string;
  status: string;
  decided_by: string | null;
  decided_at: Date | null;
  decided_reason: string | null;
  created_at: Date | null;
  updated_at: Date | null;
  version: number | null;
  extra: unknown;
}

interface Credited {
  friend: Types.ObjectId;
  inviter: Types.ObjectId;
  /** The claim row #9111's adapter wrote, removed again to match production. */
  written: ClaimRow;
}

interface Seeded {
  inviterX: Types.ObjectId;
  inviterY: Types.ObjectId;
  added: Credited[];
}

/** The `public.` tables a file names, sorted. */
function tablesNamed(sql: string): string[] {
  return [
    ...new Set([...sql.matchAll(/\bpublic\.(\w+)/g)].map((m) => m[1])),
  ].sort();
}

/** From `WITH answers AS (` to `end`, whitespace collapsed, last comma off. */
function creditsQuery(sql: string, end: string): string {
  const from = sql.indexOf('WITH answers AS (');
  const to = sql.indexOf(end, from);
  expect(from).toBeGreaterThanOrEqual(0);
  expect(to).toBeGreaterThan(from);
  return sql
    .slice(from, to)
    .replace(/--[^\n]*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/,$/, '');
}

/** The README's undo: the SELECT that finds a run, then the DELETE. */
function undoQueries(): [string, string] {
  const block = /```sql\n([\s\S]*?)```/.exec(README);
  expect(block).not.toBeNull();
  const statements = (block as RegExpExecArray)[1]
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean);
  expect(statements).toHaveLength(2);
  expect(statements[1].split(RUN_TIME)).toHaveLength(2);
  return [statements[0], statements[1]];
}

/**
 * The frozen clock while the spec seeds: 12:00 on 11 Dec 2026 in Bangkok. An
 * answer and its credit then share one instant, as they share one request,
 * and the dry run's times are known strings. The server's own clock (the
 * apply's now()) is not frozen.
 */
const CREDITED_AT = new Date('2026-12-11T05:00:00.000Z');

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[referral claims backfill postgres spec] skipped: ${skipReason}`,
  );
}

describe('referral claims backfill files (#9098)', () => {
  it('name only the four tables they read, all in the public schema', () => {
    expect(tablesNamed(DRY_RUN_SQL)).toEqual(TABLES);
    expect(tablesNamed(APPLY_SQL)).toEqual(TABLES);
  });

  it('share one credits query, word for word', () => {
    expect(creditsQuery(APPLY_SQL, 'INSERT INTO public.referralclaims')).toBe(
      creditsQuery(DRY_RUN_SQL, 'classified AS ('),
    );
  });

  it('leave the expected count for the person running the apply to set', () => {
    expect(APPLY_SQL.split(EXPECTED_ROWS_LINE)).toHaveLength(2);
  });

  it('keep the dry run to one read-only SELECT', () => {
    const body = DRY_RUN_SQL.replace(/--[^\n]*/g, '').trim();
    expect(body.startsWith('WITH answers AS (')).toBe(true);
    expect(body.endsWith('FROM classified;')).toBe(true);
    expect(body.slice(0, -1)).not.toContain(';');
    expect(body).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|MERGE|CREATE|ALTER|DROP|TRUNCATE|GRANT)\b/i,
    );
  });
});

describePostgres('referral claims backfill (#9098) on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;
  let aux: PostgresUserServiceAuxAdapter;
  let awards: PostgresQuestTaskAwardsAdapter;
  const warn = jest.fn();

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('claimsbackfill');
    pool = server.newPool(6);
    await applyAllMigrations(pool, schema);
    aux = new PostgresUserServiceAuxAdapter(
      await postgresTransactionClient.open(pool),
      schema,
    );
    awards = new PostgresQuestTaskAwardsAdapter(pool, schema);
    // Only Date: the driver, the pool and the lock wait below keep real timers.
    jest.useFakeTimers({
      now: CREDITED_AT,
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

  afterAll(async () => {
    jest.useRealTimers();
    await server?.stop();
  });

  beforeEach(async () => {
    warn.mockClear();
    for (const table of [
      'referralclaims',
      'referralcodeentries',
      'quest_outbox',
    ]) {
      await pool.query(`TRUNCATE TABLE "${schema}".${table}`);
    }
    await pool.query(`TRUNCATE TABLE "${schema}".users CASCADE`);
  });

  /** A file's text with `public.` pointed at this spec's schema. */
  function inSchema(sql: string): string {
    const rewritten = sql.replace(/\bpublic\./g, `"${schema}".`);
    expect(rewritten).not.toMatch(/\bpublic\./);
    return rewritten;
  }

  function applyWith(expected: number | null): string {
    return inSchema(APPLY_SQL).replace(
      EXPECTED_ROWS_LINE,
      `expected_rows CONSTANT integer := ${expected === null ? 'NULL' : expected};`,
    );
  }

  async function onClient<T>(
    from: Pool,
    run: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await from.connect();
    try {
      // Anything a file failed to qualify resolves here, never to public.
      await client.query(`SET search_path TO "${schema}"`);
      return await run(client);
    } finally {
      await client.query('RESET search_path').catch(() => undefined);
      client.release();
    }
  }

  async function dryRun(from: Pool = pool): Promise<DryRun> {
    const result = await onClient(from, (client) =>
      client.query<Record<string, string | null>>(inSchema(DRY_RUN_SQL)),
    );
    expect(result.rows).toHaveLength(1);
    // Read before any conversion: exactly these columns, and no member id in
    // any value the query printed.
    expect(result.fields.map((field) => field.name)).toEqual(DRY_RUN_COLUMNS);
    const row = result.rows[0];
    expect(JSON.stringify(row)).not.toMatch(/[0-9a-f]{24}/);
    const count = (name: keyof DryRun): number => Number(row[name]);
    return {
      rows_to_add: count('rows_to_add'),
      friends: count('friends'),
      inviters: count('inviters'),
      first_credit_utc: row.first_credit_utc,
      last_credit_utc: row.last_credit_utc,
      already_recorded: count('already_recorded'),
      skipped_inviter_changed: count('skipped_inviter_changed'),
      answers_without_receipt: count('answers_without_receipt'),
    };
  }

  /** Runs apply.sql, as it ships, with `expected_rows` set. */
  async function apply(expected: number | null): Promise<void> {
    await onClient(pool, (client) => client.query(applyWith(expected)));
  }

  /**
   * Runs apply.sql on `client` and returns its refusal as SQLSTATE and
   * message, or null when it committed. The test pool drops notices and
   * strips the server's message from an error (it can carry row values), so
   * the message is read inside the database: the refusal rolls back the
   * function's subtransaction, as it rolls back the statement at top level.
   */
  async function refusalOn(
    client: PoolClient,
    expected: number | null,
  ): Promise<string | null> {
    await client.query(
      `CREATE OR REPLACE FUNCTION pg_temp.backfill_refusal(statement text)
         RETURNS text LANGUAGE plpgsql AS $outcome$
       BEGIN
         EXECUTE statement;
         RETURN NULL;
       EXCEPTION WHEN OTHERS THEN
         RETURN SQLSTATE || ': ' || SQLERRM;
       END
       $outcome$`,
    );
    const result = await client.query<{ refusal: string | null }>(
      'SELECT pg_temp.backfill_refusal($1) AS refusal',
      [applyWith(expected).replace(/;\s*$/, '')],
    );
    return result.rows[0].refusal;
  }

  function refusal(expected: number | null): Promise<string | null> {
    return onClient(pool, (client) => refusalOn(client, expected));
  }

  const NOT_SET =
    'P0001: expected_rows is not set: set it to rows_to_add from dry-run.sql, run just before';
  const mismatch = (counted: number, found: number) =>
    `P0001: dry-run.sql counted ${counted} rows to add, this run found ${found}: nothing was written. Run dry-run.sql again and use its new rows_to_add.`;

  async function seedMember(
    referredBy?: Types.ObjectId,
  ): Promise<Types.ObjectId> {
    const id = new Types.ObjectId();
    await pool.query(
      `INSERT INTO "${schema}".users (id, id_firebase, referred_by, created_at)
       VALUES ($1, $2, $3, now())`,
      [
        id.toHexString(),
        `fb-${id.toHexString()}`,
        referredBy?.toHexString() ?? null,
      ],
    );
    return id;
  }

  /** What "Who invited you?" writes first, right or wrong. */
  async function answer(
    friend: Types.ObjectId,
    inviter: Types.ObjectId | null,
    source: string,
  ): Promise<void> {
    await aux.recordReferralCodeEntry({
      resolvedInviterId: inviter?.toHexString() ?? null,
      source,
      typed: 'K7M2QX',
      userId: friend,
    });
  }

  /** The credit, exactly as `nameMyInviter` asks for it. */
  async function credit(friend: Types.ObjectId, inviter: Types.ObjectId) {
    return aux.creditReferralClaimNow(
      {
        evidence: 'friend_named',
        friendId: friend,
        inviterId: inviter.toHexString(),
        masked: '',
        namedBy: '',
        now: new Date(),
      },
      warn,
    );
  }

  async function claimRows(
    where = 'TRUE',
    values: unknown[] = [],
  ): Promise<ClaimRow[]> {
    const result = await pool.query<ClaimRow>(
      `SELECT id, claimant_id, named_by, evidence, masked, referral_code,
              inviter_id, status, decided_by, decided_at, decided_reason,
              created_at, updated_at, version, extra
       FROM "${schema}".referralclaims
       WHERE ${where}
       ORDER BY id`,
      values,
    );
    return result.rows;
  }

  /** An answer credited before #9111 reached production: no claim row. */
  async function creditedBeforeFix(
    inviter: Types.ObjectId,
    source: string,
  ): Promise<Credited> {
    const friend = await seedMember();
    await answer(friend, inviter, source);
    expect(await credit(friend, inviter)).toEqual({ credited: true });
    const written = await claimRows('claimant_id = $1', [friend.toHexString()]);
    expect(written).toHaveLength(1);
    await pool.query(`DELETE FROM "${schema}".referralclaims WHERE id = $1`, [
      written[0].id,
    ]);
    return { friend, inviter, written: written[0] };
  }

  /**
   * Moves a credit's answer and receipt back in time, and the claim row the
   * adapter would have written then with them: its decided_at is the credit's
   * instant, which the receipt's occurred_at records.
   */
  async function moveCredit(
    credited: Credited,
    answeredAt: string,
    creditedAt: string,
  ): Promise<void> {
    const friend = credited.friend.toHexString();
    await pool.query(
      `UPDATE "${schema}".referralcodeentries SET created_at = $2 WHERE user_id = $1`,
      [friend, answeredAt],
    );
    await pool.query(
      `UPDATE "${schema}".quest_outbox SET occurred_at = $2 WHERE aggregate_id = $1`,
      [friend, creditedAt],
    );
    credited.written.decided_at = new Date(creditedAt);
  }

  /**
   * Every case the dry run tells apart. A, B, A2 and F2 are the rows to add;
   * the rest are the ways a row must not be added.
   */
  async function seedProduction(): Promise<Seeded> {
    const inviterX = await seedMember();
    const inviterY = await seedMember();
    const inviterZ = await seedMember();

    // A, B, A2: credited before the fix, one per question source.
    const added = [
      await creditedBeforeFix(inviterX, 'post_signup'),
      await creditedBeforeFix(inviterY, 'referral_page'),
      await creditedBeforeFix(inviterX, 'named_after'),
    ];

    // C: credited once #9111 was live, so its own approved row stays.
    const recorded = await seedMember();
    await answer(recorded, inviterX, 'post_signup');
    expect(await credit(recorded, inviterX)).toEqual({ credited: true });

    // D: credited before the fix; the friend's inviter changed since.
    const changed = await creditedBeforeFix(inviterX, 'referral_page');
    await pool.query(
      `UPDATE "${schema}".users SET referred_by = $1 WHERE id = $2`,
      [inviterZ.toHexString(), changed.friend.toHexString()],
    );

    // E: invited at sign-up, later typed the same code: refused, no receipt.
    const signedUp = await seedMember(inviterX);
    await answer(signedUp, inviterX, 'post_signup');
    expect(await credit(signedUp, inviterX)).toEqual({
      credited: false,
      reason: 'already_referred',
    });

    // F: answered a millisecond before 10 Dec in Bangkok, on MongoDB's
    // watch: outside the window. F2: answered at the first instant of 10 Dec
    // in Bangkok: inside it, whatever the session time zone.
    const early = await creditedBeforeFix(inviterX, 'post_signup');
    await moveCredit(
      early,
      '2026-12-09T16:59:59.999Z',
      '2026-12-09T17:00:00.999Z',
    );
    const first = await creditedBeforeFix(inviterY, 'named_after');
    await moveCredit(
      first,
      '2026-12-09T17:00:00.000Z',
      '2026-12-09T17:00:01.000Z',
    );
    added.push(first);

    // G: a receipt with no answer behind it (an operator's repair, say).
    const repaired = await seedMember(inviterX);
    await aux.upsertQuestOutbox(
      {},
      buildReferralAttributionRepairedOutboxDoc({
        userId: repaired,
        referrerId: inviterX,
        occurredAt: new Date(),
      }),
    );

    // H: an answer with a code nobody holds.
    await answer(await seedMember(), null, 'post_signup');

    // J: a code typed at sign-up is not an answer to the question.
    const signupCode = await seedMember(inviterX);
    await answer(signupCode, inviterX, 'signup');
    await aux.upsertQuestOutbox(
      {},
      buildReferralAttributionRepairedOutboxDoc({
        userId: signupCode,
        referrerId: inviterX,
        occurredAt: new Date(),
      }),
    );

    // K: the receipt came two minutes after the answer, so not from it.
    const late = await creditedBeforeFix(inviterY, 'post_signup');
    await pool.query(
      `UPDATE "${schema}".referralcodeentries SET created_at = created_at - interval '2 minutes' WHERE user_id = $1`,
      [late.friend.toHexString()],
    );

    // An inviter's own report, which the inviter's report list shows.
    await aux.createReferralClaim({
      claimant_id: await seedMember(),
      evidence: 'inviter_reported',
      inviter_id: inviterX,
      masked: 'f***@example.com',
      named_by: 'email',
      status: 'pending',
    });

    expect(warn).not.toHaveBeenCalled();
    return { inviterX, inviterY, added };
  }

  async function tableDigest(table: string): Promise<string> {
    const result = await pool.query<{ digest: string | null }>(
      `SELECT md5(string_agg(t::text, '|' ORDER BY t::text)) AS digest
       FROM "${schema}".${table} t`,
    );
    return result.rows[0].digest ?? 'empty';
  }

  it('counts each credit made before the fix once, and prints no member id', async () => {
    await seedProduction();

    // dryRun() checks the raw columns and values for member ids.
    const counted = await dryRun();

    expect(counted).toEqual({
      rows_to_add: 4,
      friends: 4,
      inviters: 2,
      // F2's credit, then the frozen clock's (to the second, as printed).
      first_credit_utc: '2026-12-09T17:00:01Z',
      last_credit_utc: '2026-12-11T05:00:00Z',
      already_recorded: 1,
      skipped_inviter_changed: 1,
      answers_without_receipt: 2,
    });
  });

  it('refuses without the dry run count, or with another count, and writes nothing', async () => {
    await seedProduction();
    const before = await tableDigest('referralclaims');

    await expect(apply(null)).rejects.toMatchObject({ code: 'P0001' });
    await expect(apply(3)).rejects.toMatchObject({ code: 'P0001' });
    await expect(apply(5)).rejects.toMatchObject({ code: 'P0001' });
    expect(await refusal(null)).toBe(NOT_SET);
    expect(await refusal(3)).toBe(mismatch(3, 4));
    expect(await refusal(5)).toBe(mismatch(5, 4));

    expect(await tableDigest('referralclaims')).toBe(before);
    expect((await dryRun()).rows_to_add).toBe(4);
  });

  it("adds the rows #9111's adapter writes, changes nothing else, and the dry run then counts 0", async () => {
    const seeded = await seedProduction();
    const untouched = await Promise.all(
      ['users', 'quest_outbox', 'referralcodeentries'].map(tableDigest),
    );
    const existing = await claimRows();

    await apply(4);

    expect(
      await Promise.all(
        ['users', 'quest_outbox', 'referralcodeentries'].map(tableDigest),
      ),
    ).toEqual(untouched);
    const after = await claimRows();
    const existingIds = new Set(existing.map((row) => row.id));
    expect(after.filter((row) => existingIds.has(row.id))).toEqual(existing);
    const added = after.filter((row) => !existingIds.has(row.id));
    expect(added.map((row) => row.claimant_id).sort()).toEqual(
      seeded.added.map((credited) => credited.friend.toHexString()).sort(),
    );

    const writtenAt = added[0].created_at as Date;
    for (const credited of seeded.added) {
      const row = added.find(
        (r) => r.claimant_id === credited.friend.toHexString(),
      ) as ClaimRow;
      const { id, created_at, updated_at, ...columns } = row;
      const {
        id: writtenId,
        created_at: writtenCreated,
        updated_at: writtenUpdated,
        ...writtenColumns
      } = credited.written;
      // Every column the adapter chose is the same, decided_at to the
      // millisecond (the receipt's occurred_at is the credit's own instant).
      expect(columns).toEqual(writtenColumns);
      expect(columns.decided_at?.toISOString()).toBe(
        credited.written.decided_at?.toISOString(),
      );
      expect(id).toMatch(/^[0-9a-f]{24}$/);
      expect(id).not.toBe(writtenId);
      expect(parseInt(id.slice(0, 8), 16)).toBe(
        Math.floor(writtenAt.getTime() / 1000),
      );
      // The write time, as the adapter stamps it: one now() for the run.
      expect(created_at?.getTime()).toBe(writtenAt.getTime());
      expect(updated_at?.getTime()).toBe(writtenAt.getTime());
      expect(writtenCreated?.getTime()).toBe(writtenUpdated?.getTime());
    }

    expect(await dryRun()).toEqual({
      rows_to_add: 0,
      friends: 0,
      inviters: 0,
      first_credit_utc: null,
      last_credit_utc: null,
      already_recorded: 5,
      skipped_inviter_changed: 1,
      answers_without_receipt: 2,
    });
  });

  it('adds nothing on a second run', async () => {
    await seedProduction();
    await apply(4);
    const after = await tableDigest('referralclaims');

    await expect(apply(4)).rejects.toMatchObject({ code: 'P0001' });
    expect(await refusal(4)).toBe(mismatch(4, 0));
    await apply(0);

    expect(await tableDigest('referralclaims')).toBe(after);
    expect((await dryRun()).rows_to_add).toBe(0);
  });

  it("undoes a run with the README's queries, and touches no other row", async () => {
    await seedProduction();
    const before = await claimRows();
    await apply(4);
    const [find, undo] = undoQueries();

    // As text, the way psql prints it: a Date would drop the microseconds.
    const runs = await pool.query<{ at: string; rows_added: string }>(
      `SELECT created_at::text AS at, rows_added FROM (${inSchema(find)}) runs`,
    );
    expect(Number(runs.rows[0].rows_added)).toBe(4);
    const removed = await pool.query(inSchema(undo).replace(RUN_TIME, '$1'), [
      runs.rows[0].at,
    ]);

    expect(removed.rowCount).toBe(4);
    expect(await claimRows()).toEqual(before);
    expect((await dryRun()).rows_to_add).toBe(4);
  });

  it("finds a one-row run after later credits with the README's query, and undoes only it", async () => {
    // A run adds one row, then ordinary credits follow, each at its own
    // instant: every created_at then holds one row, the run's included.
    const inviter = await seedMember();
    const backfilled = await creditedBeforeFix(inviter, 'post_signup');
    await apply(1);
    const clock = await pool.query<{ now: Date }>('SELECT now() AS now');
    const ranAt = clock.rows[0].now.getTime();
    try {
      for (const [step, source] of [
        'post_signup',
        'referral_page',
        'named_after',
      ].entries()) {
        jest.setSystemTime(ranAt + (step + 1) * 60_000);
        const friend = await seedMember();
        await answer(friend, inviter, source);
        expect(await credit(friend, inviter)).toEqual({ credited: true });
      }
    } finally {
      jest.setSystemTime(CREDITED_AT);
    }
    const later = await claimRows('claimant_id <> $1', [
      backfilled.friend.toHexString(),
    ]);
    expect(later).toHaveLength(3);
    const [find, undo] = undoQueries();

    const runs = await pool.query<{ at: string; rows_added: string }>(
      `SELECT created_at::text AS at, rows_added FROM (${inSchema(find)}) runs`,
    );
    expect(runs.rows).toHaveLength(1);
    expect(Number(runs.rows[0].rows_added)).toBe(1);
    const removed = await pool.query(inSchema(undo).replace(RUN_TIME, '$1'), [
      runs.rows[0].at,
    ]);

    expect(removed.rowCount).toBe(1);
    expect(await claimRows()).toEqual(later);
    expect((await dryRun()).rows_to_add).toBe(1);
  });

  it('makes a run that starts while another holds the lock wait, then refuse', async () => {
    await seedProduction();
    const first = await pool.connect();
    const second = await pool.connect();
    try {
      for (const client of [first, second]) {
        await client.query(`SET search_path TO "${schema}"`);
      }
      await first.query('BEGIN');
      await first.query(applyWith(4));
      const outcome = refusalOn(second, 4);
      // Wait until the second run is queued on the advisory lock.
      for (let i = 0; i < 100; i += 1) {
        const waiting = await pool.query<{ n: string }>(
          `SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`,
        );
        if (Number(waiting.rows[0].n) > 0) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await first.query('COMMIT');

      expect(await outcome).toBe(mismatch(4, 0));
      expect(
        await claimRows("decided_by = 'auto' AND evidence = 'friend_named'"),
      ).toHaveLength(5);
    } finally {
      for (const client of [first, second]) {
        // Never hand a client back to the pool inside an open transaction.
        await client.query('ROLLBACK').catch(() => undefined);
        await client.query('RESET search_path').catch(() => undefined);
        client.release();
      }
    }
  });

  it("leaves the join points check and the inviter's report list reading the same", async () => {
    const seeded = await seedProduction();
    const read = async () => ({
      joinPoints: await Promise.all(
        seeded.added.map(async ({ friend, inviter }) => [
          attributionRestsOnInviterWord(
            await aux.findApprovedReferralClaimsForUser(friend),
            inviter.toHexString(),
          ),
          attributionRestsOnInviterWord(
            await awards.approvedClaims(friend, null),
            [inviter.toHexString()],
          ),
        ]),
      ),
      reports: await Promise.all(
        [seeded.inviterX, seeded.inviterY].map((inviter) =>
          aux.findReferralClaimsByInviter(inviter),
        ),
      ),
    });
    const before = await read();

    await apply(4);
    const after = await read();

    // No approved row and one automatic friend_named row both answer "not
    // only the inviter's word", so no inviter gains or loses join points.
    expect(before.joinPoints).toEqual(seeded.added.map(() => [false, false]));
    expect(after.joinPoints).toEqual(before.joinPoints);
    // The rows carry no named_by, so the inviter's list of reports is unchanged.
    expect(after.reports).toEqual(before.reports);
    expect(before.reports[0]).toHaveLength(1);
    // Each friend now has the approved row the adapter would have written.
    for (const { friend, inviter } of seeded.added) {
      expect(await aux.findApprovedReferralClaimsForUser(friend)).toEqual([
        {
          decided_by: 'auto',
          evidence: 'friend_named',
          inviter_id: inviter,
          status: 'approved',
        },
      ]);
    }
  });

  it('reads the same in every session time zone', async () => {
    await seedProduction();
    const zones = [
      'UTC',
      'Asia/Bangkok',
      'America/Los_Angeles',
      'America/New_York',
    ];
    const results: DryRun[] = [];
    for (const zone of zones) {
      results.push(
        await withSessionTimeZone(zone, () => dryRun(server.newPool(1))),
      );
    }
    for (const result of results) {
      expect(result).toEqual(results[0]);
    }
    expect(results[0].rows_to_add).toBe(4);
  });
});
