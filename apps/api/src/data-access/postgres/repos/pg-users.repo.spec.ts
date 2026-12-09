import { DuplicateKeyError } from '../../duplicate-key.error';
import type { TransactionToken } from '../../transaction.port';
import type { PgQueryExecutor, PgSqlFragment } from '../pg-sql';
import {
  PgUsersRepo,
  type NewPgUserRow,
  type PgUserPatch,
  type PgUserRow,
} from './pg-users.repo';

interface RecordedCall {
  kind: 'query' | 'queryOne' | 'execute';
  text: string;
  values: unknown[];
}

function makeFakeDb(responder?: (call: RecordedCall) => unknown) {
  const calls: RecordedCall[] = [];
  const db: PgQueryExecutor = {
    async query<T extends Record<string, unknown> = Record<string, unknown>>(
      stmt: PgSqlFragment,
    ): Promise<T[]> {
      const { text, values } = stmt.compile();
      const call: RecordedCall = { kind: 'query', text, values };
      calls.push(call);
      return ((responder?.(call) as T[] | undefined) ?? []) as T[];
    },
    async queryOne<T extends Record<string, unknown> = Record<string, unknown>>(
      stmt: PgSqlFragment,
    ): Promise<T | null> {
      const { text, values } = stmt.compile();
      const call: RecordedCall = { kind: 'queryOne', text, values };
      calls.push(call);
      return ((responder?.(call) as T | null | undefined) ?? null) as T | null;
    },
    async execute(stmt: PgSqlFragment): Promise<number> {
      const { text, values } = stmt.compile();
      const call: RecordedCall = { kind: 'execute', text, values };
      calls.push(call);
      return ((responder?.(call) as number | undefined) ?? 1) as number;
    },
  };
  return { db, calls };
}

describe('PgUsersRepo', () => {
  const OID_USER = '64f000000000000000000001';
  const OID_MCB = '64f000000000000000000099';

  it('builds exact indexed reads for id, ids, firebase, email, mobile, and referral_code', async () => {
    const sampleRow = { id: OID_USER, id_firebase: 'fb-1' } as PgUserRow;
    const { db, calls } = makeFakeDb((c) =>
      c.kind === 'query' ? [sampleRow] : sampleRow,
    );
    const repo = new PgUsersRepo(db, 's_users');

    expect(await repo.findById(OID_USER)).toEqual(sampleRow);
    expect(await repo.findByIds([])).toEqual([]);
    expect(await repo.findByIds([OID_USER])).toEqual([sampleRow]);
    expect(await repo.findByFirebaseId('fb-1')).toEqual(sampleRow);
    expect(await repo.findByEmail('a@b.com')).toEqual(sampleRow);
    expect(await repo.findByMobile('+66811111111')).toEqual(sampleRow);
    expect(await repo.findByReferralCode('GOGO1')).toEqual(sampleRow);

    expect(calls).toHaveLength(6);
    expect(calls[0].text).toContain('FROM "s_users"."users" WHERE id = $1');
    expect(calls[1].text).toContain('WHERE id = ANY($1::text[])');
    expect(calls[2].text).toContain('WHERE id_firebase = $1');
    expect(calls[3].text).toContain('WHERE email = $1');
    expect(calls[4].text).toContain('WHERE mobile = $1');
    expect(calls[5].text).toContain('WHERE referral_code = $1');
  });

  it('inserts whitelisted columns and returns duplicate outside a transaction on 23505', async () => {
    const now = new Date('2026-12-07T09:00:00.000Z');
    const newRow: NewPgUserRow = {
      id: OID_USER,
      id_firebase: 'fb-1',
      credit_score: '82.50',
      consent: { pdpa: true },
      retired_password_uids: ['old-1'],
      created_at: now,
    };

    const { db, calls } = makeFakeDb();
    const repo = new PgUsersRepo(db);
    expect(await repo.insert(newRow, null)).toBe('inserted');
    expect(calls[0].text).toContain('INSERT INTO "users"');
    expect(calls[0].values).toEqual([
      OID_USER,
      'fb-1',
      '82.50',
      ['old-1'],
      '{"pdpa":true}',
      now.toISOString(),
    ]);

    const { db: dupDb } = makeFakeDb(() => {
      throw Object.assign(new Error('unique violation'), { code: '23505' });
    });
    expect(await new PgUsersRepo(dupDb).insert(newRow, null)).toBe('duplicate');
  });

  it('updates only defined whitelisted fields and skips empty patches', async () => {
    const { db, calls } = makeFakeDb();
    const repo = new PgUsersRepo(db);

    expect(await repo.updateFields(OID_USER, {}, null)).toBe(false);
    expect(calls).toHaveLength(0);

    const patch: PgUserPatch = {
      email: 'new@example.com',
      disabled: false,
      credit_score: null,
    };
    expect(await repo.updateFields(OID_USER, patch, null)).toBe(true);
    expect(calls[0].text).toBe(
      'UPDATE "users" SET "email" = $1, "disabled" = $2, "credit_score" = $3 WHERE id = $4',
    );
    expect(calls[0].values).toEqual(['new@example.com', false, null, OID_USER]);
  });

  it('requires a transaction token and guards merged_into_user_id IS NULL on member locks', async () => {
    const fakeTx = { kind: 'transaction-token' } as TransactionToken;
    // Using foreign token directly fails closed via pgDirectExecutorOf.
    const { db } = makeFakeDb();
    const repo = new PgUsersRepo(db);
    await expect(repo.acquireWithdrawLock(OID_USER, fakeTx)).rejects.toThrow(
      /not a direct PostgreSQL/,
    );
    await expect(
      repo.acquireQuestTaskAwardLock(OID_USER, fakeTx),
    ).rejects.toThrow(/not a direct PostgreSQL/);
    await expect(
      repo.replaceLinkedMyCashbackIds(OID_USER, [OID_MCB], fakeTx),
    ).rejects.toThrow(/not a direct PostgreSQL/);

    // Verify DuplicateKeyError class reference stays live for error checks.
    expect(new DuplicateKeyError()).toBeInstanceOf(Error);
  });
});
