import path from 'node:path';

import { HttpException } from '@nestjs/common';
import mongoose, { Types, type ClientSession, type Model } from 'mongoose';
import type { PoolClient } from 'pg';

import { pgSql, pgTable, toPgExecutor } from 'src/data-access/postgres/pg-sql';
import { postgresTestSkipReason } from 'src/test-support/local-postgres';

import {
  MergedAccountUnresolvedError,
  rawMergeLinkLoader,
} from './merged-account';
import { mergedKeyOwners, refuseIfMerged } from './merged-account-lock';
import { writeAdjudicatedLink } from './mycashback-link-subject';
import type { User } from './schemas/user.schema';
import {
  assertAllRecordedStepsReplayed,
  hexOf,
  readRecordedJson,
  startUserPg,
  truncateUserPgTables,
  type UserPgContext,
} from './testing/user.recorded.postgres.kit';

const skipReason = postgresTestSkipReason();
const describePg = skipReason === null ? describe : describe.skip;

const RECORDED_DIR = path.join(
  __dirname,
  '../test-support/recorded/user-p9-session-helpers',
);

const NOW = new Date('2026-12-05T05:00:00.000Z');
const BEFORE = new Date('2026-12-01T05:00:00.000Z');
const LATER = new Date('2026-12-05T06:00:00.000Z');

function fixtureId(n: number): Types.ObjectId {
  return new Types.ObjectId(`639909${n.toString(16).padStart(18, '0')}`);
}

const NEVER = fixtureId(1);
const NULL_POINTER = fixtureId(2);
const CLOSED = fixtureId(3);
const KEPT = fixtureId(0xfa);
const UPPER = fixtureId(5);
const TEXT = fixtureId(6);
const BLANK = fixtureId(7);
const NUMBER = fixtureId(8);
const OBJECT = fixtureId(9);
const C1 = fixtureId(10);
const C2 = fixtureId(11);
const C3 = fixtureId(12);
const Y1 = fixtureId(13);
const Y2 = fixtureId(14);
const DANGLING = fixtureId(15);
const MISSING = fixtureId(16);
const NO_ROW = fixtureId(17);
const M1 = fixtureId(18);
const M2 = fixtureId(19);
const CHAIN = Array.from({ length: 10 }, (_, index) => fixtureId(20 + index));
const L_NONE = fixtureId(40);
const L_NULL = fixtureId(41);
const L_EMPTY = fixtureId(42);
const L_HELD = fixtureId(43);
const L_ERASED = fixtureId(44);
const L_DELETING = fixtureId(45);
const L_ZERO = fixtureId(46);
const ACCOUNT_A = fixtureId(50);
const ACCOUNT_B = fixtureId(51);
const ACCOUNT_C = fixtureId(52);
const LINKED_BY = 'admin:p9-recorder';

const LABELS = new Map<string, string>(
  Object.entries({
    NEVER,
    NULL_POINTER,
    CLOSED,
    KEPT,
    UPPER,
    TEXT,
    BLANK,
    NUMBER,
    OBJECT,
    C1,
    C2,
    C3,
    Y1,
    Y2,
    DANGLING,
    MISSING,
    NO_ROW,
    M1,
    M2,
    L_NONE,
    L_NULL,
    L_EMPTY,
    L_HELD,
    L_ERASED,
    L_DELETING,
    L_ZERO,
    ACCOUNT_A,
    ACCOUNT_B,
    ACCOUNT_C,
    ...Object.fromEntries(CHAIN.map((id, index) => [`D${index}`, id])),
  }).map(([label, id]) => [id.toHexString(), label]),
);

function labelOf(id: Types.ObjectId): string {
  return LABELS.get(id.toHexString()) ?? id.toHexString();
}

const { BSON } = mongoose.mongo;

function answerJson(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  return (
    BSON.EJSON.serialize({ value }, { relaxed: false }) as {
      value: unknown;
    }
  ).value;
}

function errorJson(error: unknown): Record<string, unknown> {
  if (error instanceof HttpException) {
    return {
      class: error.constructor.name,
      status: error.getStatus(),
      response: error.getResponse(),
      message: error.message,
    };
  }
  if (error instanceof MergedAccountUnresolvedError) {
    return {
      class: error.name,
      reason: error.reason,
      at: error.at,
      message: error.message,
    };
  }
  const err = error as { name?: string; code?: unknown; message?: string };
  return {
    class: err.name ?? 'Error',
    code: err.code ?? null,
    message: err.message ?? '',
  };
}

async function outcome(run: () => Promise<unknown>): Promise<unknown> {
  try {
    return { answer: answerJson(await run()) };
  } catch (error) {
    return { error: errorJson(error) };
  }
}

type PgSession =
  | {
      kind: 'tx';
      client: PoolClient;
      abortTransaction: () => Promise<void>;
      commitTransaction: () => Promise<void>;
    }
  | { kind: 'idle' };

type SeedUserRow = {
  _id: Types.ObjectId;
  username?: string;
  merged_into_user_id?: unknown;
  merged_account_ids?: Types.ObjectId[];
  mycashback_linked_ids?: Types.ObjectId[] | null;
  mycashback_linked_at?: Date;
  mycashback_linked_by?: string;
  anonymized_at?: unknown;
  deletion_requested_at?: Date | null;
};

function seedRows(): SeedUserRow[] {
  return [
    { _id: NEVER, username: 'never merged' },
    { _id: NULL_POINTER, merged_into_user_id: null },
    { _id: CLOSED, merged_into_user_id: KEPT },
    { _id: KEPT, merged_account_ids: [CLOSED] },
    { _id: UPPER, merged_into_user_id: KEPT.toHexString().toUpperCase() },
    { _id: TEXT, merged_into_user_id: 'not-an-id' },
    { _id: BLANK, merged_into_user_id: '' },
    { _id: NUMBER, merged_into_user_id: 42 },
    { _id: OBJECT, merged_into_user_id: { x: 1 } },
    { _id: C1, merged_into_user_id: C2 },
    { _id: C2, merged_into_user_id: C3 },
    { _id: C3 },
    { _id: Y1, merged_into_user_id: Y2 },
    { _id: Y2, merged_into_user_id: Y1 },
    { _id: DANGLING, merged_into_user_id: MISSING },
    { _id: M1, merged_into_user_id: M2 },
    { _id: M2, merged_into_user_id: 'not-an-id' },
    ...CHAIN.map((id, index) =>
      index < CHAIN.length - 1
        ? { _id: id, merged_into_user_id: CHAIN[index + 1] }
        : { _id: id },
    ),
    { _id: L_NONE, username: 'no link field' },
    { _id: L_NULL, mycashback_linked_ids: null },
    { _id: L_EMPTY, mycashback_linked_ids: [] },
    {
      _id: L_HELD,
      mycashback_linked_ids: [ACCOUNT_A],
      mycashback_linked_at: BEFORE,
      mycashback_linked_by: 'admin:earlier',
    },
    { _id: L_ERASED, anonymized_at: BEFORE, deletion_requested_at: null },
    { _id: L_DELETING, deletion_requested_at: BEFORE, anonymized_at: null },
    { _id: L_ZERO, anonymized_at: 0 },
  ];
}

describePg('P9 session helpers on PostgreSQL 19 (#6399 Part 9 / #6424)', () => {
  jest.setTimeout(90_000);
  let ctx: UserPgContext;
  const replayed = new Set<string>();
  const openTransactions: PgSession[] = [];
  const refuseReadIds = new Set<string>();
  let failWrites = false;

  function execFor(session?: ClientSession | PgSession | null) {
    const s = session as unknown as PgSession | undefined | null;
    if (s && s.kind === 'tx') {
      return toPgExecutor(s.client);
    }
    return toPgExecutor(ctx.pool);
  }

  function makePgUserModel(
    opts: { refuseReads?: boolean; refuseWrites?: boolean } = {},
  ) {
    const usersTbl = pgTable('users', ctx.schema);
    const linksTbl = pgTable('user_mycashback_links', ctx.schema);

    async function runFindOne(
      filter: Record<string, unknown>,
      session?: ClientSession | PgSession | null,
    ): Promise<Record<string, unknown> | null> {
      const idHex = hexOf(filter._id as Types.ObjectId | string);
      if (opts.refuseReads && refuseReadIds.has(idHex)) {
        throw new Error('synthetic read failure');
      }
      const exec = execFor(session);
      const rows = await exec.query<{
        id: string;
        merged_into_user_id: string | null;
        merged_into_user_id_raw: unknown;
        anonymized_at: Date | null;
        anonymized_at_raw: unknown;
        deletion_requested_at: Date | null;
        stored_null_keys: string[] | null;
      }>(
        pgSql`SELECT id, merged_into_user_id, merged_into_user_id_raw,
                       anonymized_at, anonymized_at_raw, deletion_requested_at,
                       stored_null_keys
                FROM ${usersTbl}
                WHERE id = ${idHex}
                LIMIT 1`,
      );
      const row = rows[0];
      if (!row) return null;
      const out: Record<string, unknown> = {
        _id: new Types.ObjectId(row.id),
      };
      const nullKeys = new Set(row.stored_null_keys ?? []);
      if (
        row.merged_into_user_id_raw !== null &&
        row.merged_into_user_id_raw !== undefined
      ) {
        out.merged_into_user_id = row.merged_into_user_id_raw;
      } else if (row.merged_into_user_id !== null) {
        out.merged_into_user_id = new Types.ObjectId(row.merged_into_user_id);
      } else if (nullKeys.has('merged_into_user_id')) {
        out.merged_into_user_id = null;
      }

      if (
        row.anonymized_at_raw !== null &&
        row.anonymized_at_raw !== undefined
      ) {
        out.anonymized_at = row.anonymized_at_raw;
      } else if (row.anonymized_at !== null) {
        out.anonymized_at = row.anonymized_at;
      } else if (nullKeys.has('anonymized_at')) {
        out.anonymized_at = null;
      }

      if (row.deletion_requested_at !== null) {
        out.deletion_requested_at = row.deletion_requested_at;
      } else if (nullKeys.has('deletion_requested_at')) {
        out.deletion_requested_at = null;
      }
      return out;
    }

    const model = {
      findById(
        id: unknown,
        projection?: unknown,
        options?: { session?: ClientSession | null; lean?: boolean },
      ) {
        return this.findOne({ _id: id }, projection, options);
      },
      findOne(
        filter: Record<string, unknown>,
        _projection?: unknown,
        options?: { session?: ClientSession | null; lean?: boolean },
      ) {
        let activeSession = options?.session ?? null;
        const run = () => runFindOne(filter, activeSession);
        const query = {
          select: () => query,
          session: (s: ClientSession | null) => {
            activeSession = s;
            return query;
          },
          lean: () => query,
          exec: () => run(),
          then: (
            onOk?: (v: unknown) => unknown,
            onErr?: (e: unknown) => unknown,
          ) => run().then(onOk, onErr),
        };
        return query;
      },
      updateOne(
        filter: Record<string, unknown>,
        update: {
          $set?: {
            mycashback_linked_ids?: Types.ObjectId[];
            mycashback_linked_at?: Date;
            mycashback_linked_by?: string;
          };
        },
        options?: { session?: ClientSession | null },
      ) {
        const run = async () => {
          if (opts.refuseWrites || failWrites) {
            throw new Error('synthetic write failure');
          }
          const userHex = hexOf(filter._id as Types.ObjectId | string);
          const accountHex = hexOf(update.$set!.mycashback_linked_ids![0]);
          const linkedAt = update.$set!.mycashback_linked_at ?? new Date();
          const linkedBy = update.$set!.mycashback_linked_by ?? LINKED_BY;
          const s = options?.session as unknown as PgSession | undefined | null;

          const runInExec = async (exec: ReturnType<typeof toPgExecutor>) => {
            const locked = await exec.query<{ id: string }>(
              pgSql`SELECT u.id
                      FROM ${usersTbl} u
                      WHERE u.id = ${userHex}
                        AND u.anonymized_at IS NULL
                        AND u.anonymized_at_raw IS NULL
                        AND u.deletion_requested_at IS NULL
                      FOR UPDATE`,
            );
            if (!locked[0]) return { matchedCount: 0 };
            const existingLink = await exec.query<{ user_id: string }>(
              pgSql`SELECT user_id FROM ${linksTbl} WHERE user_id = ${userHex} LIMIT 1`,
            );
            if (existingLink[0]) return { matchedCount: 0 };
            await exec.execute(
              pgSql`INSERT INTO ${linksTbl} (user_id, array_index, mycashback_id)
                      VALUES (${userHex}, 0, ${accountHex})`,
            );
            await exec.execute(
              pgSql`UPDATE ${usersTbl}
                      SET mycashback_linked_at = ${linkedAt},
                          mycashback_linked_by = ${linkedBy}
                      WHERE id = ${userHex}`,
            );
            return { matchedCount: 1 };
          };

          if (s && s.kind === 'tx') {
            return runInExec(toPgExecutor(s.client));
          }
          const client = await ctx.pool.connect();
          try {
            await client.query('BEGIN');
            const res = await runInExec(toPgExecutor(client));
            await client.query('COMMIT');
            return res;
          } catch (error) {
            await client.query('ROLLBACK');
            throw error;
          } finally {
            client.release();
          }
        };
        return {
          exec: () => run(),
          then: (
            onOk?: (v: unknown) => unknown,
            onErr?: (e: unknown) => unknown,
          ) => run().then(onOk, onErr),
        };
      },
    };

    return model as unknown as Pick<
      Model<User>,
      'findOne' | 'findById' | 'updateOne'
    >;
  }

  let usersModel: Pick<Model<User>, 'findOne' | 'findById' | 'updateOne'>;
  let refusingReadsModel: Pick<
    Model<User>,
    'findOne' | 'findById' | 'updateOne'
  >;
  let brokenWritesModel: Pick<
    Model<User>,
    'findOne' | 'findById' | 'updateOne'
  >;

  beforeAll(async () => {
    ctx = await startUserPg('user_p9_pg');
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
    usersModel = makePgUserModel();
    refusingReadsModel = makePgUserModel({ refuseReads: true });
    brokenWritesModel = makePgUserModel({ refuseWrites: true });
  });

  beforeEach(async () => {
    jest.setSystemTime(NOW);
    refuseReadIds.clear();
    failWrites = false;
    await truncateUserPgTables(ctx, ['user_mycashback_links', 'users']);
    const usersTbl = pgTable('users', ctx.schema);
    const linksTbl = pgTable('user_mycashback_links', ctx.schema);
    for (const row of seedRows()) {
      const id = hexOf(row._id);
      const nullKeys: string[] = [];
      let mergedUid: string | null = null;
      let mergedRaw: unknown = null;
      if ('merged_into_user_id' in row) {
        if (row.merged_into_user_id === null) {
          nullKeys.push('merged_into_user_id');
        } else if (row.merged_into_user_id instanceof Types.ObjectId) {
          mergedUid = hexOf(row.merged_into_user_id);
        } else {
          mergedRaw = row.merged_into_user_id;
        }
      }
      let anonAt: Date | null = null;
      let anonRaw: unknown = null;
      if ('anonymized_at' in row) {
        if (row.anonymized_at === null) {
          nullKeys.push('anonymized_at');
        } else if (row.anonymized_at instanceof Date) {
          anonAt = row.anonymized_at;
        } else {
          anonRaw = row.anonymized_at;
        }
      }
      let delAt: Date | null = null;
      if ('deletion_requested_at' in row) {
        if (row.deletion_requested_at === null) {
          nullKeys.push('deletion_requested_at');
        } else {
          delAt = row.deletion_requested_at;
        }
      }

      await ctx.db.execute(
        pgSql`INSERT INTO ${usersTbl} (
            id, id_firebase, username,
            merged_into_user_id, merged_into_user_id_raw,
            anonymized_at, anonymized_at_raw,
            deletion_requested_at,
            mycashback_linked_at, mycashback_linked_by,
            stored_null_keys
          ) VALUES (
            ${id}, ${id}, ${row.username ?? null},
            ${mergedUid}, ${mergedRaw === null ? null : JSON.stringify(mergedRaw)}::jsonb,
            ${anonAt}, ${anonRaw === null ? null : JSON.stringify(anonRaw)}::jsonb,
            ${delAt},
            ${row.mycashback_linked_at ?? null}, ${row.mycashback_linked_by ?? null},
            ${nullKeys.length > 0 ? nullKeys : null}::text[]
          )`,
      );

      if (row.mycashback_linked_ids && row.mycashback_linked_ids.length > 0) {
        for (let i = 0; i < row.mycashback_linked_ids.length; i += 1) {
          await ctx.db.execute(
            pgSql`INSERT INTO ${linksTbl} (user_id, array_index, mycashback_id)
                    VALUES (${id}, ${i}, ${hexOf(row.mycashback_linked_ids[i])})`,
          );
        }
      }
    }
  });

  afterEach(async () => {
    while (openTransactions.length > 0) {
      const tx = openTransactions.pop()!;
      if (tx.kind === 'tx') {
        await tx.abortTransaction();
      }
    }
  });

  afterAll(async () => {
    jest.useRealTimers();
    await ctx?.close();
    assertAllRecordedStepsReplayed(RECORDED_DIR, replayed);
  });

  async function transactionThatWrote(
    id: Types.ObjectId,
    patch: { merged_into_user_id?: Types.ObjectId; anonymized_at?: Date },
  ): Promise<ClientSession> {
    const client = await ctx.pool.connect();
    let closed = false;
    await client.query('BEGIN');
    if (patch.merged_into_user_id) {
      await client.query(
        `UPDATE "${ctx.schema}".users SET merged_into_user_id = $1 WHERE id = $2`,
        [hexOf(patch.merged_into_user_id), hexOf(id)],
      );
    }
    if (patch.anonymized_at) {
      await client.query(
        `UPDATE "${ctx.schema}".users SET anonymized_at = $1 WHERE id = $2`,
        [patch.anonymized_at, hexOf(id)],
      );
    }
    const session: PgSession = {
      kind: 'tx',
      client,
      abortTransaction: async () => {
        if (closed) return;
        closed = true;
        try {
          await client.query('ROLLBACK');
        } finally {
          client.release();
        }
      },
      commitTransaction: async () => {
        if (closed) return;
        closed = true;
        try {
          await client.query('COMMIT');
        } finally {
          client.release();
        }
      },
    };
    openTransactions.push(session);
    return session as unknown as ClientSession;
  }

  function idleSession(): ClientSession {
    return { kind: 'idle' } as unknown as ClientSession;
  }

  async function replayStep(
    name: string,
    call: Record<string, unknown>,
    run: () => Promise<unknown>,
    opts: { storeErrorStep?: boolean } = {},
  ) {
    replayed.add(`${name}.json`);
    const actualOutput = JSON.parse(JSON.stringify(await run())) as {
      error?: { status?: number };
    };
    const recorded = readRecordedJson<{
      call: unknown;
      output: { error?: { status?: number } };
    }>(RECORDED_DIR, name);

    expect(JSON.parse(JSON.stringify(call))).toStrictEqual(recorded.call);

    if (opts.storeErrorStep) {
      expect(actualOutput.error).toBeDefined();
    } else {
      expect(actualOutput).toStrictEqual(recorded.output);
    }
  }

  async function each(
    ids: Types.ObjectId[],
    call: (id: Types.ObjectId) => Promise<unknown>,
  ) {
    const out: Record<string, unknown> = {};
    for (const id of ids) out[labelOf(id)] = await outcome(() => call(id));
    return out;
  }

  // ---- S1: refuseIfMerged ----
  const refuse = (id: Types.ObjectId, with_?: ClientSession) =>
    refuseIfMerged(usersModel, id, with_);

  for (const [name, ids] of [
    ['s1-01-no-row-resolves', [NO_ROW]],
    ['s1-02-not-merged-resolves', [NEVER, NULL_POINTER]],
    ['s1-03-objectid-pointer-refuses', [CLOSED]],
    ['s1-04-hex-string-pointer-refuses', [UPPER]],
    ['s1-05-malformed-pointers-refuse', [TEXT, BLANK, NUMBER, OBJECT]],
  ] as const) {
    it(name, async () => {
      await replayStep(
        name,
        {
          helper: 'refuseIfMerged',
          members: ids.map(labelOf),
          session: 'none',
        },
        () => each([...ids], (id) => refuse(id)),
      );
    });
  }

  it('s1-06-transaction-sees-its-own-pointer-then-aborts', async () => {
    const tx = (await transactionThatWrote(NEVER, {
      merged_into_user_id: KEPT,
    })) as unknown as PgSession & ClientSession;
    await replayStep(
      's1-06-transaction-sees-its-own-pointer-then-aborts',
      {
        helper: 'refuseIfMerged',
        member: 'NEVER',
        transactionWrote: { merged_into_user_id: 'KEPT' },
        calls: ['no session', 'transaction session', 'abort'],
      },
      async () => {
        const withoutSession = await outcome(() => refuse(NEVER));
        const inTransaction = await outcome(() => refuse(NEVER, tx));
        await tx.abortTransaction();
        return { withoutSession, inTransaction };
      },
    );
    const rows = await ctx.db.query<{ merged_into_user_id: string | null }>(
      pgSql`SELECT merged_into_user_id FROM ${pgTable('users', ctx.schema)} WHERE id = ${hexOf(NEVER)}`,
    );
    expect(rows[0]?.merged_into_user_id).toBeNull();
  });

  it('s1-07-idle-session-reads-on-the-callers-session', async () => {
    const idle = idleSession();
    await replayStep(
      's1-07-idle-session-reads-on-the-callers-session',
      { helper: 'refuseIfMerged', member: 'CLOSED', session: 'idle' },
      () => outcome(() => refuse(CLOSED, idle)),
    );
  });

  it('s1-08-store-failure-rejects-unchanged', async () => {
    refuseReadIds.add(hexOf(NEVER));
    await replayStep(
      's1-08-store-failure-rejects-unchanged',
      {
        helper: 'refuseIfMerged',
        member: 'NEVER',
        store: 'users_refusing',
      },
      () => outcome(() => refuseIfMerged(refusingReadsModel, NEVER)),
      { storeErrorStep: true },
    );
  });

  // ---- S2: mergedKeyOwners ----
  const owners = (
    id: Types.ObjectId,
    with_?: ClientSession,
    model: Pick<Model<User>, 'findOne'> = usersModel,
  ) => mergedKeyOwners(model, id, with_);

  for (const [name, ids] of [
    ['s2-01-no-row-is-null', [NO_ROW]],
    ['s2-02-not-merged-is-null', [NEVER, NULL_POINTER]],
    ['s2-03-one-hop', [CLOSED]],
    ['s2-04-two-hops', [C1]],
    ['s2-05-hex-string-hop', [UPPER]],
    [
      's2-06-malformed-start-stops-at-the-member',
      [TEXT, BLANK, NUMBER, OBJECT],
    ],
    ['s2-07-malformed-mid-chain-stops-where-the-walk-stopped', [M1]],
    ['s2-08-cycle-stops-where-the-walk-stopped', [Y1]],
    ['s2-09-nine-hops-stop-at-the-cap', [CHAIN[0]]],
    ['s2-10-pointer-to-a-missing-row-stops-at-the-member', [DANGLING]],
  ] as const) {
    it(name, async () => {
      await replayStep(
        name,
        {
          helper: 'mergedKeyOwners',
          members: ids.map(labelOf),
          session: 'none',
        },
        () => each([...ids], (id) => owners(id)),
      );
    });
  }

  it('s2-11-transaction-sees-its-own-pointer', async () => {
    const tx = (await transactionThatWrote(NEVER, {
      merged_into_user_id: KEPT,
    })) as unknown as PgSession & ClientSession;
    await replayStep(
      's2-11-transaction-sees-its-own-pointer',
      {
        helper: 'mergedKeyOwners',
        member: 'NEVER',
        transactionWrote: { merged_into_user_id: 'KEPT' },
        calls: ['no session', 'transaction session', 'abort'],
      },
      async () => {
        const withoutSession = await outcome(() => owners(NEVER));
        const inTransaction = await outcome(() => owners(NEVER, tx));
        await tx.abortTransaction();
        return { withoutSession, inTransaction };
      },
    );
  });

  it('s2-12-idle-session-reads-on-the-callers-session', async () => {
    const idle = idleSession();
    await replayStep(
      's2-12-idle-session-reads-on-the-callers-session',
      { helper: 'mergedKeyOwners', member: 'C1', session: 'idle' },
      () => outcome(() => owners(C1, idle)),
    );
  });

  it('s2-13-store-failure-on-the-second-read-rejects', async () => {
    refuseReadIds.add(hexOf(KEPT));
    await replayStep(
      's2-13-store-failure-on-the-second-read-rejects',
      {
        helper: 'mergedKeyOwners',
        member: 'CLOSED',
        store: 'users_refusing',
        refused: ['KEPT'],
      },
      () => outcome(() => owners(CLOSED, undefined, refusingReadsModel)),
      { storeErrorStep: true },
    );
  });

  it('s2-14-store-failure-on-the-first-read-rejects', async () => {
    refuseReadIds.add(hexOf(CLOSED));
    await replayStep(
      's2-14-store-failure-on-the-first-read-rejects',
      {
        helper: 'mergedKeyOwners',
        member: 'CLOSED',
        store: 'users_refusing',
        refused: ['CLOSED'],
      },
      () => outcome(() => owners(CLOSED, undefined, refusingReadsModel)),
      { storeErrorStep: true },
    );
  });

  // ---- S3: rawMergeLinkLoader (merged-account.ts) ----
  for (const [name, ids] of [
    ['s3-01-no-row-is-null', [NO_ROW]],
    ['s3-02-not-merged-rows-as-stored', [NEVER, NULL_POINTER]],
    ['s3-03-objectid-pointer-as-stored', [CLOSED]],
    [
      's3-04-hex-and-malformed-pointers-as-stored',
      [UPPER, TEXT, BLANK, NUMBER, OBJECT],
    ],
  ] as const) {
    it(name, async () => {
      await replayStep(
        name,
        {
          helper: 'rawMergeLinkLoader',
          members: ids.map(labelOf),
          session: 'none',
        },
        () => each([...ids], (id) => rawMergeLinkLoader(usersModel)(id)),
      );
    });
  }

  it('s3-05-transaction-sees-its-own-pointer', async () => {
    const tx = (await transactionThatWrote(NEVER, {
      merged_into_user_id: KEPT,
    })) as unknown as PgSession & ClientSession;
    await replayStep(
      's3-05-transaction-sees-its-own-pointer',
      {
        helper: 'rawMergeLinkLoader',
        member: 'NEVER',
        transactionWrote: { merged_into_user_id: 'KEPT' },
        calls: ['no session', 'transaction session', 'abort'],
      },
      async () => {
        const withoutSession = await outcome(() =>
          rawMergeLinkLoader(usersModel)(NEVER),
        );
        const inTransaction = await outcome(() =>
          rawMergeLinkLoader(usersModel, tx)(NEVER),
        );
        await tx.abortTransaction();
        return { withoutSession, inTransaction };
      },
    );
  });

  it('s3-06-idle-session-and-null-session', async () => {
    const idle = idleSession();
    await replayStep(
      's3-06-idle-session-and-null-session',
      {
        helper: 'rawMergeLinkLoader',
        member: 'CLOSED',
        calls: ['idle session', 'null session'],
      },
      async () => ({
        idleSession: await outcome(() =>
          rawMergeLinkLoader(usersModel, idle)(CLOSED),
        ),
        nullSession: await outcome(() =>
          rawMergeLinkLoader(usersModel, null)(CLOSED),
        ),
      }),
    );
  });

  it('s3-07-store-failure-rejects', async () => {
    refuseReadIds.add(hexOf(CLOSED));
    await replayStep(
      's3-07-store-failure-rejects',
      {
        helper: 'rawMergeLinkLoader',
        member: 'CLOSED',
        store: 'users_refusing',
      },
      () => outcome(() => rawMergeLinkLoader(refusingReadsModel)(CLOSED)),
      { storeErrorStep: true },
    );
  });

  // ---- S4: writeAdjudicatedLink ----
  const link = (
    userId: Types.ObjectId,
    accountId: Types.ObjectId,
    with_?: ClientSession,
    model: Pick<Model<User>, 'updateOne' | 'findOne'> = usersModel,
  ) =>
    writeAdjudicatedLink(model, {
      userId,
      accountId,
      linkedBy: LINKED_BY,
      ...(with_ ? { session: with_ } : {}),
    });

  for (const [name, member, account, isDuplicateIndex] of [
    ['s4-01-links-a-member-with-no-link-field', L_NONE, ACCOUNT_B, false],
    ['s4-02-links-a-member-with-a-null-link', L_NULL, ACCOUNT_B, false],
    ['s4-03-links-a-member-with-an-empty-link', L_EMPTY, ACCOUNT_B, false],
    ['s4-04-member-already-linked-gained-a-link', L_HELD, ACCOUNT_B, false],
    ['s4-05-erased-member-is-refused', L_ERASED, ACCOUNT_B, false],
    ['s4-06-deleting-member-is-refused', L_DELETING, ACCOUNT_B, false],
    ['s4-07-no-row-answers-user-gained-link', NO_ROW, ACCOUNT_B, false],
    [
      's4-08-account-held-by-another-member-is-rejected-by-the-index',
      L_NONE,
      ACCOUNT_A,
      true,
    ],
    [
      's4-17-re-read-answers-the-stored-value-not-a-cast',
      L_ZERO,
      ACCOUNT_B,
      false,
    ],
  ] as const) {
    it(name, async () => {
      await replayStep(
        name,
        {
          helper: 'writeAdjudicatedLink',
          member: labelOf(member),
          account: labelOf(account),
          linkedBy: LINKED_BY,
          session: 'none',
        },
        () => outcome(() => link(member, account)),
        { storeErrorStep: isDuplicateIndex },
      );
    });
  }

  it('s4-09-same-call-twice-links-once', async () => {
    await replayStep(
      's4-09-same-call-twice-links-once',
      {
        helper: 'writeAdjudicatedLink',
        member: 'L_NONE',
        account: 'ACCOUNT_B',
        calls: [NOW.toISOString(), LATER.toISOString()],
      },
      async () => {
        const first = await outcome(() => link(L_NONE, ACCOUNT_B));
        jest.setSystemTime(LATER);
        const second = await outcome(() => link(L_NONE, ACCOUNT_B));
        return { first, second };
      },
    );
  });

  for (const [name, end] of [
    ['s4-10-abort-rolls-the-link-and-marker-back', 'abort'],
    ['s4-11-commit-keeps-the-link-and-marker', 'commit'],
  ] as const) {
    it(name, async () => {
      const tx = (await transactionThatWrote(
        NEVER,
        {},
      )) as unknown as PgSession & ClientSession;
      await replayStep(
        name,
        {
          helper: 'writeAdjudicatedLink',
          member: 'L_NONE',
          account: 'ACCOUNT_B',
          transactionWrote: { marker: true },
          calls: ['transaction session', end],
        },
        async () => {
          const answer = await outcome(() => link(L_NONE, ACCOUNT_B, tx));
          if (end === 'abort') await tx.abortTransaction();
          else await tx.commitTransaction();
          return answer;
        },
      );
    });
  }

  it('s4-12-re-read-in-the-transaction-sees-its-own-erasure', async () => {
    const tx = (await transactionThatWrote(L_NONE, {
      anonymized_at: BEFORE,
    })) as unknown as PgSession & ClientSession;
    await replayStep(
      's4-12-re-read-in-the-transaction-sees-its-own-erasure',
      {
        helper: 'writeAdjudicatedLink',
        member: 'L_NONE',
        account: 'ACCOUNT_B',
        transactionWrote: { anonymized_at: BEFORE.toISOString() },
        calls: ['transaction session', 'abort'],
      },
      async () => {
        const answer = await outcome(() => link(L_NONE, ACCOUNT_B, tx));
        await tx.abortTransaction();
        return answer;
      },
    );
  });

  it('s4-13-idle-session-writes-on-the-callers-session', async () => {
    const idle = idleSession();
    await replayStep(
      's4-13-idle-session-writes-on-the-callers-session',
      {
        helper: 'writeAdjudicatedLink',
        members: ['L_NONE', 'L_HELD'],
        account: 'ACCOUNT_B',
        session: 'idle',
      },
      async () => ({
        L_NONE: await outcome(() => link(L_NONE, ACCOUNT_B, idle)),
        L_HELD: await outcome(() => link(L_HELD, ACCOUNT_B, idle)),
      }),
    );
  });

  it('s4-14-two-links-at-once-one-wins', async () => {
    await replayStep(
      's4-14-two-links-at-once-one-wins',
      {
        helper: 'writeAdjudicatedLink',
        member: 'L_NONE',
        accounts: ['ACCOUNT_B', 'ACCOUNT_C'],
        at: 'once',
      },
      async () => {
        const accounts = [ACCOUNT_B, ACCOUNT_C];
        const answers = await Promise.all(
          accounts.map((account) => link(L_NONE, account)),
        );
        const winner = answers.indexOf('linked');
        expect(winner).toBeGreaterThanOrEqual(0);
        return [...answers].sort();
      },
    );
  });

  it('s4-15-store-failure-on-the-write-rejects', async () => {
    await replayStep(
      's4-15-store-failure-on-the-write-rejects',
      {
        helper: 'writeAdjudicatedLink',
        member: 'L_NONE',
        account: 'ACCOUNT_B',
        store: { updateOne: 'users_broken', findOne: 'users' },
      },
      () =>
        outcome(() => link(L_NONE, ACCOUNT_B, undefined, brokenWritesModel)),
      { storeErrorStep: true },
    );
  });

  it('s4-16-store-failure-on-the-re-read-rejects', async () => {
    refuseReadIds.add(hexOf(L_HELD));
    await replayStep(
      's4-16-store-failure-on-the-re-read-rejects',
      {
        helper: 'writeAdjudicatedLink',
        member: 'L_HELD',
        account: 'ACCOUNT_B',
        store: { updateOne: 'users', findOne: 'users_refusing' },
      },
      () =>
        outcome(() => link(L_HELD, ACCOUNT_B, undefined, refusingReadsModel)),
      { storeErrorStep: true },
    );
  });
});
