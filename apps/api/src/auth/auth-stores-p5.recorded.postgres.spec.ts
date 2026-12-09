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

import { PostgresEmailOtpAdapter } from './email-otp.postgres.adapter';
import { OtpService } from './otp.service';
import { PostgresReauthProofAdapter } from './reauth-proof.postgres.adapter';
import {
  hashReauthProof,
  hashReauthSubject,
  ReauthProofService,
} from './reauth-proof.service';

externalPostgresConfigured();

const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describePostgres = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(
    `[auth-stores-p5 recorded postgres spec] skipped: ${skipReason}`,
  );
}

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/auth-stores-p5',
);

// rate_limit_hits has no Postgres table (Mongo-only transient bucket store), and
// migrations/0049 declares expires_at NOT NULL on email_otp_verifications and
// reauth_proofs so legacy missing-expiry documents cannot exist in PostgreSQL.
const NOT_POSTGRES: string[] = [
  '30-hits-create-first-bucket.json',
  '31-hits-append-prunes-cutoff.json',
  '32-hits-deny-at-cap.json',
  '33-hits-reuse-empty-window.json',
  '34-hits-write-error.json',
  '35-hits-ensure-ttl-index.json',
  '36-hits-index-error-warns.json',
  '37-otp-verify-legacy-missing-expiry.json',
  '38-proof-consume-legacy-missing-expiry.json',
  '40-hits-legacy-missing-hit-list.json',
  '43-hits-deny-after-insert-retries.json',
  '46-hits-first-bucket-insert-error.json',
];

const NOW = new Date('2099-01-01T00:00:00.000Z');
const MINUTE = 60_000;
const FIVE_MINUTES = 5 * MINUTE;
const at = (offset: number) => new Date(NOW.getTime() + offset);

const MEMBER = new Types.ObjectId('665f0c0ffee0000000000001');
const OTHER = new Types.ObjectId('665f0c0ffee0000000000002');
const ADDRESS = 'member-address-fixture';
const OTHER_ADDRESS = 'other-address-fixture';
const CODE = '123456';
const SUBJECT = 'member-subject-fixture';
const PROOF = 'synthetic-proof-fixture';

jest.mock('bcrypt', () => {
  const bcrypt = jest.requireActual<typeof import('bcrypt')>('bcrypt');
  return {
    ...bcrypt,
    hash: jest.fn((value: string, rounds: number) =>
      bcrypt.hash(value, rounds),
    ),
  };
});

const bcrypt = require('bcrypt') as Pick<
  typeof import('bcrypt'),
  'hashSync'
> & {
  hash: (value: string, rounds: number) => Promise<string>;
};
const crypto = require('node:crypto') as typeof import('node:crypto');

type RecordedFile = {
  call: unknown;
  output: {
    result?: unknown;
    error?: { name: string; message: string; code?: unknown };
  };
  effects: {
    otpRows: Array<{ op: string; row: Record<string, unknown> }>;
    proofRows: Array<{ op: string; row: Record<string, unknown> }>;
    warnings: unknown[];
    errors: unknown[];
  };
};

type PgOtpRaw = {
  id: string;
  email: string;
  otp_hash: string;
  expires_at: Date;
  attempts: number;
  failed_total: number;
  locked_until: Date | null;
  verified: boolean;
  created_at: Date | null;
  updated_at: Date | null;
};

type PgProofRaw = {
  id: string;
  proof_hash: string;
  user_id: string;
  purpose: string;
  method: string;
  subject_hash: string;
  status: string;
  issued_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
  created_at: Date | null;
  updated_at: Date | null;
};

function ejsonDate(value: Date | string): { $date: string } {
  return {
    $date: (value instanceof Date ? value : new Date(value)).toISOString(),
  };
}

function normalizeRecordedRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const copy = { ...row };
  delete copy.createdAt;
  delete copy.updatedAt;
  return copy;
}

function pgOtpToEjson(
  row: PgOtpRaw,
  includeId: boolean,
): Record<string, unknown> {
  return {
    ...(includeId ? { _id: { $oid: row.id } } : {}),
    email: row.email,
    otpHash: row.otp_hash,
    expiresAt: ejsonDate(row.expires_at),
    attempts: row.attempts,
    failedTotal: row.failed_total,
    lockedUntil: row.locked_until ? ejsonDate(row.locked_until) : null,
    verified: row.verified,
  };
}

function pgProofToEjson(
  row: PgProofRaw,
  includeId: boolean,
): Record<string, unknown> {
  return {
    ...(includeId ? { _id: { $oid: row.id } } : {}),
    proof_hash: row.proof_hash,
    user_id: { $oid: row.user_id },
    purpose: row.purpose,
    method: row.method,
    subject_hash: row.subject_hash,
    status: row.status,
    issued_at: ejsonDate(row.issued_at),
    expires_at: ejsonDate(row.expires_at),
    ...(row.consumed_at ? { consumed_at: ejsonDate(row.consumed_at) } : {}),
  };
}

function diffSerializedRows(
  before: Map<string, string>,
  after: Map<string, string>,
  stripInsertedId: boolean,
): Array<{
  op: 'inserted' | 'updated' | 'deleted';
  row: Record<string, unknown>;
}> {
  const changes: Array<{
    op: 'inserted' | 'updated' | 'deleted';
    row: Record<string, unknown>;
  }> = [];
  for (const [id, text] of after) {
    const prev = before.get(id);
    if (prev === undefined) {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (stripInsertedId) delete parsed._id;
      changes.push({ op: 'inserted', row: parsed });
    } else if (prev !== text) {
      changes.push({
        op: 'updated',
        row: JSON.parse(text) as Record<string, unknown>,
      });
    }
  }
  for (const [id, text] of before) {
    if (!after.has(id)) {
      changes.push({
        op: 'deleted',
        row: JSON.parse(text) as Record<string, unknown>,
      });
    }
  }
  return changes;
}

async function outcome(run: () => Promise<unknown>) {
  try {
    const result = await run();
    return { result: result === undefined ? { $undefined: true } : result };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return {
      error: {
        name: error.name,
        message: error.message,
        ...('code' in error ? { code: error.code } : {}),
      },
    };
  }
}

async function withRefusedWrites<T>(
  pool: Pool,
  schema: string,
  tableName: string,
  whenCondition: string | null,
  run: () => Promise<T>,
): Promise<T> {
  const fnName = `refuse_${tableName}_writes`;
  const triggerName = `trg_${fnName}`;
  await pool.query(
    `CREATE OR REPLACE FUNCTION "${schema}"."${fnName}"()
     RETURNS trigger AS $$
     BEGIN
       RAISE EXCEPTION 'synthetic write refused';
     END;
     $$ LANGUAGE plpgsql`,
  );
  const whenClause = whenCondition ? ` WHEN (${whenCondition})` : '';
  await pool.query(
    `CREATE TRIGGER "${triggerName}"
     BEFORE INSERT OR UPDATE ON "${schema}"."${tableName}"
     FOR EACH ROW${whenClause}
     EXECUTE FUNCTION "${schema}"."${fnName}"()`,
  );
  try {
    return await run();
  } finally {
    await pool.query(
      `DROP TRIGGER IF EXISTS "${triggerName}" ON "${schema}"."${tableName}"`,
    );
    await pool.query(`DROP FUNCTION IF EXISTS "${schema}"."${fnName}"()`);
  }
}

describePostgres('#6399 Part 5 auth store recordings on PostgreSQL 19', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let pool: Pool;
  let schema: string;
  let otp: OtpService;
  let proofs: ReauthProofService;
  let codeHash: string;
  const replayed = new Set<string>();

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('authstoresp5');
    pool = server.newPool(8);
    await applyAllMigrations(pool, schema);

    otp = new OtpService(new PostgresEmailOtpAdapter(pool, schema));
    proofs = new ReauthProofService(
      new PostgresReauthProofAdapter(pool, schema),
    );
    codeHash = bcrypt.hashSync(CODE, '$2b$04$' + '.'.repeat(22));
  });

  beforeEach(async () => {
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
    await pool.query(
      `TRUNCATE "${schema}".email_otp_verifications, "${schema}".reauth_proofs`,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  afterAll(async () => {
    try {
      const excluded = new Set(NOT_POSTGRES);
      const files = existsSync(RECORDED_DIR)
        ? readdirSync(RECORDED_DIR)
            .filter((file) => file.endsWith('.json'))
            .sort()
        : [];
      const orphans = files.filter(
        (file) => !replayed.has(file) && !excluded.has(file),
      );
      checkEveryStepReplayed(orphans, RECORDED_DIR, jestRunFilter());
    } finally {
      await server?.stop();
    }
  });

  const snapshotOtp = async (): Promise<Map<string, string>> => {
    const res = await pool.query<PgOtpRaw>(
      `SELECT id, email, otp_hash, expires_at, attempts, failed_total, locked_until, verified, created_at, updated_at
       FROM "${schema}".email_otp_verifications
       ORDER BY id ASC`,
    );
    return new Map(
      res.rows.map((row) => [row.id, JSON.stringify(pgOtpToEjson(row, true))]),
    );
  };

  const snapshotProofs = async (): Promise<Map<string, string>> => {
    const res = await pool.query<PgProofRaw>(
      `SELECT id, proof_hash, user_id, purpose, method, subject_hash, status, issued_at, expires_at, consumed_at, created_at, updated_at
       FROM "${schema}".reauth_proofs
       ORDER BY id ASC`,
    );
    return new Map(
      res.rows.map((row) => [
        row.id,
        JSON.stringify(pgProofToEjson(row, true)),
      ]),
    );
  };

  const seedOtp = async (
    fields: Partial<{
      email: string;
      otpHash: string;
      expiresAt: Date;
      attempts: number;
      failedTotal: number;
      lockedUntil: Date | null;
      verified: boolean;
    }> = {},
    id = MEMBER,
  ) => {
    await pool.query(
      `INSERT INTO "${schema}".email_otp_verifications (
         id, email, otp_hash, expires_at, attempts, failed_total, locked_until, verified
       ) VALUES ($1, $2, $3, $4::timestamptz, $5, $6, $7::timestamptz, $8)`,
      [
        id.toHexString(),
        fields.email ?? ADDRESS,
        fields.otpHash ?? codeHash,
        (fields.expiresAt ?? at(FIVE_MINUTES)).toISOString(),
        fields.attempts ?? 0,
        fields.failedTotal ?? 0,
        fields.lockedUntil ? fields.lockedUntil.toISOString() : null,
        fields.verified ?? false,
      ],
    );
  };

  const seedProof = async (
    fields: Partial<{
      proof_hash: string;
      user_id: Types.ObjectId;
      purpose: string;
      method: string;
      subject_hash: string;
      status: string;
      issued_at: Date;
      expires_at: Date;
      consumed_at: Date | null;
    }> = {},
    id = MEMBER,
  ) => {
    await pool.query(
      `INSERT INTO "${schema}".reauth_proofs (
         id, proof_hash, user_id, purpose, method, subject_hash, status,
         issued_at, expires_at, consumed_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz, $9::timestamptz, $10::timestamptz)`,
      [
        id.toHexString(),
        fields.proof_hash ?? hashReauthProof(PROOF),
        (fields.user_id ?? MEMBER).toHexString(),
        fields.purpose ?? 'phone_change',
        fields.method ?? 'phone_code',
        fields.subject_hash ?? hashReauthSubject(SUBJECT),
        fields.status ?? 'issued',
        (fields.issued_at ?? at(-MINUTE)).toISOString(),
        (fields.expires_at ?? at(MINUTE)).toISOString(),
        fields.consumed_at ? fields.consumed_at.toISOString() : null,
      ],
    );
  };

  const issueOtp = async () => {
    const synchronousCrypto = crypto as {
      randomInt: (min: number, max: number) => number;
    };
    jest.spyOn(synchronousCrypto, 'randomInt').mockReturnValue(Number(CODE));
    const hash = jest
      .mocked(bcrypt.hash)
      .mockClear()
      .mockResolvedValue(codeHash);
    const result = await outcome(async () => ({
      issued: (await otp.createOtp(ADDRESS)) === CODE,
    }));
    if ('result' in result) expect(hash).toHaveBeenCalledWith(CODE, 10);
    return result;
  };

  type ConsumeInput = Parameters<ReauthProofService['consume']>[0];
  const consumeProof = (changes: Partial<ConsumeInput> = {}) =>
    proofs.consume({
      proof: PROOF,
      userId: MEMBER.toHexString(),
      purpose: 'phone_change',
      subject: SUBJECT,
      ...changes,
    });

  async function replay(
    name: string,
    call: unknown,
    run: () => Promise<
      ReturnType<typeof outcome> extends Promise<infer R> ? R : never
    >,
    prepare?: () => Promise<void>,
  ) {
    replayed.add(`${name}.json`);
    if (prepare) await prepare();

    const warnings: unknown[] = [];
    const errors: unknown[] = [];
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation((...args) => {
        warnings.push(args);
      });
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation((...args) => {
        errors.push(args);
      });

    const beforeOtp = await snapshotOtp();
    const beforeProofs = await snapshotProofs();
    let liveOutput: Awaited<ReturnType<typeof outcome>>;
    try {
      liveOutput = JSON.parse(JSON.stringify(await run())) as Awaited<
        ReturnType<typeof outcome>
      >;
    } finally {
      warnSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
    const afterOtp = await snapshotOtp();
    const afterProofs = await snapshotProofs();

    const liveOtpRows = diffSerializedRows(beforeOtp, afterOtp, true);
    const liveProofRows = diffSerializedRows(beforeProofs, afterProofs, true);

    const file = path.join(RECORDED_DIR, `${name}.json`);
    const recorded = JSON.parse(readFileSync(file, 'utf8')) as RecordedFile;

    expect(call).toStrictEqual(recorded.call);

    if (recorded.output.error) {
      expect(liveOutput).toHaveProperty('error');
      const liveError = (
        liveOutput as { error: { name: string; message: string } }
      ).error;
      if (
        recorded.output.error.message.startsWith('Database upsert failed: ')
      ) {
        expect(liveError.name).toBe(recorded.output.error.name);
        expect(liveError.message).toMatch(/^Database upsert failed: /);
      } else {
        expect(liveError.message.length).toBeGreaterThan(0);
      }
    } else {
      expect(liveOutput).toStrictEqual(recorded.output);
    }

    const expectedOtpRows = recorded.effects.otpRows.map((entry) => ({
      op: entry.op,
      row: normalizeRecordedRow(entry.row),
    }));
    const expectedProofRows = recorded.effects.proofRows.map((entry) => ({
      op: entry.op,
      row: normalizeRecordedRow(entry.row),
    }));
    expect(liveOtpRows).toStrictEqual(expectedOtpRows);
    expect(liveProofRows).toStrictEqual(expectedProofRows);
    expect(warnings).toStrictEqual(recorded.effects.warnings);

    if (
      recorded.effects.errors.length === 1 &&
      Array.isArray(recorded.effects.errors[0]) &&
      typeof recorded.effects.errors[0][0] === 'string' &&
      recorded.effects.errors[0][0].startsWith(
        '[OtpService] Failed to upsert an OTP: ',
      )
    ) {
      expect(errors).toHaveLength(1);
      expect(String((errors[0] as unknown[])[0])).toMatch(
        /^\[OtpService\] Failed to upsert an OTP: /,
      );
    } else {
      expect(errors).toStrictEqual(recorded.effects.errors);
    }
  }

  function otpIssueStep(
    name: string,
    seed?: () => Promise<void>,
    refuseWrites = false,
  ) {
    it(name, () =>
      replay(
        name,
        { service: 'OtpService', method: 'createOtp' },
        () =>
          refuseWrites
            ? withRefusedWrites(
                pool,
                schema,
                'email_otp_verifications',
                null,
                () => issueOtp(),
              )
            : issueOtp(),
        seed,
      ),
    );
  }

  function otpVerifyStep(
    name: string,
    matches: boolean,
    seed?: () => Promise<void>,
    refuseCondition?: string | null,
  ) {
    it(name, async () => {
      const exec = () =>
        replay(
          name,
          { service: 'OtpService', method: 'verifyOtp', matches },
          () =>
            outcome(() => otp.verifyOtp(ADDRESS, matches ? CODE : '654321')),
          seed,
        );
      if (refuseCondition !== undefined) {
        await withRefusedWrites(
          pool,
          schema,
          'email_otp_verifications',
          refuseCondition,
          exec,
        );
      } else {
        await exec();
      }
    });
  }

  otpIssueStep('01-otp-issue-new', () =>
    seedOtp({ email: OTHER_ADDRESS, lockedUntil: at(MINUTE) }, OTHER),
  );
  otpIssueStep('02-otp-resend-at-cooldown', () =>
    seedOtp({
      attempts: 4,
      otpHash: 'prior-code-fixture',
      failedTotal: 7,
      expiresAt: at(FIVE_MINUTES - MINUTE),
    }),
  );
  otpIssueStep('03-otp-resend-before-cooldown', () =>
    seedOtp({
      expiresAt: at(FIVE_MINUTES - MINUTE + 1),
    }),
  );
  otpIssueStep('04-otp-send-locked', () =>
    seedOtp({
      expiresAt: at(-1),
      lockedUntil: at(MINUTE),
      failedTotal: 15,
    }),
  );
  otpIssueStep('05-otp-send-clears-served-lock', () =>
    seedOtp({
      expiresAt: NOW,
      lockedUntil: NOW,
      failedTotal: 15,
      attempts: 5,
    }),
  );
  otpIssueStep('06-otp-send-write-error', undefined, true);

  otpVerifyStep('07-otp-verify-valid', true, () =>
    seedOtp({ failedTotal: 8, attempts: 2, lockedUntil: at(-1) }),
  );
  otpVerifyStep('08-otp-verify-wrong', false, () =>
    seedOtp({
      failedTotal: 13,
      attempts: 3,
    }),
  );
  otpVerifyStep('09-otp-verify-locks-at-total-limit', false, () =>
    seedOtp({
      failedTotal: 14,
      attempts: 3,
    }),
  );
  otpVerifyStep('10-otp-verify-no-row', true);
  otpVerifyStep('11-otp-verify-another-address', true, () =>
    seedOtp({ email: OTHER_ADDRESS }),
  );
  otpVerifyStep('12-otp-verify-at-expiry', true, () =>
    seedOtp({ expiresAt: NOW }),
  );
  otpVerifyStep('13-otp-verify-already-verified', true, () =>
    seedOtp({ verified: true }),
  );
  otpVerifyStep('14-otp-verify-at-attempt-limit', true, () =>
    seedOtp({ attempts: 5 }),
  );
  otpVerifyStep('15-otp-verify-locked', true, () =>
    seedOtp({
      expiresAt: at(-1),
      lockedUntil: at(MINUTE),
    }),
  );

  const issueInput = {
    userId: MEMBER.toHexString(),
    purpose: 'phone_change',
    method: 'phone_code',
    subject: SUBJECT,
  } as const;
  for (const [name, refuseWrites] of [
    ['16-proof-issue', false],
    ['17-proof-issue-write-error', true],
  ] as const) {
    it(name, async () => {
      const exec = () =>
        replay(name, { service: 'ReauthProofService', method: 'issue' }, () =>
          outcome(async () => {
            const randomBytes = crypto.randomBytes;
            jest
              .spyOn(crypto, 'randomBytes')
              .mockImplementation(((
                size: number,
                callback?: Parameters<typeof randomBytes>[1],
              ) =>
                callback
                  ? randomBytes(size, callback)
                  : size === 32
                    ? Buffer.alloc(32, 7)
                    : randomBytes(size)) as typeof randomBytes);
            const result = await proofs.issue(issueInput);
            return {
              issued:
                result.proof === Buffer.alloc(32, 7).toString('base64url'),
              expiresAt: result.expiresAt,
            };
          }),
        );
      if (refuseWrites) {
        await withRefusedWrites(pool, schema, 'reauth_proofs', null, exec);
      } else {
        await exec();
      }
    });
  }

  function proofStep(
    name: string,
    input: Partial<ConsumeInput> = {},
    seed?: () => Promise<void>,
    refuseWrites = false,
  ) {
    it(name, () =>
      replay(
        name,
        { service: 'ReauthProofService', method: 'consume' },
        () =>
          refuseWrites
            ? withRefusedWrites(pool, schema, 'reauth_proofs', null, () =>
                outcome(() => consumeProof(input)),
              )
            : outcome(() => consumeProof(input)),
        seed,
      ),
    );
  }

  proofStep(
    '18-proof-consume-at-issued-after',
    { issuedAfter: at(-MINUTE), subject: ' MEMBER-SUBJECT-FIXTURE ' },
    () => seedProof(),
  );
  proofStep(
    '19-proof-consume-subject-mismatch',
    { subject: 'different-subject-fixture' },
    () => seedProof(),
  );
  proofStep('20-proof-consume-spent', {}, () =>
    seedProof({ status: 'consumed', consumed_at: at(-1) }),
  );
  proofStep('21-proof-consume-at-expiry', {}, () =>
    seedProof({ expires_at: NOW }),
  );
  proofStep(
    '22-proof-consume-before-issued-after',
    { issuedAfter: at(-MINUTE + 1) },
    () => seedProof(),
  );
  proofStep('23-proof-consume-wrong-member', {}, () =>
    seedProof({ user_id: OTHER }),
  );
  proofStep('24-proof-consume-wrong-purpose', {}, () =>
    seedProof({ purpose: 'email_change' }),
  );
  proofStep(
    '25-proof-consume-wrong-proof',
    { proof: 'different-proof-fixture' },
    () => seedProof(),
  );
  proofStep(
    '26-proof-consume-bad-member-id',
    { userId: 'invalid-member-id' },
    () => seedProof(),
  );
  proofStep('27-proof-consume-blank', { proof: '  ' }, () => seedProof());
  proofStep('28-proof-consume-missing', {});
  proofStep('29-proof-consume-write-error', {}, () => seedProof(), true);

  proofStep(
    '39-proof-consume-invalid-issued-after',
    {
      issuedAfter: new Date(NaN),
      proof: ` ${PROOF} `,
    },
    () => seedProof({ method: 'password' }),
  );

  it('41-otp-verify-write-error', () =>
    replay(
      '41-otp-verify-write-error',
      { service: 'OtpService', method: 'verifyOtp' },
      () =>
        withRefusedWrites(pool, schema, 'email_otp_verifications', null, () =>
          outcome(() => otp.verifyOtp(ADDRESS, CODE)),
        ),
      () => seedOtp(),
    ));

  it('42-otp-verify-final-write-error', () =>
    replay(
      '42-otp-verify-final-write-error',
      { service: 'OtpService', method: 'verifyOtp', matches: true },
      () =>
        withRefusedWrites(
          pool,
          schema,
          'email_otp_verifications',
          'NEW.verified = true',
          () => outcome(() => otp.verifyOtp(ADDRESS, CODE)),
        ),
      () => seedOtp({ failedTotal: 2 }),
    ));

  it.each([
    {
      name: '44-otp-verify-counter-write-error',
      whenCondition: 'NEW.failed_total > 13',
      failedTotal: 13,
    },
    {
      name: '45-otp-verify-lock-write-error',
      whenCondition: 'NEW.locked_until IS NOT NULL',
      failedTotal: 14,
    },
  ])('$name', ({ name, whenCondition, failedTotal }) =>
    replay(
      name,
      { service: 'OtpService', method: 'verifyOtp', matches: false },
      () =>
        withRefusedWrites(
          pool,
          schema,
          'email_otp_verifications',
          whenCondition,
          () => outcome(() => otp.verifyOtp(ADDRESS, '654321')),
        ),
      () => seedOtp({ failedTotal, attempts: 3 }),
    ),
  );

  it.each([
    [
      'email_otp_verifications',
      ['uniq_email_otp_email', 'ttl_email_otp_expires_at'],
    ],
    [
      'reauth_proofs',
      ['uniq_reauth_proof_hash', 'ttl_reauth_proof_expires_at'],
    ],
  ])(
    '%s has its PostgreSQL uniqueness and expiry indexes',
    async (table, expected) => {
      const res = await pool.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 ORDER BY indexname`,
        [schema, table],
      );
      const names = res.rows.map((r) => r.indexname);
      for (const indexName of expected) {
        expect(names).toContain(indexName);
      }
    },
  );

  it('spends one proof once under concurrent calls', async () => {
    await seedProof();
    const results = await Promise.all(
      Array.from({ length: 8 }, () => consumeProof()),
    );
    expect(results.filter((result) => result.ok)).toEqual([
      { ok: true, method: 'phone_code' },
    ]);
    expect(results.filter((result) => !result.ok)).toEqual(
      Array.from({ length: 7 }, () => ({ ok: false, reason: 'PROOF_INVALID' })),
    );
    const rowRes = await pool.query<{
      status: string;
      consumed_at: Date | null;
    }>(
      `SELECT status, consumed_at FROM "${schema}".reauth_proofs WHERE id = $1`,
      [MEMBER.toHexString()],
    );
    expect(rowRes.rows[0]).toMatchObject({
      status: 'consumed',
      consumed_at: NOW,
    });
  });

  it('reserves no more than the per-code guess budget under concurrent calls', async () => {
    await seedOtp({ attempts: 4, failedTotal: 10 });
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => otp.verifyOtp(ADDRESS, '654321')),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toEqual([
      { status: 'fulfilled', value: false },
    ]);
    for (const result of results) {
      if (result.status === 'rejected') {
        expect(result.reason.message).toBe(
          'Maximum verification attempts exceeded. Please request a new OTP.',
        );
      }
    }
    const rowRes = await pool.query<{
      attempts: number;
      failed_total: number;
      verified: boolean;
    }>(
      `SELECT attempts, failed_total, verified FROM "${schema}".email_otp_verifications WHERE id = $1`,
      [MEMBER.toHexString()],
    );
    expect(rowRes.rows[0]).toMatchObject({
      attempts: 5,
      failed_total: 11,
      verified: false,
    });
  });
});
